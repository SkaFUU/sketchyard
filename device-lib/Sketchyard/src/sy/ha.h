// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
#include "version.h"
// Baustein ha: Home-Assistant-Entitäten per MQTT-Discovery (eigener Code, MIT).
//
//   HaSensor temp("temp");                 // Schlüssel: Teil von unique_id und Topics (a-z 0-9 _)
//   void setup() { node.begin(); temp.setName("Temperatur"); temp.setUnit("°C"); … }
//   void loop()  { node.loop(); temp.setValue(21.5); }   // gesendet wird nur bei Änderung
//
// Schema wie bei ArduinoHA (Umstieg ohne neue IDs):
//   Discovery  <prefix>/<typ>/<geräte-id>/<schlüssel>/config
//   unique_id  <geräte-id>_<schlüssel>   (wie ArduinoHA mit enableExtendedUniqueIds();
//              setExtendedUniqueIds(false) → nur <schlüssel>; setUniqueId() je Entität frei)
//   Zustände   sketchyard/<id>/ha/<schlüssel>/s/<was>   Befehle …/c/<was>
// Discovery-JSON wird gestreamt (Länge zählen, dann schreiben) – braucht keinen RAM-Puffer.
// Braucht kein platform.h: läuft auch auf AVR (Mega + Ethernet). AVR: nur Home Assistant (SketchyardHA.h)
// und SPS-Bausteine (SketchyardPLC.h); IO/persist/Module nicht.
#include <Arduino.h>
#include <Client.h>
#include <math.h>
#include <stdlib.h>
#include <string.h>
// Verbindung: MQTT (Netzwerk) oder LoRa (Baustein lora, sy/lora.h) – gleiche Methoden
#if defined(SY_LORA) && SY_LORA
#include "lora.h"
#else
#include "mqtt.h"
#endif

#include "sleepcore.h"  // cmdApply: „letzte Änderung gewinnt“ (Baustein sleep)
#include "core1.h"      // loop1: Flags ohne verlorene Schreibzugriffe, Senden im nächsten loop

#ifndef SY_HA_PREFIX
#define SY_HA_PREFIX "homeassistant"
#endif
#ifndef SY_HA_QUIET_CMP
#define SY_HA_QUIET_CMP 96  // wakeQuiet: Vergleich „Wert wie vor dem Schlaf“ (längere Werte werden neu gesendet)
#endif

class HaEntity;
class HaDevice;

namespace sy {

#if defined(SY_LORA) && SY_LORA
using HaLink = LoraLink;
#else
using HaLink = Mqtt;
#endif

/** JSON-Ausgabe: zählt nur (Client null) oder schreibt gepuffert in den Client. */
class HaOut {
public:
  explicit HaOut(Print* c) : c_(c) {}
  size_t size() const { return n_; }
  void ch(char x) {
    n_++;
    if (!c_) return;
    b_[l_++] = x;
    if (l_ == sizeof(b_)) flush();
  }
  void raw(const char* s) {
    while (*s) ch(*s++);
  }
  void flush() {
    if (c_ && l_) c_->write(reinterpret_cast<const uint8_t*>(b_), l_);
    l_ = 0;
  }
  void str(const char* s) {
    ch('"');
    for (; *s; s++) {
      char x = *s;
      if (x == '"' || x == '\\') {
        ch('\\');
        ch(x);
      } else if ((uint8_t)x < 0x20) {
        static const char H[] = "0123456789abcdef";
        raw("\\u00");
        ch(H[(x >> 4) & 15]);
        ch(H[x & 15]);
      } else
        ch(x);
    }
    ch('"');
  }
  void open() {
    ch('{');
    first_ = true;
  }
  void close() {
    ch('}');
    first_ = false;
  }
  void key(const char* k) {
    if (!first_) ch(',');
    first_ = false;
    str(k);
    ch(':');
  }
  void kv(const char* k, const char* v) {
    if (!v) return;
    key(k);
    str(v);
  }
  /** Topic relativ zur Entität: "~/s/st" */
  /** Ein Befehls-Topic wurde geschrieben (für "qos":1). */
  bool cmd = false;
  void kt(const char* k, char sc, const char* what) {
    if (sc == 'c') cmd = true;
    key(k);
    raw("\"~/");
    ch(sc);
    ch('/');
    raw(what);
    ch('"');
  }
  void kb(const char* k, bool v) {
    key(k);
    raw(v ? "true" : "false");
  }
  void ki(const char* k, long v) {
    char b[12];
    ltoa(v, b, 10);
    key(k);
    raw(b);
  }
  void kf(const char* k, float v, int8_t prec);
  /** "a;b;c" → ["a","b","c"] */
  void list(const char* k, const char* semi) {
    if (!semi) return;
    key(k);
    ch('[');
    const char* s = semi;
    bool any = false;
    while (*s) {
      const char* e = strchr(s, ';');
      size_t n = e ? (size_t)(e - s) : strlen(s);
      if (any) ch(',');
      any = true;
      ch('"');
      for (size_t i = 0; i < n; i++) {
        if (s[i] == '"' || s[i] == '\\') ch('\\');
        ch(s[i]);
      }
      ch('"');
      s += n;
      if (*s == ';') s++;
    }
    ch(']');
  }

private:
  Print* c_;
  char b_[64];
  uint8_t l_ = 0;
  size_t n_ = 0;
  bool first_ = true;
};

/** Zahl als Text: prec ≥ 0 feste Nachkommastellen, prec < 0 bis 3 Stellen ohne Nullen am Ende. */
inline void fmtNum(char* b, size_t n, float v, int8_t prec) {
  int8_t p = prec < 0 ? 3 : prec;
#if defined(__AVR__)
  (void)n;
  dtostrf(v, 1, p, b);
#else
  snprintf(b, n, "%.*f", (int)p, (double)v);
#endif
  if (prec < 0 && strchr(b, '.')) {
    char* e = b + strlen(b) - 1;
    while (*e == '0') *e-- = 0;
    if (*e == '.') *e = 0;
  }
  if (!strcmp(b, "-0")) strcpy(b, "0");
}

inline void HaOut::kf(const char* k, float v, int8_t prec) {
  char b[24];
  fmtNum(b, sizeof(b), v, prec);
  key(k);
  raw(b);
}

/** Text kopieren (eigener Puffer, wächst bei Bedarf). */
inline bool setText(char*& dst, const char* src) {
  if (!src) src = "";
  if (dst && !strcmp(dst, src)) return false;
  size_t n = strlen(src) + 1;
  if (core1::inLoop1()) return core1::swapText(dst, src, n);  // loop liest den alten vielleicht gerade
  char* p = static_cast<char*>(realloc(dst, n));
  if (!p) return false;
  memcpy(p, src, n);
  dst = p;
  return true;
}

inline HaEntity*& haFirst() {
  static HaEntity* f = nullptr;
  return f;
}
inline HaDevice*& haFirstDevice() {
  static HaDevice* f = nullptr;
  return f;
}

class Ha;

}  // namespace sy

/** Gerät in HA. Das Hauptgerät gibt es immer (Sketchyard-Gerät); weitere als Unter-Geräte (via_device). */
class HaDevice {
public:
  /** id: Kennung in HA (identifiers), auch Teil von unique_id und Discovery-Topic. */
  HaDevice(const char* id, const char* name = nullptr) : id_(id), name_(name) {
    next_ = sy::haFirstDevice();
    sy::haFirstDevice() = this;
  }
  void setUniqueId(const char* id) { id_ = id; }
  void setName(const char* s) { name_ = s; }
  void setManufacturer(const char* s) { mf_ = s; }
  void setModel(const char* s) { model_ = s; }
  void setSoftwareVersion(const char* s) { sw_ = s; }
  /** Standard (Hauptgerät): "Sketchyard library x.y". */
  void setHardwareVersion(const char* s) { hw_ = s; }
  void setSuggestedArea(const char* s) { area_ = s; }
  void setConfigurationUrl(const char* s) { url_ = s; }
  /** Unter-Gerät eines anderen (Standard: das Hauptgerät). */
  void setViaDevice(HaDevice& d) { via_ = &d; }
  /** unique_id = <geräte-id>_<schlüssel> (Standard). false = nur <schlüssel> wie ArduinoHA ohne
   *  enableExtendedUniqueIds() – für den Umstieg, damit HA die alten Entitäten behält. */
#ifdef SY_HA_CLONE
  void setExtendedUniqueIds(bool) { plain_ = false; }  // Test-Klon: nie die IDs des Produktivgeräts
#else
  void setExtendedUniqueIds(bool on) { plain_ = !on; }
#endif
  void enableExtendedUniqueIds() { plain_ = false; }
  const char* uniqueId() const { return id_; }

private:
  friend class sy::Ha;
  friend class HaEntity;
  const char *id_, *name_, *mf_ = nullptr, *model_ = nullptr, *sw_ = nullptr, *hw_ = nullptr, *area_ = nullptr, *url_ = nullptr;
  HaDevice* via_ = nullptr;
  HaDevice* next_ = nullptr;
  bool main_ = false, plain_ = false;
  HaDevice() : id_(nullptr), name_(nullptr) {}  // Hauptgerät (nicht in der Liste)
  void write(sy::HaOut& o, const HaDevice* mainDev) const {
    o.key("device");
    o.open();
    o.key("identifiers");
    o.ch('[');
    o.str(id_);
    o.ch(']');
    o.kv("name", name_);
    o.kv("manufacturer", mf_);
    o.kv("model", model_);
    o.kv("sw_version", sw_);
    o.kv("hw_version", hw_);
    o.kv("suggested_area", area_);
    o.kv("configuration_url", url_);
    const HaDevice* via = via_ ? via_ : (main_ ? nullptr : mainDev);
    if (via) o.kv("via_device", via->id_);
    o.close();
  }
};

namespace sy {

/** Verwaltung: Verbindung, Discovery, Befehle, Wiederherstellen. Eine Instanz (Ha::get()). */
class Ha {
public:
  static Ha& get() {
    static Ha h;
    return h;
  }

  /** id = Topic-Name des Geräts (SKETCHYARD_ID), avail = LWT-Topic des Geräts. */
  void begin(HaLink& m, const char* id, const char* availTopic, const char* name, const char* sw) {
    m_ = &m;
    snprintf(base_, sizeof(base_), "sketchyard/%s/ha", id);
    avail_ = availTopic;
    if (!dev_.id_) {
      snprintf(devId_, sizeof(devId_), "sketchyard_%s", id);
      dev_.id_ = devId_;
    }
    if (!dev_.name_) dev_.name_ = name;
    if (!dev_.sw_) dev_.sw_ = sw;
    if (!dev_.mf_) dev_.mf_ = "Sketchyard";
#ifdef SKETCHYARD_BOARD
    if (!dev_.model_ && SKETCHYARD_BOARD[0]) dev_.model_ = SKETCHYARD_BOARD;
#endif
    if (!dev_.hw_) dev_.hw_ = "Sketchyard library " SKETCHYARD_LIB_VERSION;
    dev_.main_ = true;
    up_ = false;
  }
  HaDevice& device() { return dev_; }
  void setDiscoveryPrefix(const char* p) { prefix_ = p; }
  /** Umstieg von ArduinoHA: alte retained Werte <base>/<key>/[bri_|rgb_|…]stat_t bzw. cmd_t beim
   *  ersten Wiederherstellen mitlesen (nur Entitäten mit Wiederherstellen; neue Topics gewinnen). */
  void setLegacyRestore(const char* base) {
#ifndef SY_HA_CLONE  // Test-Klon: keine Werte des Produktivgeräts übernehmen
    legacy_ = base;
#else
    (void)base;
#endif
  }

  /** Nach jeder (Neu-)Verbindung zum Broker. */
  void connected() {
    if (!m_) return;
    if (quiet_) {
      // LoRa nach Tiefschlaf (A26): Gateway hält die Abos, Befehlswerte kamen aus dem RTC-Speicher
      // (wakeQuiet), HA hat Discovery und Zustände retained. Nur Discovery, wenn sie unvollständig war.
      up_ = true;
      restored_ = true;
      if (!skipDisc_ && resume_)
        resumeDiscovery();
      else if (!skipDisc_)
        allPending(true);
      else {
        cursor_ = haFirst();  // nur was vor dem Verbinden gesetzt wurde (F_STATE, Attribute/Verfügbarkeit)
        entsHead_ = haFirst();  // 0.23: keine Discovery-Runde → keine Liste (entsSent_ bleibt)
      }
      return;
    }
    char t[72];
    snprintf(t, sizeof(t), "%s/+/c/#", base_);
    m_->subscribe(t);
    snprintf(t, sizeof(t), "%s/status", prefix_);
    m_->subscribe(t);
    if (!restored_) {
      snprintf(t, sizeof(t), "%s/+/s/#", base_);
      m_->subscribe(t);
      if (legacySub(t, sizeof(t))) m_->subscribe(t);
      restoreUntil_ = millis() + 2500;
      restoring_ = true;
    }
    up_ = true;
    if (sleep_ && retainCmd_) {
      // Abgleich: der Sketchyard-Kern sendet nach den Abos eine Marke an sich selbst; kommt sie zurück,
      // sind alle retained Befehle/Zustände dieser Verbindung da (sonst nach 2,5 s wie bisher)
      syncWait_ = true;
      syncUntil_ = millis() + 2500;
    }
    allPending(!sleep_ || !skipDisc_);
  }
  void disconnected() { up_ = false; }

  // ---- Baustein sleep (Gerät schläft zwischen den Meldungen) ----
  /** Schlaf-Betrieb: Befehls-Entitäten mit "retain":true, Wiederherstellen als Standard, Befehle nach
   *  „letzte Änderung gewinnt“, Sensoren mit expire_after (Standard für alle ohne eigenes).
   *  retainCmd = false (LoRa): Befehle wartet das Gateway ab (nicht retained, kein Löschen, kein Abgleich);
   *  Befehlswerte über den Schlaf mit saveCmdStates/wakeQuiet (RTC-Speicher). */
  void setSleepMode(uint16_t expireDefault, bool retainCmd = true) {
    sleep_ = true;
    expire_ = expireDefault;
    retainCmd_ = retainCmd;
  }
  /**
   * Vor dem Tiefschlaf (LoRa): aktuelle Werte der Befehls-Entitäten mit Wiederherstellen in buf schreiben
   * (Datensätze key\0what\0payload\0). Länge; full = passte nicht alles hinein (Rest fehlt beim Aufwachen).
   */
  size_t saveCmdStates(uint8_t* buf, size_t cap, bool* full = nullptr);
  /**
   * Nach dem Aufwachen (LoRa, Stand aus dem RTC-Speicher), vor connected(): Werte wie beim Wiederherstellen
   * vom Broker an die Entitäten geben (Callback mit restore; ein echter Wert des Sketches gewinnt), danach
   * still verbinden (keine Abos, kein Wiederherstellen über den Broker, Zustände nicht erneut senden).
   */
  void wakeQuiet(const uint8_t* buf, size_t len);
  bool quietWake() const { return quiet_; }
  bool sleepMode() const { return sleep_; }
  uint16_t defaultExpire() const { return expire_; }
  /** Discovery beim nächsten connected() auslassen (liegt retained am Broker). HA-Neustart
   *  (status online) und der App-Befehl „discovery“ senden sie trotzdem. */
  void setSkipDiscovery(bool on) { skipDisc_ = on; }
  /** A26b: Discovery beim nächsten connected() erst ab der n-ten Entität (die ersten n kamen in einem
   *  früheren Aufwachen sicher an). Gilt einmal; HA-Neustart (status online) sendet wieder alles. */
  /** state (nur LoRa): Der Zustand der letzten dieser n Entitäten ging vielleicht verloren → noch einmal senden. */
  void setDiscoveryResume(uint16_t n, bool state = true) { resume_ = n, resumeState_ = state; }
  /** Entitäten von vorn, deren Discovery in dieser Verbindung gesendet (oder per Fortsetzen übersprungen) ist. */
  uint16_t configsSentCount() const;
  /** Marke zurück: retained Befehle/Zustände dieser Verbindung sind abgearbeitet. */
  void synced();
  bool syncWaiting() const { return syncWait_; }
  /** Noch etwas zu tun (Discovery, Zustände, Wiederherstellen, Abgleich)? */
  bool busy() const { return !up_ || cursor_ || restoring_ || syncWait_ || core1::deferredPending() || entsDue(); }
  /** 1.1: Liste der Einträge (dev/ents) steht noch aus, z. B. weil die LoRa-Warteschlange voll war. Ein
   *  schlafendes Gerät wartet darauf: nach dem Aufwachen gibt es ohne Discovery-Runde keine Liste mehr. */
  bool entsDue() const { return !entsSent_ && configsSent(); }
  /** Alle Discovery-Nachrichten dieser Verbindung gesendet (und keine ausgelassen). */
  bool configsSent() const;
  bool inCommand() const { return inCmd_; }
  /** Zustand, den die Bibliothek selbst spiegelt (z. B. Wach bleiben): zählt nicht als lokale Änderung. */
  template <class F> void asDevice(F f) {
    bool o = inCmd_;
    inCmd_ = true;
    f();
    inCmd_ = o;
  }

  /** Nachricht vom Broker; true = gehörte zu ha. */
  bool message(const char* topic, const char* payload);

  /** In jedem Durchlauf (wenn verbunden): Discovery und Zustände schrittweise senden. */
  void loop();
  /** A33: zurückgehaltene Werte (setDeadband/setMinInterval) jetzt senden, z. B. vor dem Schlafen.
   *  true = mindestens einer gesendet. */
  bool flushHeld();

  bool ready() const { return capBuf_ || (up_ && !restoring_ && m_ && m_->connected()); }

  // ---- für Entitäten ----
  bool publishState(HaEntity* e, const char* what, const char* payload, bool retain);
  bool publishConfig(HaEntity* e, bool remove = false);
  const char* base() const { return base_; }
  const char* availTopic() const { return avail_; }
  const HaDevice* mainDevice() const { return &dev_; }

private:
  HaLink* m_ = nullptr;
  char base_[56] = "";
  char devId_[48] = "";
  const char* avail_ = nullptr;
  const char* prefix_ = SY_HA_PREFIX;
  HaDevice dev_;
  bool up_ = false, restoring_ = false, restored_ = false;
  bool sleep_ = false, skipDisc_ = false, syncWait_ = false, inCmd_ = false, cfgSkipped_ = false;
  bool retainCmd_ = true, quiet_ = false, capFull_ = false, entsSent_ = true;
  uint8_t* capBuf_ = nullptr;  // saveCmdStates: publishState schreibt hierhin
  size_t capMax_ = 0, capLen_ = 0;
  uint16_t expire_ = 0, resume_ = 0;
  bool resumeState_ = true, lead_ = false;  // lead_: erst den nächsten fehlenden Eintrag senden, dann Werte
  HaEntity* leadState_ = nullptr;
  uint32_t restoreUntil_ = 0, syncUntil_ = 0;
  HaEntity* cursor_ = nullptr;  // nächste Entität, deren Discovery/Zustand noch fehlt
  HaEntity* entsHead_ = nullptr;  // 0.23: Listenkopf beim letzten Abgleich (neue Entitäten erkennen)

  void allPending(bool cfg = true);
  void resumeDiscovery();
  bool leadStep();
  bool publishEnts();
  void endRestore();
  void dispatch(HaEntity* e, const char* what, const char* payload, bool restore);

  // ---- Umstieg von ArduinoHA (setLegacyRestore) ----
  // Alte Werte werden bis zum Ende des Wiederherstellens gesammelt und nur dort angewendet, wo unter
  // dem neuen Topic nichts kam – so gewinnt das neue Topic unabhängig von der Reihenfolge am Broker.
  struct Legacy {
    Legacy* next;
    HaEntity* e;
    char what[5];
    uint8_t stat;    // 0 cmd_t (letzter Befehl), 1 stat_t (Zustand, gewinnt gegen cmd_t), 2 Marke: neues Topic kam
    char payload[1]; // Text folgt (malloc mit Länge)
  };
  const char* legacy_ = nullptr;
  Legacy* legacyList_ = nullptr;
  bool legacySub(char* t, size_t n) const {
    if (!legacy_ || strlen(legacy_) + 5 > n) return false;
    snprintf(t, n, "%s/+/+", legacy_);
    return true;
  }
  bool legacyMsg(const char* topic, const char* payload);
  void legacyApply();
  void legacyPut(HaEntity* e, const char* what, uint8_t stat, const char* payload);
};

}  // namespace sy

/** Gemeinsame Felder aller Entitäten. */
class HaEntity {
public:
  enum Category : uint8_t { None = 0, Diagnostic = 1, Config = 2 };

  /** key: eindeutig im Sketch, nur a-z 0-9 _ ; component: HA-Typ (sensor, switch …). */
  HaEntity(const char* key, const char* component) : key_(key), comp_(component) {
    next_ = sy::haFirst();
    sy::haFirst() = this;
  }

  void setName(const char* s) { name_ = s; }
  void setIcon(const char* s) { icon_ = s; }
  void setDeviceClass(const char* s) { devClass_ = s; }
  /** unique_id ganz frei (Umzug: alte IDs behalten). Standard: <geräte-id>_<key>. */
  void setUniqueId(const char* s) { uid_ = s; }
  /** Vorschlag für die entity_id in HA (z. B. "heatpump_outdoor" → sensor.heatpump_outdoor). */
  void setObjectId(const char* s) { oid_ = s; }
  void setEntityCategory(Category c) { cat_ = c; }
  void setEnabledByDefault(bool on) { flag(F_DISABLED, !on); }
  /** Zu einem Unter-Gerät statt zum Hauptgerät. */
  void setDevice(HaDevice& d) { dev_ = &d; }
  /** Zustand als retained senden (Standard ja: HA kennt ihn nach seinem Neustart sofort). */
  void setRetain(bool on) { flag(F_NORETAIN, !on); }
  /** Alle n Sekunden erneut senden, auch ohne Änderung (0 = aus). */
  void setForceInterval(uint16_t s) { force_ = s; }
  /** Eigene Verfügbarkeit (zusätzlich zur Verfügbarkeit des Geräts). */
  void setAvailability(bool on) {
    bool was = has(F_AVAIL_ON);
    flag(F_AVAIL, true);
    flag(F_AVAIL_ON, on);
    if (was != on || !has(F_AVAIL_SENT)) sendAvail();
  }
  bool isAvailable() const { return !has(F_AVAIL) || has(F_AVAIL_ON); }
  /** JSON-Attribute (z. B. "{\"quelle\":\"optolink\"}") – wird kopiert. */
  bool setJsonAttributes(const char* json) {
    flag(F_ATTR, true);
    if (sy::setText(attr_, json) || !has(F_ATTR_SENT)) return sendAttr();
    return true;
  }
  /** Discovery mit leerer Nachricht entfernen (Entität verschwindet aus HA). */
  void removeFromHa() { sy::Ha::get().publishConfig(this, true); }

  const char* key() const { return key_; }
  const char* getName() const { return name_; }
  HaEntity* next() const { return next_; }

protected:
  friend class sy::Ha;
  enum : uint16_t {
    F_DISABLED = 1,
    F_NORETAIN = 2,
    F_AVAIL = 4,
    F_AVAIL_ON = 8,
    F_AVAIL_SENT = 16,
    F_ATTR = 32,
    F_ATTR_SENT = 64,
    F_CFG = 128,       // Discovery fehlt noch
    F_STATE = 256,     // Zustand fehlt noch
    F_TOUCHED = 512,   // Anwender hat im Callback selbst gesetzt
    F_RESTORE = 1024,  // Wert nach Neustart vom Broker holen
    F_HASVAL = 2048,   // Wert vorhanden (Startwert, gesetzt oder wiederhergestellt) → wird gemeldet
    F_OPT = 4096,      // optimistic
    F_SET = 8192,      // echter Wert per setState/setValue (gewinnt gegen Wiederherstellen)
    F_LOCAL = 16384,   // Sketch hat den Wert seit dem letzten Abgleich selbst geändert (sleep)
    F_NOREST = 32768,  // setRestore(false) ausdrücklich (sleep: sonst Wiederherstellen als Standard)
  };
  bool has(uint16_t f) const { return sy::core1::acquire(flags_) & f; }  // loop1 setzt Bits (unter Lock)
  void flag(uint16_t f, bool on) { sy::core1::bits<uint16_t>(flags_, f, on); }  // loop1 setzt F_STATE mit
  /** Aus loop1: nicht senden (Netz gehört loop), sondern vormerken – node.loop() sendet. */
  bool deferFromLoop1(uint16_t f) {
    if (!sy::core1::inLoop1()) return false;
    flag(f, true);
    if (!sy::core1::running()) return true;  // vor dem Ende von begin() / Safe-Mode: nichts senden (begin() merkt vor)
    sy::core1::defer();  // erst nach dem Flag: loop sieht beides
    return true;
  }

  /** Typ-eigene Discovery-Felder. */
  virtual void config(sy::HaOut&) {}
  /** Alle Zustände senden. */
  virtual void states() {}
  /** Befehl (c) oder Wiederherstellen (s, nur mit setRestore). */
  virtual void command(const char*, const char*, bool) {}
  /** 0.25: Nachkommastellen, mit denen ArduinoHA den Befehl (cmd_t) als Ganzzahl ×10^p schickte. */
  virtual int8_t legacyCmdPrecision(const char*) const { return 0; }
  /** A33: zurückgehaltenen Wert nachsenden, wenn fällig (now) bzw. sofort (now == 0). true = gesendet. */
  virtual bool sendHeld(uint32_t) { return false; }
  virtual bool hasState() const { return true; }  // button, scene … senden keinen Zustand
  virtual bool hasAvailability() const { return true; }
  virtual bool hasUniqueId() const { return true; }
  /** Befehle mit Zustand (switch, number …): mit Baustein sleep hält der Broker sie retained. */
  virtual bool retainsCommand() const { return false; }
  /** Wert nach Neustart/Aufwachen vom Broker holen? (setRestore; mit sleep Standard ja) */
  bool restoreWanted() const { return has(F_RESTORE) || (sy::Ha::get().sleepMode() && retainsCommand() && !has(F_NOREST)); }

  bool pub(const char* what, const char* payload) {
    if (sy::core1::inLoop1()) {  // Ereignisse (HaEvent, Trigger, Tag) aus loop1: nicht gesendet, gezählt
      if (sy::core1::running()) sy::core1::store(sy::core1::eventDrops(), sy::core1::load(sy::core1::eventDrops()) + 1);
      return false;
    }
    if (!sy::Ha::get().ready()) {
      flag(F_STATE, true);
      return false;
    }
    lastPub_ = millis();
    return sy::Ha::get().publishState(this, what, payload, !has(F_NORETAIN));
  }
  bool pubBool(const char* what, bool on, const char* t = "ON", const char* f = "OFF") { return pub(what, on ? t : f); }
  bool pubNum(const char* what, float v, int8_t prec) {
    char b[24];
    sy::fmtNum(b, sizeof(b), v, prec);
    return pub(what, b);
  }
  /** Gesetzt → senden (verbunden) oder vormerken. */
  bool changed() {
    flag(F_HASVAL | F_TOUCHED | F_SET, true);
    if (deferFromLoop1(F_LOCAL | F_STATE)) return false;  // loop1: Wert gilt, node.loop() sendet
    if (!sy::Ha::get().inCommand()) flag(F_LOCAL, true);  // vom Sketch, nicht aus einem HA-Befehl
    if (!sy::Ha::get().ready()) {
      flag(F_STATE, true);
      return false;
    }
    flag(F_STATE, false);
    lastPub_ = millis();
    states();
    sendAttrAvail();
    return true;
  }
  bool sendAvail() {
    if (sy::core1::inLoop1()) {  // node.loop() sendet (sendAttrAvail im Durchgang)
      flag(F_AVAIL_SENT, false);
      sy::core1::defer();
      return false;
    }
    if (!sy::Ha::get().ready()) return false;
    flag(F_AVAIL_SENT, true);
    return sy::Ha::get().publishState(this, "avail", has(F_AVAIL_ON) ? "online" : "offline", true);
  }
  bool sendAttr() {
    if (sy::core1::inLoop1()) {
      flag(F_ATTR_SENT, false);
      sy::core1::defer();
      return false;
    }
    if (!sy::Ha::get().ready() || !attr_) return false;
    flag(F_ATTR_SENT, true);
    return sy::Ha::get().publishState(this, "attr", attr_, true);
  }
  void sendAttrAvail() {
    if (has(F_AVAIL) && !has(F_AVAIL_SENT)) sendAvail();
    if (has(F_ATTR) && !has(F_ATTR_SENT)) sendAttr();
  }
  /** Callback-Regel wie bei ArduinoHA: setzt der Callback den Wert selbst, gilt das; sonst wird der
   *  Befehl übernommen. Gibt true zurück, wenn der Befehlswert übernommen werden soll. */
  void beforeCb() { flag(F_TOUCHED, false); }
  bool takeCmd() const { return !has(F_TOUCHED); }

  HaEntity* next_;
  const char *key_, *comp_, *name_ = nullptr, *icon_ = nullptr, *devClass_ = nullptr, *uid_ = nullptr, *oid_ = nullptr;
  char* attr_ = nullptr;
  HaDevice* dev_ = nullptr;
  uint16_t flags_ = 0, force_ = 0;
  uint32_t lastPub_ = 0;
  Category cat_ = None;
};

// ======================= Entitätstypen =======================

/** Messwert (Zahl oder Text). */
class HaSensor : public HaEntity {
public:
  explicit HaSensor(const char* key) : HaEntity(key, "sensor") {}
  void setUnitOfMeasurement(const char* s) { unit_ = s; }
  void setUnit(const char* s) { unit_ = s; }
  /** measurement, total, total_increasing */
  void setStateClass(const char* s) { stateClass_ = s; }
  /** Nachkommastellen beim Senden und in HA (suggested_display_precision). */
  void setPrecision(int8_t p) { prec_ = p; }
  /** Nach n Sekunden ohne neuen Wert zeigt HA „nicht verfügbar“. */
  void setExpireAfter(uint16_t s) { expire_ = s; }
  void setForceUpdate(bool on) { forceUpd_ = on; }
  /** A33: Zahlenwerte, die sich um weniger als d vom zuletzt gesendeten Wert unterscheiden, nur merken
   *  (0 = aus). Gemerkte Werte gehen spätestens nach der Mindestzeit (ohne: setHoldTime, Vorgabe 5 min) und vor dem Schlafen raus. */
  void setDeadband(float d) { db_ = d > 0 ? d : 0; }
  /** A33: höchstens alle s Sekunden senden; dazwischen nur merken, danach den neuesten senden (0 = aus). */
  void setMinInterval(uint16_t s) { minIv_ = s; }
  /** 0.25: Deadband-Werte spätestens nach s Sekunden senden (Vorgabe 300; ohne Sperre für große Sprünge wie setMinInterval). */
  void setHoldTime(uint16_t s) { holdS_ = s ? s : 300; }

  bool setValue(float v, bool force = false) {
    char b[24];
    sy::fmtNum(b, sizeof(b), v, prec_);
    return setValue(b, force);
  }
  bool setValue(double v, bool force = false) { return setValue((float)v, force); }
  bool setValue(int v, bool force = false) { return setValue((long)v, force); }
  bool setValue(long v, bool force = false) {
    char b[12];
    ltoa(v, b, 10);
    return setValue((const char*)b, force);
  }
  bool setValue(unsigned int v, bool force = false) { return setValue((unsigned long)v, force); }
  bool setValue(unsigned long v, bool force = false) {
    char b[12];
    ultoa(v, b, 10);
    return setValue((const char*)b, force);
  }
  bool setValue(const char* v, bool force = false) {
    bool had = has(F_HASVAL);
    if (!sy::setText(val_, v) && !force && had) return true;
    if (!force && had && hold(v)) {  // A33: Wert gilt (getValue), gesendet wird später
      flag(F_HASVAL | F_TOUCHED | F_SET, true);
      sy::core1::release(held_, (uint8_t)1);
      return true;
    }
    sy::core1::release(held_, (uint8_t)0);
    return changed();
  }
  const char* getValue() const { return val_ ? val_ : ""; }
  /** A33: ein Wert wartet (setDeadband/setMinInterval) und ist noch nicht gesendet. */
  bool isHeld() const { return sy::core1::acquire(held_) != 0; }

protected:
  static constexpr uint32_t NONE = 0x7FC00001UL;  // kein gesendeter Zahlenwert
  const char *unit_ = nullptr, *stateClass_ = nullptr;
  char* val_ = nullptr;
  char* sent_ = nullptr;  // zuletzt gesendeter Text (nur mit Grenzen; nur loop liest/schreibt)
  float db_ = 0;
  uint32_t sentBits_ = NONE;  // zuletzt gesendeter Zahlenwert (Bits; loop1 liest für die Deadband)
  uint16_t minIv_ = 0;
  uint16_t holdS_ = 300;
  uint8_t held_ = 0;
  bool pubOk_ = false;  // letztes states() gesendet (nur loop)
  int8_t prec_ = -1;
  uint16_t expire_ = 0;
  bool forceUpd_ = false;
  static bool num(const char* s, float& f) {
    char* e;
    f = (float)strtod(s, &e);
    return e != s && !*e;
  }
  /** Regel 1 (Deadband zum zuletzt gesendeten Zahlenwert) und Regel 2 (Mindestzeit seit dem letzten Senden). */
  bool hold(const char* v) const {
    if (minIv_ && millis() - sy::core1::acquire(lastPub_) < minIv_ * 1000UL) return true;
    if (!(db_ > 0)) return false;
    uint32_t b = sy::core1::acquire(sentBits_);
    if (b == NONE) return false;
    float s, n;
    memcpy(&s, &b, sizeof s);
    return num(v, n) && fabsf(n - s) < db_;
  }
  void noteSent(const char* v) {
    if (!(db_ > 0) && !minIv_) return;
    float n;
    uint32_t b = NONE;
    if (num(v, n)) memcpy(&b, &n, sizeof b);
    sy::core1::release(sentBits_, b);
    sy::setText(sent_, v);
  }
  bool sendHeld(uint32_t now) override {
    if (!sy::core1::acquire(held_)) return false;
    if (now && now - lastPub_ < (uint32_t)(minIv_ ? minIv_ : holdS_) * 1000UL) return false;
    sy::core1::release(held_, (uint8_t)0);  // vor dem Lesen: ein neuerer Wert aus loop1 setzt es wieder
    const char* v = sy::core1::acquire(val_);
    if (!v || (sent_ && !strcmp(v, sent_))) return false;  // zurück auf dem gesendeten Wert
    states();
    if (pubOk_) return true;
    sy::core1::release(held_, (uint8_t)1);  // nicht gesendet (Puffer voll …): bleibt gemerkt
    return false;
  }
  void config(sy::HaOut& o) override {
    o.kt("state_topic", 's', "st");
    o.kv("unit_of_measurement", unit_);
    o.kv("state_class", stateClass_);
    if (prec_ >= 0) o.ki("suggested_display_precision", prec_);
    uint16_t ex = expire_ ? expire_ : sy::Ha::get().defaultExpire();  // sleep: aus dem Schlaf-Intervall
    if (ex) o.ki("expire_after", ex);
    if (forceUpd_) o.kb("force_update", true);
  }
  void states() override {
    pubOk_ = false;
    if (const char* v = sy::core1::acquire(val_))  // loop1 tauscht den Zeiger
      if ((pubOk_ = pub("st", v))) noteSent(v);
  }
};

/** An/aus-Meldung (Kontakt, Bewegung, Störung …). */
class HaBinarySensor : public HaEntity {
public:
  explicit HaBinarySensor(const char* key) : HaEntity(key, "binary_sensor") {}
  void setExpireAfter(uint16_t s) { expire_ = s; }
  bool setState(bool on, bool force = false) {
    if (on == st_ && !force && has(F_HASVAL)) return true;
    st_ = on;
    return changed();
  }
  void setCurrentState(bool on) {
    st_ = on;
    flag(F_HASVAL, true);
  }
  bool getCurrentState() const { return st_; }

protected:
  bool st_ = false;
  uint16_t expire_ = 0;
  void config(sy::HaOut& o) override {
    o.kt("state_topic", 's', "st");
    uint16_t ex = expire_ ? expire_ : sy::Ha::get().defaultExpire();  // sleep: aus dem Schlaf-Intervall
    if (ex) o.ki("expire_after", ex);
  }
  void states() override {
    if (has(F_HASVAL)) pubBool("st", st_);
  }
};

/** 1.3 (Baustein lora, assume_state): HA zeigt einen Befehl sofort als Zustand und springt nicht zurück, während er
 *  noch unterwegs ist. Der echte Zustand kommt alle SY_HA_ASSUME_S erneut: bleibt der Befehl aus, stimmt HA danach
 *  wieder. Gilt nicht für Cover und Lock (Tor, Schloss); je Entität mit setOptimistic() änderbar. */
#ifndef SY_HA_ASSUME_STATE
#define SY_HA_ASSUME_STATE 0
#endif
#ifndef SY_HA_ASSUME_S
#define SY_HA_ASSUME_S 300
#endif

/** Gemeinsam für Entitäten mit Befehl: optimistic, Wiederherstellen nach Neustart. */
class HaCommandEntity : public HaEntity {
public:
  HaCommandEntity(const char* key, const char* comp, bool assume = SY_HA_ASSUME_STATE) : HaEntity(key, comp) {
    if (assume) setOptimistic(true), setForceInterval(SY_HA_ASSUME_S);
  }
  /** HA zeigt den Befehl sofort als Zustand (ohne Rückmeldung). */
  void setOptimistic(bool on) { flag(F_OPT, on); }
  /** Nach einem Neustart den zuletzt gemeldeten Wert vom Broker holen und den Befehls-Callback
   *  damit aufrufen. setCurrentState(x) davor ist nur der Startwert (falls nichts gespeichert ist);
   *  ein echter Wert per setState(x) gewinnt dagegen immer. */
  void setRestore(bool on) {
    flag(F_RESTORE, on);
    flag(F_NOREST, !on);
  }
  /** false: einen Befehl aus HA nie selbst als Zustand übernehmen – nur der Callback entscheidet, der
   *  Sketch meldet den echten Zustand per setState (Geräte mit Rückmeldung, z. B. CAN/Optolink).
   *  Standard true (wie ArduinoHA: übernehmen, wenn der Callback nichts setzt). */
  void setFollowCommand(bool on) { noFollow_ = !on; }

protected:
  bool noFollow_ = false;
  bool takeCmd() const { return !noFollow_ && HaEntity::takeCmd(); }
  bool retainsCommand() const override { return true; }
  void common(sy::HaOut& o) {
    if (has(F_OPT)) o.kb("optimistic", true);
  }
  /** Wiederherstellen erlaubt? (nur einmal, nicht gegen einen echten Wert des Sketches) */
  bool restoreOk(bool restore) const { return !restore || (restoreWanted() && !has(F_SET)); }
};

/** Schalter. Callback: void f(bool state, HaSwitch* sender) */
class HaSwitch : public HaCommandEntity {
public:
  typedef void (*Callback)(bool state, HaSwitch* sender);
  explicit HaSwitch(const char* key) : HaCommandEntity(key, "switch") {}
  void onCommand(Callback cb) { cb_ = cb; }
  bool setState(bool on, bool force = false) {
    if (on == st_ && !force && has(F_HASVAL)) {
      flag(F_TOUCHED, true);
      return true;
    }
    st_ = on;
    return changed();
  }
  void setCurrentState(bool on) {
    st_ = on;
    flag(F_HASVAL, true);
  }
  bool getCurrentState() const { return st_; }

protected:
  bool st_ = false;
  Callback cb_ = nullptr;
  void config(sy::HaOut& o) override {
    o.kt("state_topic", 's', "st");
    o.kt("command_topic", 'c', "st");
    common(o);
  }
  void states() override {
    if (has(F_HASVAL)) pubBool("st", st_);
  }
  void command(const char* what, const char* p, bool restore) override {
    if (strcmp(what, "st") || !restoreOk(restore)) return;
    bool on = !strcmp(p, "ON");
    beforeCb();
    if (cb_) cb_(on, this);
    if (takeCmd()) setState(on);
  }
};

/** Taster in HA. Callback: void f(HaButton* sender) */
class HaButton : public HaEntity {
public:
  typedef void (*Callback)(HaButton* sender);
  explicit HaButton(const char* key) : HaEntity(key, "button") {}
  void onCommand(Callback cb) { cb_ = cb; }

protected:
  Callback cb_ = nullptr;
  bool hasState() const override { return false; }
  void config(sy::HaOut& o) override { o.kt("command_topic", 'c', "press"); }
  void command(const char* what, const char*, bool restore) override {
    if (!restore && !strcmp(what, "press") && cb_) cb_(this);
  }
};

/** Szene aktivieren. Callback: void f(HaScene* sender) */
class HaScene : public HaEntity {
public:
  typedef void (*Callback)(HaScene* sender);
  explicit HaScene(const char* key) : HaEntity(key, "scene") {}
  void onCommand(Callback cb) { cb_ = cb; }

protected:
  Callback cb_ = nullptr;
  bool hasState() const override { return false; }
  void config(sy::HaOut& o) override { o.kt("command_topic", 'c', "on"); }
  void command(const char* what, const char*, bool restore) override {
    if (!restore && !strcmp(what, "on") && cb_) cb_(this);
  }
};

/** Zahl einstellen (Sollwert, Parameter). Callback: void f(float value, HaNumber* sender) */
class HaNumber : public HaCommandEntity {
public:
  typedef void (*Callback)(float value, HaNumber* sender);
  enum Mode : uint8_t { Auto = 0, Box = 1, Slider = 2 };
  explicit HaNumber(const char* key) : HaCommandEntity(key, "number") {}
  void onCommand(Callback cb) { cb_ = cb; }
  void setMin(float v) { min_ = v; }
  void setMax(float v) { max_ = v; }
  void setStep(float v) { step_ = v; }
  void setMode(Mode m) { mode_ = m; }
  void setUnitOfMeasurement(const char* s) { unit_ = s; }
  void setUnit(const char* s) { unit_ = s; }
  void setPrecision(int8_t p) { prec_ = p; }
  bool setState(float v, bool force = false) {
    if (v == val_ && !force && has(F_HASVAL)) {
      flag(F_TOUCHED, true);
      return true;
    }
    val_ = v;
    return changed();
  }
  void setCurrentState(float v) {
    val_ = v;
    flag(F_HASVAL, true);
  }
  float getCurrentState() const { return val_; }
  bool hasValue() const { return has(F_HASVAL); }

protected:
  float val_ = 0, min_ = 1, max_ = 100, step_ = 1;
  const char* unit_ = nullptr;
  int8_t prec_ = -1;
  Mode mode_ = Auto;
  Callback cb_ = nullptr;
  void config(sy::HaOut& o) override {
    o.kt("state_topic", 's', "st");
    o.kt("command_topic", 'c', "st");
    o.kf("min", min_, -1);
    o.kf("max", max_, -1);
    o.kf("step", step_, -1);
    if (mode_) o.kv("mode", mode_ == Box ? "box" : "slider");
    o.kv("unit_of_measurement", unit_);
    common(o);
  }
  void states() override {
    if (has(F_HASVAL)) pubNum("st", val_, prec_);
  }
  int8_t legacyCmdPrecision(const char* what) const override { return !strcmp(what, "st") && prec_ > 0 ? prec_ : 0; }
  void command(const char* what, const char* p, bool restore) override {
    if (strcmp(what, "st") || !restoreOk(restore) || !*p) return;
    float v = (float)atof(p);
    beforeCb();
    if (cb_) cb_(v, this);
    if (takeCmd()) setState(v);
  }
};

/** Auswahl. Optionen "Aus;Heizen;Kühlen". Callback: void f(int8_t index, HaSelect* sender) */
class HaSelect : public HaCommandEntity {
public:
  typedef void (*Callback)(int8_t index, HaSelect* sender);
  explicit HaSelect(const char* key) : HaCommandEntity(key, "select") {}
  void onCommand(Callback cb) { cb_ = cb; }
  void setOptions(const char* semi) { opts_ = semi; }
  bool setState(int8_t i, bool force = false) {
    if (i == idx_ && !force && has(F_HASVAL)) {
      flag(F_TOUCHED, true);
      return true;
    }
    idx_ = i;
    return changed();
  }
  void setCurrentState(int8_t i) {
    idx_ = i;
    flag(F_HASVAL, true);
  }
  int8_t getCurrentState() const { return idx_; }
  /** Text der Option i (in einen Puffer kopiert) */
  const char* option(int8_t i, char* buf, size_t n) const {
    buf[0] = 0;
    const char* s = opts_;
    for (int8_t k = 0; s && *s; k++) {
      const char* e = strchr(s, ';');
      size_t l = e ? (size_t)(e - s) : strlen(s);
      if (k == i) {
        if (l >= n) l = n - 1;
        memcpy(buf, s, l);
        buf[l] = 0;
        return buf;
      }
      s += l;
      if (*s == ';') s++;
    }
    return buf;
  }
  int8_t indexOf(const char* text) const {
    char b[48];
    for (int8_t i = 0; i < 100; i++) {
      option(i, b, sizeof(b));
      if (!b[0]) return -1;
      if (!strcmp(b, text)) return i;
    }
    return -1;
  }

protected:
  const char* opts_ = nullptr;
  int8_t idx_ = -1;
  Callback cb_ = nullptr;
  void config(sy::HaOut& o) override {
    o.kt("state_topic", 's', "st");
    o.kt("command_topic", 'c', "st");
    o.list("options", opts_);
    common(o);
  }
  void states() override {
    if (!has(F_HASVAL) || idx_ < 0) return;
    char b[48];
    pub("st", option(idx_, b, sizeof(b)));
  }
  void command(const char* what, const char* p, bool restore) override {
    if (strcmp(what, "st") || !restoreOk(restore)) return;
    int8_t i = indexOf(p);
    if (i < 0) return;
    beforeCb();
    if (cb_) cb_(i, this);
    if (takeCmd()) setState(i);
  }
};

/** Text eingeben. Callback: void f(const char* text, HaText* sender) */
class HaText : public HaCommandEntity {
public:
  typedef void (*Callback)(const char* text, HaText* sender);
  explicit HaText(const char* key) : HaCommandEntity(key, "text") {}
  void onCommand(Callback cb) { cb_ = cb; }
  void setMinLength(uint8_t n) { min_ = n; }
  void setMaxLength(uint8_t n) { max_ = n; }
  void setPattern(const char* re) { pattern_ = re; }
  void setPassword(bool on) { pw_ = on; }
  bool setState(const char* t, bool force = false) {
    if (!sy::setText(val_, t) && !force && has(F_HASVAL)) {
      flag(F_TOUCHED, true);
      return true;
    }
    return changed();
  }
  const char* getCurrentState() const { return val_ ? val_ : ""; }

protected:
  char* val_ = nullptr;
  uint8_t min_ = 0, max_ = 255;
  const char* pattern_ = nullptr;
  bool pw_ = false;
  Callback cb_ = nullptr;
  void config(sy::HaOut& o) override {
    o.kt("state_topic", 's', "st");
    o.kt("command_topic", 'c', "st");
    if (min_) o.ki("min", min_);
    o.ki("max", max_);
    o.kv("pattern", pattern_);
    if (pw_) o.kv("mode", "password");
    common(o);
  }
  void states() override {
    if (const char* v = sy::core1::acquire(val_)) pub("st", v);  // loop1 tauscht den Zeiger
  }
  void command(const char* what, const char* p, bool restore) override {
    if (strcmp(what, "st") || !restoreOk(restore)) return;
    beforeCb();
    if (cb_) cb_(p, this);
    if (takeCmd()) setState(p);
  }
};

struct HaRgb {
  uint8_t r, g, b;
  bool operator==(const HaRgb& o) const { return r == o.r && g == o.g && b == o.b; }
};

/** Licht: an/aus, optional Helligkeit, Farbtemperatur (Mireds), RGB. */
class HaLight : public HaCommandEntity {
public:
  enum Feature : uint8_t { Brightness = 1, ColorTemp = 2, Rgb = 4 };
  typedef void (*StateCb)(bool state, HaLight* sender);
  typedef void (*BrightnessCb)(uint8_t brightness, HaLight* sender);
  typedef void (*ColorTempCb)(uint16_t mireds, HaLight* sender);
  typedef void (*RgbCb)(HaRgb color, HaLight* sender);
  HaLight(const char* key, uint8_t features = 0) : HaCommandEntity(key, "light"), feat_(features) {}
  void onStateCommand(StateCb cb) { stCb_ = cb; }
  void onBrightnessCommand(BrightnessCb cb) { briCb_ = cb; }
  void onColorTemperatureCommand(ColorTempCb cb) { ctCb_ = cb; }
  void onRGBColorCommand(RgbCb cb) { rgbCb_ = cb; }
  /** Helligkeit 0…scale (Standard 255) */
  void setBrightnessScale(uint8_t s) { scale_ = s; }
  void setMinMireds(uint16_t m) { minM_ = m; }
  void setMaxMireds(uint16_t m) { maxM_ = m; }

  bool setState(bool on, bool force = false) { return upd(st_, on, force); }
  bool setBrightness(uint8_t v, bool force = false) { return upd(bri_, v, force); }
  bool setColorTemperature(uint16_t m, bool force = false) { return upd(ct_, m, force); }
  bool setRGBColor(HaRgb c, bool force = false) { return upd(rgb_, c, force); }
  void setCurrentState(bool on) {
    st_ = on;
    flag(F_HASVAL, true);
  }
  void setCurrentBrightness(uint8_t v) { bri_ = v; }
  void setCurrentColorTemperature(uint16_t m) { ct_ = m; }
  void setCurrentRGBColor(HaRgb c) { rgb_ = c; }
  bool getCurrentState() const { return st_; }
  uint8_t getCurrentBrightness() const { return bri_; }
  uint16_t getCurrentColorTemperature() const { return ct_; }
  HaRgb getCurrentRGBColor() const { return rgb_; }

protected:
  uint8_t feat_, bri_ = 255, scale_ = 255;
  bool st_ = false;
  uint16_t ct_ = 300, minM_ = 153, maxM_ = 500;
  HaRgb rgb_ = {255, 255, 255};
  StateCb stCb_ = nullptr;
  BrightnessCb briCb_ = nullptr;
  ColorTempCb ctCb_ = nullptr;
  RgbCb rgbCb_ = nullptr;
  template <typename T>
  bool upd(T& cur, T v, bool force) {
    if (cur == v && !force && has(F_HASVAL)) {
      flag(F_TOUCHED, true);
      return true;
    }
    cur = v;
    return changed();
  }
  void config(sy::HaOut& o) override {
    o.kt("state_topic", 's', "st");
    o.kt("command_topic", 'c', "st");
    if (feat_ & Brightness) {
      o.kt("brightness_state_topic", 's', "bri");
      o.kt("brightness_command_topic", 'c', "bri");
      o.ki("brightness_scale", scale_);
    }
    if (feat_ & ColorTemp) {
      o.kt("color_temp_state_topic", 's', "ct");
      o.kt("color_temp_command_topic", 'c', "ct");
      o.ki("min_mireds", minM_);
      o.ki("max_mireds", maxM_);
    }
    if (feat_ & Rgb) {
      o.kt("rgb_state_topic", 's', "rgb");
      o.kt("rgb_command_topic", 'c', "rgb");
    }
    common(o);
  }
  void states() override {
    if (!has(F_HASVAL)) return;
    pubBool("st", st_);
    if (feat_ & Brightness) pubNum("bri", bri_, 0);
    if (feat_ & ColorTemp) pubNum("ct", ct_, 0);
    if (feat_ & Rgb) {
      char b[16];
      snprintf(b, sizeof(b), "%u,%u,%u", rgb_.r, rgb_.g, rgb_.b);
      pub("rgb", b);
    }
  }
  void command(const char* what, const char* p, bool restore) override {
    if (!restoreOk(restore)) return;
    beforeCb();
    if (!strcmp(what, "st")) {
      bool on = !strcmp(p, "ON");
      if (stCb_) stCb_(on, this);
      if (takeCmd()) setState(on);
    } else if (!strcmp(what, "bri") && (feat_ & Brightness)) {
      uint8_t v = (uint8_t)atoi(p);
      if (briCb_) briCb_(v, this);
      if (takeCmd()) setBrightness(v);
    } else if (!strcmp(what, "ct") && (feat_ & ColorTemp)) {
      uint16_t v = (uint16_t)atoi(p);
      if (ctCb_) ctCb_(v, this);
      if (takeCmd()) setColorTemperature(v);
    } else if (!strcmp(what, "rgb") && (feat_ & Rgb)) {
      HaRgb c = {0, 0, 0};
      const char* s = p;
      c.r = (uint8_t)atoi(s);
      if ((s = strchr(s, ','))) c.g = (uint8_t)atoi(++s);
      if (s && (s = strchr(s, ','))) c.b = (uint8_t)atoi(++s);
      if (rgbCb_) rgbCb_(c, this);
      if (takeCmd()) setRGBColor(c);
    }
  }
};

/** Rollladen, Tor, Dach. Zustand + optional Position 0…100 + optional Neigung (Lamellen). */
class HaCover : public HaCommandEntity {
public:
  enum State : uint8_t { Unknown = 0, Open, Opening, Closed, Closing, Stopped };
  /** CmdStopTilt: HA „Neigung stoppen“ (nur mit enableTilt) */
  enum Command : uint8_t { CmdOpen, CmdClose, CmdStop, CmdStopTilt };
  typedef void (*Callback)(Command cmd, HaCover* sender);
  typedef void (*PositionCb)(int16_t position, HaCover* sender);
  typedef void (*TiltCb)(int16_t tilt, HaCover* sender);
  /** position: Position melden/einstellen können */
  HaCover(const char* key, bool position = false) : HaCommandEntity(key, "cover", false), pos_(position) {}
  void onCommand(Callback cb) { cb_ = cb; }
  void onPositionCommand(PositionCb cb) { posCb_ = cb; }
  /** Neigung (Lamellen, Lamellendach): Wert tiltMin…tiltMax (Standard 0…100, HA zeigt 0…100 %).
   *  HA sendet „Neigung öffnen“ = tiltMax, „schließen“ = tiltMin, Schieber = Zwischenwerte. */
  void enableTilt(int16_t tiltMin = 0, int16_t tiltMax = 100) {
    tilt_on_ = true;
    tmin_ = tiltMin;
    tmax_ = tiltMax;
  }
  /** Optional: Winkel der Lamellen bei tiltMin/tiltMax in Grad (−90…90) – HA berechnet daraus,
   *  welche Stellung „offen“ (0°) und welche „zu“ ist (HA 2026.12). */
  void setTiltAngles(int8_t startAngle, int8_t endAngle) {
    a0_ = startAngle;
    a1_ = endAngle;
    angles_ = true;
  }
  void onTiltCommand(TiltCb cb) { tiltCb_ = cb; }
  bool setTilt(int16_t t, bool force = false) {
    if (t == tilt_ && !force && has(F_HASVAL)) return touched();
    tilt_ = t;
    return changed();
  }
  void setCurrentTilt(int16_t t) { tilt_ = t; }
  int16_t getCurrentTilt() const { return tilt_; }
  bool setState(State s, bool force = false) {
    if (s == st_ && !force && has(F_HASVAL)) return touched();
    st_ = s;
    return changed();
  }
  /** Im Positions-Callback: setPosition(aktuelle Position) → HA zeigt nicht das Ziel, sondern den
   *  echten Stand (den meldet der Sketch während der Fahrt selbst). */
  bool setPosition(int16_t p, bool force = false) {
    if (p == position_ && !force && has(F_HASVAL)) return touched();
    position_ = p;
    return changed();
  }
  void setCurrentState(State s) {
    st_ = s;
    flag(F_HASVAL, true);
  }
  void setCurrentPosition(int16_t p) { position_ = p; }
  State getCurrentState() const { return st_; }
  int16_t getCurrentPosition() const { return position_; }

protected:
  State st_ = Unknown;
  int16_t position_ = -1;
  bool pos_;
  bool tilt_on_ = false, angles_ = false;
  int16_t tilt_ = INT16_MIN, tmin_ = 0, tmax_ = 100;  // INT16_MIN = noch unbekannt
  int8_t a0_ = 0, a1_ = 0;
  Callback cb_ = nullptr;
  PositionCb posCb_ = nullptr;
  TiltCb tiltCb_ = nullptr;
  bool touched() {  // unverändert gesetzt – zählt im Callback trotzdem als „selbst gesetzt“
    flag(F_TOUCHED, true);
    return true;
  }
  void config(sy::HaOut& o) override {
    o.kt("state_topic", 's', "st");
    o.kt("command_topic", 'c', "st");
    if (pos_) {
      o.kt("position_topic", 's', "pos");
      o.kt("set_position_topic", 'c', "pos");
    }
    if (tilt_on_) {
      o.kt("tilt_status_topic", 's', "tilt");
      o.kt("tilt_command_topic", 'c', "tilt");
      if (tmin_ != 0) o.ki("tilt_min", tmin_);
      if (tmax_ != 100) o.ki("tilt_max", tmax_);
      if (angles_) {
        o.ki("tilt_start_angle", a0_);
        o.ki("tilt_end_angle", a1_);
      }
    }
    common(o);
  }
  void states() override {
    static const char* const S[] = {"None", "open", "opening", "closed", "closing", "stopped"};
    if (st_ != Unknown) pub("st", S[st_]);
    if (pos_ && position_ >= 0) pubNum("pos", position_, 0);
    if (tilt_on_ && tilt_ != INT16_MIN) pubNum("tilt", tilt_, 0);
  }
  void command(const char* what, const char* p, bool restore) override {
    if (restore) return;
    if (!strcmp(what, "st")) {
      Command c = !strcmp(p, "OPEN") ? CmdOpen : !strcmp(p, "CLOSE") ? CmdClose : CmdStop;
      if (cb_) cb_(c, this);
    } else if (!strcmp(what, "pos") && pos_) {
      int16_t v = (int16_t)atoi(p);
      beforeCb();
      if (posCb_) posCb_(v, this);
      if (takeCmd()) setPosition(v);
    } else if (!strcmp(what, "tilt") && tilt_on_) {
      if (!strcmp(p, "stop")) {  // payload_stop_tilt (Standard „stop“)
        if (cb_) cb_(CmdStopTilt, this);
        return;
      }
      int16_t v = (int16_t)atoi(p);
      beforeCb();
      if (tiltCb_) tiltCb_(v, this);
      if (takeCmd()) setTilt(v);
    }
  }
};

/** Lüfter: an/aus, Drehzahl in % (Stufen über setSpeedRange), Oszillation. */
class HaFan : public HaCommandEntity {
public:
  enum Feature : uint8_t { Speed = 1, Oscillation = 2 };
  typedef void (*StateCb)(bool state, HaFan* sender);
  typedef void (*SpeedCb)(uint16_t speed, HaFan* sender);
  typedef void (*OscCb)(bool on, HaFan* sender);
  HaFan(const char* key, uint8_t features = 0) : HaCommandEntity(key, "fan"), feat_(features) {}
  void onStateCommand(StateCb cb) { stCb_ = cb; }
  void onSpeedCommand(SpeedCb cb) { spCb_ = cb; }
  void onOscillationCommand(OscCb cb) { oscCb_ = cb; }
  void setSpeedRangeMin(uint16_t v) { min_ = v; }
  void setSpeedRangeMax(uint16_t v) { max_ = v; }
  bool setState(bool on, bool force = false) { return upd(st_, on, force); }
  bool setSpeed(uint16_t v, bool force = false) { return upd(speed_, v, force); }
  bool setOscillation(bool on, bool force = false) { return upd(osc_, on, force); }
  void setCurrentState(bool on) {
    st_ = on;
    flag(F_HASVAL, true);
  }
  void setCurrentSpeed(uint16_t v) { speed_ = v; }
  bool getCurrentState() const { return st_; }
  uint16_t getCurrentSpeed() const { return speed_; }
  bool getCurrentOscillation() const { return osc_; }

protected:
  uint8_t feat_;
  bool st_ = false, osc_ = false;
  uint16_t speed_ = 0, min_ = 1, max_ = 100;
  StateCb stCb_ = nullptr;
  SpeedCb spCb_ = nullptr;
  OscCb oscCb_ = nullptr;
  template <typename T>
  bool upd(T& cur, T v, bool force) {
    if (cur == v && !force && has(F_HASVAL)) {
      flag(F_TOUCHED, true);
      return true;
    }
    cur = v;
    return changed();
  }
  void config(sy::HaOut& o) override {
    o.kt("state_topic", 's', "st");
    o.kt("command_topic", 'c', "st");
    if (feat_ & Speed) {
      o.kt("percentage_state_topic", 's', "spd");
      o.kt("percentage_command_topic", 'c', "spd");
      o.ki("speed_range_min", min_);
      o.ki("speed_range_max", max_);
    }
    if (feat_ & Oscillation) {
      o.kt("oscillation_state_topic", 's', "osc");
      o.kt("oscillation_command_topic", 'c', "osc");
    }
    common(o);
  }
  void states() override {
    if (!has(F_HASVAL)) return;
    pubBool("st", st_);
    if (feat_ & Speed) pubNum("spd", speed_, 0);
    if (feat_ & Oscillation) pubBool("osc", osc_, "oscillate_on", "oscillate_off");
  }
  void command(const char* what, const char* p, bool restore) override {
    if (!restoreOk(restore)) return;
    beforeCb();
    if (!strcmp(what, "st")) {
      bool on = !strcmp(p, "ON");
      if (stCb_) stCb_(on, this);
      if (takeCmd()) setState(on);
    } else if (!strcmp(what, "spd") && (feat_ & Speed)) {
      uint16_t v = (uint16_t)atoi(p);
      if (spCb_) spCb_(v, this);
      if (takeCmd()) setSpeed(v);
    } else if (!strcmp(what, "osc") && (feat_ & Oscillation)) {
      bool on = !strcmp(p, "oscillate_on");
      if (oscCb_) oscCb_(on, this);
      if (takeCmd()) setOscillation(on);
    }
  }
};

/** Heizung/Klima (HVAC). Betriebsarten als Text-Liste: "off;heat;cool;auto". */
class HaClimate : public HaCommandEntity {
public:
  typedef void (*TempCb)(float target, HaClimate* sender);
  typedef void (*ModeCb)(const char* mode, HaClimate* sender);
  typedef void (*PowerCb)(bool on, HaClimate* sender);
  explicit HaClimate(const char* key) : HaCommandEntity(key, "climate") {}
  void onTargetTemperatureCommand(TempCb cb) { tCb_ = cb; }
  void onModeCommand(ModeCb cb) { mCb_ = cb; }
  void onFanModeCommand(ModeCb cb) { fCb_ = cb; }
  void onSwingModeCommand(ModeCb cb) { sCb_ = cb; }
  void onPowerCommand(PowerCb cb) { pCb_ = cb; }
  /** "off;heat;cool;auto;dry;fan_only;heat_cool" */
  void setModes(const char* semi) { modes_ = semi; }
  void setFanModes(const char* semi) { fanModes_ = semi; }
  void setSwingModes(const char* semi) { swingModes_ = semi; }
  void setMinTemp(float v) { min_ = v; }
  void setMaxTemp(float v) { max_ = v; }
  void setTempStep(float v) { step_ = v; }
  /** 'C' oder 'F' */
  void setTemperatureUnit(char u) { unit_ = u; }
  /** Ohne Soll-Temperatur (nur Ist-Wert und Betriebsart) */
  void setTargetTemperatureEnabled(bool on) { target_ = on; }

  bool setCurrentTemperature(float v, bool force = false) { return upd(cur_, v, force, 1); }
  bool setTargetTemperature(float v, bool force = false) { return upd(tgt_, v, force, 2); }
  bool setMode(const char* m, bool force = false) { return updS(mode_, m, force); }
  bool setFanMode(const char* m, bool force = false) { return updS(fan_, m, force); }
  bool setSwingMode(const char* m, bool force = false) { return updS(swing_, m, force); }
  /** off, heating, cooling, drying, idle, fan, preheating, defrosting */
  bool setAction(const char* a, bool force = false) { return updS(action_, a, force); }
  float getCurrentTemperature() const { return cur_; }
  float getTargetTemperature() const { return tgt_; }
  const char* getMode() const { return mode_ ? mode_ : ""; }

protected:
  const char *modes_ = "off;heat", *fanModes_ = nullptr, *swingModes_ = nullptr;
  char *mode_ = nullptr, *fan_ = nullptr, *swing_ = nullptr, *action_ = nullptr;
  float cur_ = NAN, tgt_ = NAN, min_ = 7, max_ = 35, step_ = 0.5f;
  char unit_ = 'C';
  bool target_ = true;
  TempCb tCb_ = nullptr;
  ModeCb mCb_ = nullptr, fCb_ = nullptr, sCb_ = nullptr;
  PowerCb pCb_ = nullptr;
  bool upd(float& cur, float v, bool force, uint8_t) {
    if (cur == v && !force && has(F_HASVAL)) {
      flag(F_TOUCHED, true);
      return true;
    }
    cur = v;
    return changed();
  }
  bool updS(char*& cur, const char* v, bool force) {
    if (!sy::setText(cur, v) && !force && has(F_HASVAL)) {
      flag(F_TOUCHED, true);
      return true;
    }
    return changed();
  }
  int8_t prec() const { return step_ < 0.5f ? 2 : step_ < 1 ? 1 : 0; }
  // ArduinoHA HAHVAC: temp_cmd_t ebenfalls ×10^p
  int8_t legacyCmdPrecision(const char* what) const override { return !strcmp(what, "tgt") ? prec() : 0; }
  void config(sy::HaOut& o) override {
    o.kt("current_temperature_topic", 's', "cur");
    if (target_) {
      o.kt("temperature_state_topic", 's', "tgt");
      o.kt("temperature_command_topic", 'c', "tgt");
    }
    o.kt("mode_state_topic", 's', "mode");
    o.kt("mode_command_topic", 'c', "mode");
    o.list("modes", modes_);
    o.kt("action_topic", 's', "act");
    o.kt("power_command_topic", 'c', "pow");
    if (fanModes_) {
      o.kt("fan_mode_state_topic", 's', "fan");
      o.kt("fan_mode_command_topic", 'c', "fan");
      o.list("fan_modes", fanModes_);
    }
    if (swingModes_) {
      o.kt("swing_mode_state_topic", 's', "swing");
      o.kt("swing_mode_command_topic", 'c', "swing");
      o.list("swing_modes", swingModes_);
    }
    o.kf("min_temp", min_, -1);
    o.kf("max_temp", max_, -1);
    o.kf("temp_step", step_, -1);
    o.kv("temperature_unit", unit_ == 'F' ? "F" : "C");
    o.kf("precision", step_ < 0.5f ? 0.1f : step_ < 1 ? 0.5f : 1.0f, 1);
    common(o);
  }
  void states() override {
    if (cur_ == cur_) pubNum("cur", cur_, prec());  // NaN = noch kein Wert
    if (target_ && tgt_ == tgt_) pubNum("tgt", tgt_, prec());
    if (mode_) pub("mode", mode_);
    if (action_) pub("act", action_);
    if (fan_) pub("fan", fan_);
    if (swing_) pub("swing", swing_);
  }
  void command(const char* what, const char* p, bool restore) override {
    if (!restoreOk(restore)) return;
    if (restore && (!strcmp(what, "cur") || !strcmp(what, "act"))) return;  // Messwerte nie zurückholen
    beforeCb();
    if (!strcmp(what, "tgt")) {
      float v = (float)atof(p);
      if (tCb_) tCb_(v, this);
      if (takeCmd()) setTargetTemperature(v);
    } else if (!strcmp(what, "mode")) {
      if (mCb_) mCb_(p, this);
      if (takeCmd()) setMode(p);
    } else if (!strcmp(what, "fan")) {
      if (fCb_) fCb_(p, this);
      if (takeCmd()) setFanMode(p);
    } else if (!strcmp(what, "swing")) {
      if (sCb_) sCb_(p, this);
      if (takeCmd()) setSwingMode(p);
    } else if (!strcmp(what, "pow") && !restore) {
      if (pCb_) pCb_(!strcmp(p, "ON"), this);
    }
  }
};

/** Schloss. */
class HaLock : public HaCommandEntity {
public:
  enum State : uint8_t { Unknown = 0, Locked, Unlocked, Locking, Unlocking, Jammed, Open, Opening };
  enum Command : uint8_t { CmdLock, CmdUnlock, CmdOpen };
  typedef void (*Callback)(Command cmd, HaLock* sender);
  /** open: Tür kann auch „öffnen“ (Falle ziehen) */
  HaLock(const char* key, bool open = false) : HaCommandEntity(key, "lock", false), open_(open) {}
  void onCommand(Callback cb) { cb_ = cb; }
  bool setState(State s, bool force = false) {
    if (s == st_ && !force && has(F_HASVAL)) return true;
    st_ = s;
    return changed();
  }
  void setCurrentState(State s) {
    st_ = s;
    flag(F_HASVAL, true);
  }
  State getCurrentState() const { return st_; }

protected:
  State st_ = Unknown;
  bool open_;
  Callback cb_ = nullptr;
  void config(sy::HaOut& o) override {
    o.kt("state_topic", 's', "st");
    o.kt("command_topic", 'c', "st");
    if (open_) o.kv("payload_open", "OPEN");
    common(o);
  }
  void states() override {
    static const char* const S[] = {"", "LOCKED", "UNLOCKED", "LOCKING", "UNLOCKING", "JAMMED", "OPEN", "OPENING"};
    if (st_ != Unknown) pub("st", S[st_]);
  }
  void command(const char* what, const char* p, bool restore) override {
    if (restore || strcmp(what, "st")) return;
    Command c = !strcmp(p, "LOCK") ? CmdLock : !strcmp(p, "OPEN") ? CmdOpen : CmdUnlock;
    if (cb_) cb_(c, this);
  }
};

/** Ereignis (HA-Entität „event“): Typen "press;double;long", auslösen mit trigger("press"). */
class HaEvent : public HaEntity {
public:
  explicit HaEvent(const char* key) : HaEntity(key, "event") { flag(F_NORETAIN, true); }
  void setEventTypes(const char* semi) { types_ = semi; }
  /** pressCount > 0: zusätzlich Attribut press_count (für "multi_press", HA-Standard). */
  bool trigger(const char* type, uint8_t pressCount = 0) {
    if (!sy::Ha::get().ready()) return false;
    char b[80];
    if (pressCount)
      snprintf(b, sizeof(b), "{\"event_type\":\"%s\",\"press_count\":%u}", type, (unsigned)pressCount);
    else
      snprintf(b, sizeof(b), "{\"event_type\":\"%s\"}", type);
    return pub("ev", b);
  }

protected:
  const char* types_ = "press";
  bool hasState() const override { return false; }
  void config(sy::HaOut& o) override {
    o.kt("state_topic", 's', "ev");
    o.list("event_types", types_);
  }
};

/** Taster mit den Standard-Ereignissen von Home Assistant (ab 2026.12: Auslöser „Taste gedrückt“
 *  inkl. Doppel-/Dreifachdruck, „Taste gehalten“ mit Wiederholung, „Halten beendet“).
 *  In jedem loop() den Tasterzustand übergeben – Entprellen und Erkennen macht die Klasse:
 *    HaButtonEvent taster("taster");            // im setup(): taster.setName("Taster");
 *    void loop() { node.loop(); taster.update(digitalRead(PIN) == LOW); }
 *  Gesendet (event_type): press_start / press_end (Taste runter / wieder los, kurz),
 *  long_press_start / long_press_end (lang gedrückt / losgelassen), danach die Auswertung
 *  single_press (genau 1 kurzer Druck) oder multi_press mit press_count 2…n.
 *  Wiederholung beim Halten macht HA selbst (Intervall im Auslöser), nicht das Gerät. */
class HaButtonEvent : public HaEvent {
public:
  explicit HaButtonEvent(const char* key) : HaEvent(key) {
    setDeviceClass("button");
    syncTypes();
  }
  /** Ab dieser Dauer gilt ein Druck als lang (Standard 500 ms). */
  void setLongPressTime(uint16_t ms) { longMs_ = ms; }
  /** So lange nach dem Loslassen auf einen weiteren Druck warten (Standard 400 ms). */
  void setMultiPressWindow(uint16_t ms) { multiMs_ = ms; }
  /** Höchstens so viele Drücke zählen (Standard 4 = bis Vierfachdruck; 1 = kein Mehrfachdruck,
   *  dann kommt single_press sofort beim Loslassen). */
  void setMaxPresses(uint8_t n) {
    maxPresses_ = n ? n : 1;
    syncTypes();
  }
  void setDebounce(uint8_t ms) { debMs_ = ms; }
  /** Zustand des Tasters (true = gedrückt), in jedem loop() aufrufen. */
  void update(bool pressed) {
    uint32_t now = millis();
    if (pressed != raw_) {
      raw_ = pressed;
      rawAt_ = now;
    }
    if (raw_ != down_ && now - rawAt_ >= debMs_) {
      down_ = raw_;
      if (down_) {
        downAt_ = now;
        long_ = false;
        trigger("press_start");
      } else if (long_) {
        trigger("long_press_end");
      } else {
        trigger("press_end");
        upAt_ = now;
        if (++count_ >= maxPresses_) gesture();
      }
    }
    if (down_ && !long_ && now - downAt_ >= longMs_) {
      long_ = true;
      if (count_) gesture();  // vorher kurz gedrückt → diese Serie ist fertig
      trigger("long_press_start");
    }
    if (!down_ && count_ && now - upAt_ >= multiMs_) gesture();
  }
  bool isPressed() const { return down_; }

protected:
  uint16_t longMs_ = 500, multiMs_ = 400;
  uint8_t debMs_ = 30, maxPresses_ = 4, count_ = 0;
  bool raw_ = false, down_ = false, long_ = false;
  uint32_t rawAt_ = 0, downAt_ = 0, upAt_ = 0;
  void gesture() {
    if (count_ == 1)
      trigger("single_press");
    else
      trigger("multi_press", count_);
    count_ = 0;
  }
  void syncTypes() {
    // Nur Typen melden, deren Bedeutung immer stimmt (HA-Regel); multi_press nur mit single_press
    setEventTypes(maxPresses_ > 1 ? "press_start;press_end;long_press_start;long_press_end;single_press;multi_press"
                                  : "press_start;press_end;long_press_start;long_press_end;single_press");
  }
};

/** Geräte-Auslöser für HA-Automationen (device_automation), z. B. type "button_short_press",
 *  subtype "button_1". Auslösen mit trigger(). */
class HaDeviceTrigger : public HaEntity {
public:
  HaDeviceTrigger(const char* key, const char* type, const char* subtype) : HaEntity(key, "device_automation"), type_(type), sub_(subtype) { flag(F_NORETAIN, true); }
  bool trigger() { return sy::Ha::get().ready() && pub("trg", "1"); }

protected:
  const char *type_, *sub_;
  bool hasState() const override { return false; }
  bool hasAvailability() const override { return false; }
  bool hasUniqueId() const override { return false; }
  void config(sy::HaOut& o) override {
    o.kv("automation_type", "trigger");
    o.kt("topic", 's', "trg");
    o.kv("type", type_);
    o.kv("subtype", sub_);
  }
};

/** Tag-Leser (RFID/NFC): tag(id) meldet einen gelesenen Tag an HA. */
class HaTagScanner : public HaEntity {
public:
  explicit HaTagScanner(const char* key) : HaEntity(key, "tag") { flag(F_NORETAIN, true); }
  bool tag(const char* id) { return sy::Ha::get().ready() && pub("tag", id); }

protected:
  bool hasState() const override { return false; }
  bool hasAvailability() const override { return false; }
  bool hasUniqueId() const override { return false; }
  void config(sy::HaOut& o) override { o.kt("topic", 's', "tag"); }
};

/** Ort per GPS (HA device_tracker). HA bestimmt daraus Zone bzw. „zu Hause“/„abwesend“ selbst.
 *  setLocation() sendet die Position als Attribute latitude/longitude/gps_accuracy (+ altitude). */
class HaDeviceTracker : public HaEntity {
public:
  explicit HaDeviceTracker(const char* key) : HaEntity(key, "device_tracker") { flag(F_ATTR, true); }
  /** accuracyM: Genauigkeit in Metern (z. B. HDOP × 5); altM: Höhe oder NAN. */
  bool setLocation(double lat, double lon, float accuracyM, float altM = NAN) {
    char b[128], x[24];
    strcpy(b, "{\"latitude\":");
    num(x, lat, 6);
    strcat(b, x);
    strcat(b, ",\"longitude\":");
    num(x, lon, 6);
    strcat(b, x);
    strcat(b, ",\"gps_accuracy\":");
    num(x, accuracyM < 1 ? 1 : accuracyM, 0);
    strcat(b, x);
    if (!isnan(altM)) {
      strcat(b, ",\"altitude\":");
      num(x, altM, 1);
      strcat(b, x);
    }
    strcat(b, "}");
    return setJsonAttributes(b);
  }

protected:
  bool hasState() const override { return false; }
  void config(sy::HaOut& o) override { o.kv("source_type", "gps"); }
  static void num(char* b, double v, int p) {
#if defined(__AVR__)
    dtostrf(v, 1, p, b);
#else
    snprintf(b, 24, "%.*f", p, v);
#endif
  }
};

// ======================= Verwaltung =======================

namespace sy {

inline bool Ha::publishState(HaEntity* e, const char* what, const char* payload, bool retain) {
  if (capBuf_) {  // saveCmdStates: Datensatz key\0what\0payload\0
    size_t kl = strlen(e->key_), wl = strlen(what), pl = strlen(payload);
    if (capLen_ + kl + wl + pl + 3 > capMax_) return capFull_ = true, false;
    memcpy(capBuf_ + capLen_, e->key_, kl + 1);
    memcpy(capBuf_ + capLen_ + kl + 1, what, wl + 1);
    memcpy(capBuf_ + capLen_ + kl + wl + 2, payload, pl + 1);
    capLen_ += kl + wl + pl + 3;
    return true;
  }
  if (!m_ || !m_->connected()) return false;
  char t[112];
  snprintf(t, sizeof(t), "%s/%s/s/%s", base_, e->key_, what);
  return m_->publish(t, payload, retain);
}

inline bool Ha::publishConfig(HaEntity* e, bool remove) {
  if (!m_ || !m_->connected()) return false;
  const HaDevice* d = e->dev_ ? e->dev_ : &dev_;
  char t[128];
  snprintf(t, sizeof(t), "%s/%s/%s/%s/config", prefix_, e->comp_, d->id_, e->key_);
  if (remove) return m_->publish(t, "", true);
  // zweimal erzeugen: erst Länge zählen, dann schreiben (kein Puffer für das ganze JSON)
  for (uint8_t pass = 0; pass < 2; pass++) {
    HaOut o(pass ? m_->client() : nullptr);
    o.open();
    o.key("~");
    o.ch('"');
    o.raw(base_);
    o.ch('/');
    o.raw(e->key_);
    o.ch('"');
    o.kv("name", e->name_);
    if (e->hasUniqueId()) {
      o.key("unique_id");
      if (e->uid_)
        o.str(e->uid_);
      else {
        o.ch('"');
        if (!d->plain_) {
          o.raw(d->id_);
          o.ch('_');
        }
        o.raw(e->key_);
        o.ch('"');
      }
    }
    if (e->oid_) {
      o.key("default_entity_id");
      o.ch('"');
      o.raw(e->comp_);
      o.ch('.');
      o.raw(e->oid_);
      o.ch('"');
    }
    o.kv("icon", e->icon_);
    o.kv("device_class", e->devClass_);
    if (e->cat_) o.kv("entity_category", e->cat_ == HaEntity::Diagnostic ? "diagnostic" : "config");
    if (e->has(HaEntity::F_DISABLED)) o.kb("enabled_by_default", false);
    if (e->hasAvailability()) {
      if (e->has(HaEntity::F_AVAIL)) {
        o.key("availability");
        o.raw("[{\"topic\":");
        o.str(avail_);
        o.raw("},{\"topic\":\"~/s/avail\"}]");
        o.kv("availability_mode", "all");
      } else
        o.kv("availability_topic", avail_);
    }
    if (e->has(HaEntity::F_ATTR)) o.kt("json_attributes_topic", 's', "attr");
    if (sleep_ && retainCmd_ && e->retainsCommand()) o.kb("retain", true);  // Befehl wartet am Broker, bis das Gerät wach ist
    e->config(o);
    if (o.cmd) o.ki("qos", 1);  // HA sendet Befehle bestätigt, das Gerät abonniert mit QoS 1 (PUBACK)
    o.cmd = false;
    d->write(o, &dev_);
    o.key("origin");
    o.raw("{\"name\":\"Sketchyard\"}");
    o.close();
    if (!pass) {
      if (!m_->beginPublish(t, o.size(), true)) return false;
    } else {
      o.flush();
      m_->endPublish();
    }
  }
  return true;
}

inline void Ha::allPending(bool cfg) {
  uint16_t skip = cfg ? resume_ : 0;  // A26b: in einem früheren Aufwachen schon gesendet
  resume_ = 0;
  lead_ = false;
  for (HaEntity* e = haFirst(); e; e = e->next_) {
    if (cfg) e->flag(HaEntity::F_CFG, !skip);
    if (skip) skip--;
    e->flag(HaEntity::F_STATE, e->hasState());
    e->flag(HaEntity::F_AVAIL_SENT | HaEntity::F_ATTR_SENT, false);
  }
  cfgSkipped_ = !cfg;
  entsSent_ = !cfg;  // 0.23: nach einer vollständigen Discovery-Runde die Liste melden
  entsHead_ = haFirst();
  cursor_ = haFirst();
}

/** 1.1.3: still aufgewacht, Discovery unvollständig. Zustände der schon gemeldeten Entitäten liegen am Broker und
 *  gehen nicht noch einmal hinaus; was der Sketch in diesem Aufwachen gesetzt hat, bleibt vorgemerkt. */
inline void Ha::resumeDiscovery() {
  uint16_t i = 0;
  leadState_ = nullptr;
  for (HaEntity* e = haFirst(); e; e = e->next_, i++) {
    bool missing = i >= resume_, last = i + 1 == resume_ && resumeState_;
    e->flag(HaEntity::F_CFG, missing);
    if (!missing && !last) continue;
    e->flag(HaEntity::F_STATE, e->hasState());
    e->flag(HaEntity::F_AVAIL_SENT | HaEntity::F_ATTR_SENT, false);
    if (last) leadState_ = e;
  }
  resume_ = 0;
  cfgSkipped_ = entsSent_ = false;
  entsHead_ = cursor_ = haFirst();
  lead_ = true;
}

/** 1.1.3: Vor allen Werten den nächsten fehlenden Eintrag senden (fehlt keiner: die Liste). Sonst füllen die Werte
 *  jede kurze Wachzeit und die Discovery kommt nie weiter. false = Warteschlange voll, später noch einmal. */
inline bool Ha::leadStep() {
  if (HaEntity* e = leadState_) {
    leadState_ = nullptr;
    if (e->has(HaEntity::F_STATE)) {
      e->flag(HaEntity::F_STATE, false);
      e->lastPub_ = millis();
      e->states();
    }
    e->sendAttrAvail();
  }
  HaEntity* e = haFirst();
  while (e && !e->has(HaEntity::F_CFG)) e = e->next_;
  if (e) {
    if (!publishConfig(e)) return false;
    e->flag(HaEntity::F_CFG, false);
  } else if (!(entsSent_ = publishEnts())) {
    return false;
  }
  lead_ = false;
  return true;
}

/** 0.23: Liste der eigenen Discovery-Topics an die App (sketchyard/<id>/dev/ents, nicht retained):
 *  ["comp/devId/key",…]. Die App löscht damit verwaiste Einträge (gelöschte Pin-Zeilen). */
inline bool Ha::publishEnts() {
  if (!avail_) return true;  // keine Verfügbarkeit: nie eine Liste (sonst bliebe busy() stehen)
  if (!m_ || !m_->connected()) return false;
  const char* a = strrchr(avail_, '/');
  if (!a || strcmp(a, "/avail")) return true;  // fremdes Topic-Schema: nichts melden
  char t[72];
  int n = snprintf(t, sizeof(t), "%.*s/ents", (int)(a - avail_), avail_);
  if (n <= 0 || n >= (int)sizeof(t)) return true;
  uint16_t cnt = 0;
  for (HaEntity* e = haFirst(); e; e = e->next_) cnt++;
  for (uint8_t pass = 0; pass < 2; pass++) {
    HaOut o(pass ? m_->client() : nullptr);
    o.open();
    o.ki("n", cnt);  // Anzahl: die App prüft, ob die Liste vollständig ankam
    o.key("e");
    o.ch('[');
    bool any = false;
    for (HaEntity* e = haFirst(); e; e = e->next_) {
      const HaDevice* d = e->dev_ ? e->dev_ : &dev_;
      if (any) o.ch(',');
      any = true;
      o.ch('"');
      o.raw(e->comp_);
      o.ch('/');
      o.raw(d->id_);
      o.ch('/');
      o.raw(e->key_);
      o.ch('"');
    }
    o.ch(']');
    o.close();
    if (!pass) {
#if defined(SY_LORA) && SY_LORA
      // passt nie in Warteschlange oder Gateway (über ~100 Einträge): keine Liste, die App räumt dann nicht auf
      if (o.size() > HaLink::ENTS_MAX) return true;
#endif
      if (!m_->beginPublish(t, o.size(), false)) return false;
    } else {
      o.flush();
      m_->endPublish();
    }
  }
  return true;
}

inline uint16_t Ha::configsSentCount() const {
  if (!up_ || cfgSkipped_) return 0;
  uint16_t n = 0;
  for (HaEntity* e = haFirst(); e && !e->has(HaEntity::F_CFG); e = e->next_) n++;
  return n;
}

inline bool Ha::configsSent() const {
  if (!up_ || cfgSkipped_ || cursor_) return false;
  for (HaEntity* e = haFirst(); e; e = e->next_)
    if (e->has(HaEntity::F_CFG)) return false;
  return true;
}

inline bool Ha::legacyMsg(const char* topic, const char* payload) {
  size_t ll = strlen(legacy_);
  if (strncmp(topic, legacy_, ll) || topic[ll] != '/') return false;
  if (!restoring_ || !*payload) return true;
  const char* k = topic + ll + 1;
  const char* s = strchr(k, '/');
  if (!s || strchr(s + 1, '/')) return true;
  s++;
  // ArduinoHA-Endungen → Sketchyard-Attribut; stat_t (Gerätezustand) gewinnt gegen cmd_t
  static const char* const map[][2] = {{"", "st"}, {"bri_", "bri"}, {"clr_temp_", "ct"}, {"rgb_", "rgb"},
                                       {"temp_", "tgt"}, {"mode_", "mode"}, {"pct_", "spd"}};
  const char* what = nullptr;
  bool stat = false;
  for (auto& m : map) {
    size_t pl = strlen(m[0]);
    if (strncmp(s, m[0], pl)) continue;
    if (!strcmp(s + pl, "stat_t")) stat = true;
    else if (strcmp(s + pl, "cmd_t")) continue;
    what = m[1];
    break;
  }
  if (!what) return true;
  size_t kl = (size_t)(s - 1 - k);
  HaEntity* e = haFirst();
  for (; e; e = e->next_)
    if (strlen(e->key_) == kl && !strncmp(e->key_, k, kl)) break;
  if (!e || !e->restoreWanted()) return true;
  legacyPut(e, what, stat ? 1 : 0, payload);
  return true;
}

inline void Ha::legacyPut(HaEntity* e, const char* what, uint8_t stat, const char* payload) {
  Legacy** pp = &legacyList_;
  for (; *pp; pp = &(*pp)->next)
    if ((*pp)->e == e && !strncmp((*pp)->what, what, sizeof((*pp)->what) - 1)) break;
  if (*pp) {
    if ((*pp)->stat == 2) return;           // neues Topic schon da, alter Wert zählt nicht
    if ((*pp)->stat > stat) return;         // Zustand schon da, alter Befehl zählt nicht
    Legacy* o = *pp;
    *pp = o->next;
    free(o);
  }
  if (stat == 2) payload = "";              // Marke braucht keinen Text
  size_t n = strlen(payload);
  Legacy* r = (Legacy*)malloc(sizeof(Legacy) + n);
  if (!r) return;
  r->e = e, r->stat = stat;
  strncpy(r->what, what, sizeof(r->what) - 1);
  r->what[sizeof(r->what) - 1] = 0;
  memcpy(r->payload, payload, n + 1);
  r->next = legacyList_;
  legacyList_ = r;
}

inline void Ha::legacyApply() {
  // Liste ist LIFO: umdrehen = Ankunftsreihenfolge (ersetzte Einträge stehen hinten). Kam unter dem neuen
  // Topic etwas (Marke) oder setzte der Sketch selbst (setState → F_SET), gewinnt das – unabhängig von der
  // Reihenfolge am Broker. Ein Startwert aus setCurrentState() verliert gegen den alten Wert.
  Legacy* rev = nullptr;
  while (legacyList_) {
    Legacy* r = legacyList_;
    legacyList_ = r->next;
    if (r->stat == 2 || r->e->has(HaEntity::F_SET)) r->e = nullptr;
    r->next = rev;
    rev = r;
  }
  restoring_ = true;  // dispatch mit restore wie vom Broker
  while (rev) {
    Legacy* r = rev;
    rev = r->next;
    if (r->e) {
      int8_t p = r->stat ? 0 : r->e->legacyCmdPrecision(r->what);
      if (p > 0) {
        // ArduinoHA: Befehl bei Precision p als Ganzzahl ×10^p (command_template), Zustand dezimal
        float v = (float)atof(r->payload);
        while (p--) v /= 10;
        char b[24];
        sy::fmtNum(b, sizeof(b), v, r->e->legacyCmdPrecision(r->what));
        dispatch(r->e, r->what, b, true);
      } else {
        dispatch(r->e, r->what, r->payload, true);
      }
    }
    free(r);
  }
  restoring_ = false;
}

inline void Ha::endRestore() {
  restoring_ = false;
  restored_ = true;
  char t[72];
  snprintf(t, sizeof(t), "%s/+/s/#", base_);
  m_->unsubscribe(t);
  if (legacySub(t, sizeof(t))) m_->unsubscribe(t);
  if (legacyList_) legacyApply();
  // Nichts gespeichert (erster Start, Broker leer) → Startwert melden statt leer lassen
  for (HaEntity* e = haFirst(); e; e = e->next_)
    if (e->restoreWanted() && !e->has(HaEntity::F_HASVAL)) e->flag(HaEntity::F_HASVAL, true);
  cursor_ = haFirst();  // Zustände jetzt senden
}

inline void Ha::synced() {
  if (!syncWait_) return;
  syncWait_ = false;
  // F_LOCAL bleibt für das ganze Aufwachen stehen: Die Marke garantiert keine Reihenfolge über
  // Topics hinweg (aedes liefert retained Befehle auch NACH dem Echo der Marke). Live-Befehle an
  // ein bestehendes Abo kommen ohne retain-Flag und gelten immer; nur ein retained (im Schlaf
  // gespeicherter) Befehl verliert gegen eine lokale Änderung in diesem Aufwachen.
  if (restoring_) endRestore();
}

inline void Ha::dispatch(HaEntity* e, const char* what, const char* payload, bool restore) {
  inCmd_ = true;  // Änderungen im Callback zählen nicht als lokale Änderung
  // Wiederherstellen setzt keinen „echten“ Wert: sonst käme bei Licht/Lüfter/Klima nur das erste
  // Attribut (st) durch und bri/rgb/ct… würden verworfen
  bool had = e->has(HaEntity::F_SET);
  e->command(what, payload, restore);
  if (restore && !had) e->flag(HaEntity::F_SET, false);
  inCmd_ = false;
}

inline size_t Ha::saveCmdStates(uint8_t* buf, size_t cap, bool* full) {
  capBuf_ = buf, capMax_ = cap, capLen_ = 0, capFull_ = false;
  for (HaEntity* e = haFirst(); e; e = e->next_)
    if (e->retainsCommand() && e->restoreWanted() && e->has(HaEntity::F_HASVAL)) e->states();
  capBuf_ = nullptr;
  if (full) *full = capFull_;
  return capLen_;
}

inline void Ha::wakeQuiet(const uint8_t* buf, size_t len) {
  restoring_ = true;  // dispatch mit restore wie vom Broker
  for (size_t i = 0; i < len;) {
    const char* k = reinterpret_cast<const char*>(buf + i);
    size_t kl = strnlen(k, len - i);
    if (i + kl + 1 >= len) break;
    const char* w = k + kl + 1;
    size_t wl = strnlen(w, len - i - kl - 1);
    if (i + kl + 1 + wl + 1 >= len) break;
    const char* p = w + wl + 1;
    size_t pl = strnlen(p, len - i - kl - wl - 2);
    if (i + kl + wl + pl + 3 > len) break;  // letzter Datensatz ohne \0 am Ende
    size_t rl = kl + wl + pl + 3;
    for (HaEntity* e = haFirst(); e; e = e->next_)
      if (!strcmp(e->key_, k)) {
        bool had = e->has(HaEntity::F_STATE);  // Sketch hat schon selbst gesetzt → bleibt zu senden
        dispatch(e, w, p, true);
        if (!had && e->has(HaEntity::F_STATE)) {
          // Wert wie vor dem Schlaf (HA hat ihn retained) → nicht erneut funken; nur wenn der Callback änderte
          uint8_t now[SY_HA_QUIET_CMP];
          capBuf_ = now, capMax_ = sizeof now, capLen_ = 0, capFull_ = false;
          e->states();
          capBuf_ = nullptr;
          if (!capFull_ && capLen_ == rl && !memcmp(now, buf + i, rl)) e->flag(HaEntity::F_STATE, false);
        }
        break;
      }
    i += rl;
  }
  restoring_ = false;
  restored_ = true;
  quiet_ = true;
}

inline bool Ha::message(const char* topic, const char* payload) {
  size_t bl = strlen(base_);
  if (!strncmp(topic, prefix_, strlen(prefix_)) && !strcmp(topic + strlen(prefix_), "/status")) {
    if (!strcmp(payload, "online") && up_) allPending();  // HA neu gestartet → alles neu melden
    return true;
  }
  if (legacy_ && legacyMsg(topic, payload)) return true;
  if (strncmp(topic, base_, bl) || topic[bl] != '/') return false;
  const char* k = topic + bl + 1;
  const char* s = strchr(k, '/');
  if (!s || (s[1] != 'c' && s[1] != 's') || s[2] != '/') return true;
  bool restore = s[1] == 's';
  if (restore && !restoring_) return true;  // eigene Zustände (Echo) ignorieren
  size_t kl = (size_t)(s - k);
  for (HaEntity* e = haFirst(); e; e = e->next_)
    if (strlen(e->key_) == kl && !strncmp(e->key_, k, kl)) {
      if (restore && (!strcmp(s + 3, "attr") || !strcmp(s + 3, "avail"))) break;
      if (!restore && sleep_ && retainCmd_ && e->retainsCommand()) {
        // retained Befehl (Baustein sleep): „letzte Änderung gewinnt“, danach Topic löschen
        if (!*payload) break;  // eigenes Löschen (Echo) bzw. nichts gespeichert
        if (cmdApply(m_->lastRetained(), e->has(HaEntity::F_LOCAL))) dispatch(e, s + 3, payload, false);
        m_->publish(topic, "", true);
        break;
      }
      if (restore && legacy_ && *payload) legacyPut(e, s + 3, 2, "");  // neues Topic gewinnt gegen alten Wert
      dispatch(e, s + 3, payload, restore);
      break;
    }
  return true;
}

inline void Ha::loop() {
  core1::freeOldTexts();  // von loop1 getauschte Text-Puffer: hier liest loop keinen mehr
  if (!up_ || !m_ || !m_->connected()) return;
  if (syncWait_ && (int32_t)(millis() - syncUntil_) >= 0) synced();  // Marke kam nicht: wie bisher nach 2,5 s
  if (restoring_ && !syncWait_ && (int32_t)(millis() - restoreUntil_) >= 0) endRestore();
  // loop1 hat Werte gesetzt (F_STATE …): noch einmal alle durchgehen. Ein Merker, der während des
  // Durchgangs neu kommt, bleibt stehen und löst den nächsten Durchgang aus.
  if (!cursor_ && core1::takeDeferred()) cursor_ = haFirst();
  uint32_t t0 = millis();
  if (lead_ && !leadStep()) return;
  // Schrittweise: höchstens ~15 ms pro Durchlauf, damit loop() des Anwenders flüssig bleibt
  while (cursor_ && millis() - t0 < 15) {
    HaEntity* e = cursor_;
    if (e->has(HaEntity::F_CFG)) {
      if (!publishConfig(e)) return;
      e->flag(HaEntity::F_CFG, false);
    }
    if (restoring_) {  // Zustände erst nach dem Wiederherstellen
      cursor_ = e->next_;
      continue;
    }
    if (e->has(HaEntity::F_STATE)) {
      e->flag(HaEntity::F_STATE, false);
      e->lastPub_ = millis();
      e->states();
    }
    e->sendAttrAvail();
    cursor_ = e->next_;
  }
  if (cursor_ || restoring_) return;
  if (haFirst() != entsHead_) {
    // 0.23: nach dem Verbinden neu angelegte Entitäten (Konstruktor hängt vorne an): Discovery
    // nachholen und die Liste neu senden – sonst hielte die App sie für verwaist
    for (HaEntity* e = haFirst(); e && e != entsHead_; e = e->next_) {
      e->flag(HaEntity::F_CFG, !cfgSkipped_);
      e->flag(HaEntity::F_STATE, e->hasState());
    }
    entsHead_ = haFirst();
    if (!cfgSkipped_) entsSent_ = false;
    cursor_ = haFirst();
    return;
  }
  if (!entsSent_ && configsSent()) entsSent_ = publishEnts();
  // Erzwungenes Senden (setForceInterval), auch ohne Änderung
  uint32_t now = millis();
  for (HaEntity* e = haFirst(); e; e = e->next_)
    if (e->force_ && e->has(HaEntity::F_HASVAL) && now - e->lastPub_ >= e->force_ * 1000UL) {
      e->lastPub_ = now;
      e->states();
    } else {
      e->sendHeld(now);  // A33: zurückgehaltener Wert nach der Mindestzeit
    }
}

inline bool Ha::flushHeld() {
  if (!ready()) return false;
  bool any = false;
  for (HaEntity* e = haFirst(); e; e = e->next_) any = e->sendHeld(0) || any;
  return any;
}

}  // namespace sy
