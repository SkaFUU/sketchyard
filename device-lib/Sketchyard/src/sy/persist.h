// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// Baustein persist: Variablen, die Neustart, Stromausfall und OTA-Update überleben.
//
//   SyPersist<uint32_t> betriebsMin{"betrieb_min", 0};   // (auch: Persist<uint32_t>)
//   SyPersist<float> sollwert{"sollwert", 21.5f};
//   SyPersist<String> name{"name", "Pumpe"};
//   struct Cfg { int16_t a; bool b; };  SyPersist<Cfg> cfg{"cfg", {5, true}, 2};  // 2 = Version
//
// - Wert wird beim Start gelesen (node.begin(), spätestens beim ersten Zugriff).
// - Geändert? Gesichert wird gebündelt: höchstens einmal je Intervall (Standard SY_PERSIST_S = 60 s,
//   je Variable setInterval(s)), außerdem vor jedem geplanten Neustart, Safe-Mode-Befehl und OTA-Update.
//   Ändert sich nichts, wird nie geschrieben (Flash schonen). Bei Stromausfall/Absturz fehlt höchstens
//   die Änderung seit der letzten Sicherung.
// - Datensatz mit Typkennung, Version, Länge und CRC-32: passt etwas nicht (anderer Typ, neue Version,
//   kaputt), gilt der Startwert (from() == Reset) – nie ein halber oder falscher Wert. Typkennung: Zahlen,
//   bool, Gleitkomma nach Art + Größe; Strukturen/enum/Felder nach Typname + Größe (umbenannt → Startwert).
//   Geänderte Felder bei gleichem Strukturnamen erkennt nur die Version (ver erhöhen).
// - Speicher: ESP32 NVS (Namensraum "sy", Schlüssel p<hash>), ESP8266/RP2040 LittleFS /sy/p<hash>.
//   Ohne Dateisystem (fremde Daten im Bereich) bleibt es beim Startwert – node.begin() warnt im Log.
//   Ab 1.0 ist das Format fest (Golden-Test in persist_test.cpp). Doppelter Schlüssel (gleicher Name
//   oder Hash): die spätere Variable behält den Startwert und wird nie gesichert, node.begin() meldet es.
// Typen: Zahlen, bool, enum, Strukturen ohne Zeiger (bis 512 Byte) und String (bis 512 Zeichen).
// Kern ohne Arduino-Abhängigkeit (Host-Test test/persist_test.cpp), Speicher über pStore().
#include <stddef.h>
#include <stdint.h>
#include <string.h>
#include <type_traits>

#ifndef SY_PERSIST_S
#define SY_PERSIST_S 60
#endif

#if defined(ARDUINO)
#include "keep.h"  // keepFs(): LittleFS nur einhängen/formatieren, wenn verlustfrei
#endif

namespace sy {

static constexpr size_t P_MAX = 512;   // Nutzdaten je Variable
static constexpr uint8_t P_MAGIC = 0xA8;
static constexpr size_t P_HEAD = 12;   // magic, ver, len (2), crc (4), typ (4)

/** Speicher für einen ganzen Datensatz (Kopf + Daten) unter tag. read: Bytes, -1 = nichts da. */
struct PStore {
  int (*read)(uint32_t tag, uint8_t* buf, size_t cap);
  bool (*write)(uint32_t tag, const uint8_t* buf, size_t n);
};

#if defined(ARDUINO) && SY_KEEP
#if defined(ESP32)
inline void pKey(char* b, size_t n, uint32_t tag) { snprintf(b, n, "p%08lx", (unsigned long)tag); }
inline int pRead(uint32_t tag, uint8_t* buf, size_t cap) {
  Preferences p;
  if (!p.begin("sy", true)) return -1;  // Namensraum fehlt noch = nichts gespeichert
  char key[12];
  pKey(key, sizeof(key), tag);
  size_t len = p.isKey(key) ? p.getBytesLength(key) : 0;
  int r = -1;
  if (len) r = len > cap ? 0 : (int)p.getBytes(key, buf, len);
  p.end();
  return r;
}
inline bool pWrite(uint32_t tag, const uint8_t* buf, size_t n) {
  Preferences p;
  if (!p.begin("sy", false)) return false;
  char key[12];
  pKey(key, sizeof(key), tag);
  bool ok = p.putBytes(key, buf, n) == n;
  p.end();
  return ok;
}
#else
inline void pPath(char* b, size_t n, uint32_t tag) { snprintf(b, n, "/sy/p%08lx", (unsigned long)tag); }
inline int pRead(uint32_t tag, uint8_t* buf, size_t cap) {
  if (!keepFs()) return -1;
  char path[20];
  pPath(path, sizeof(path), tag);
  if (!LittleFS.exists(path)) return -1;
  File f = LittleFS.open(path, "r");
  if (!f) return -1;
  size_t len = f.size();
  int r = len > cap ? 0 : (int)f.read(buf, len);
  f.close();
  return r;
}
inline bool pWrite(uint32_t tag, const uint8_t* buf, size_t n) {
  if (!keepFs()) return false;
  if (!LittleFS.exists("/sy")) LittleFS.mkdir("/sy");
  char path[20];
  pPath(path, sizeof(path), tag);
  File f = LittleFS.open(path, "w");  // LittleFS: neuer Inhalt gilt erst nach close() (Stromausfall → alter Stand)
  if (!f) return false;
  bool ok = f.write(buf, n) == n;
  f.close();
  return ok;
}
#endif
inline PStore pDefaultStore() { return {&pRead, &pWrite}; }
#define SY_PERSIST_STORE 1
#else
inline PStore pDefaultStore() { return {nullptr, nullptr}; }
#define SY_PERSIST_STORE 0
#endif

inline PStore& pStore() {
  static PStore s = pDefaultStore();
  return s;
}

/** Anzahl Flash-Schreibvorgänge aller Variablen seit dem Start (Dauertest: Flash-Schonung). */
inline uint32_t& persistWrites() {
  static uint32_t n = 0;
  return n;
}

/** CRC-32 (IEEE 802.3). */
inline uint32_t pCrc(const uint8_t* p, size_t n, uint32_t c = 0xFFFFFFFFu) {
  while (n--) {
    c ^= *p++;
    for (int k = 0; k < 8; k++) c = (c >> 1) ^ (0xEDB88320u & (0u - (c & 1u)));
  }
  return c;
}
inline uint32_t pHashN(const char* s, size_t n, uint32_t h = 2166136261u) {  // FNV-1a
  while (n--) h = (h ^ (uint8_t)*s++) * 16777619u;
  return h;
}
inline uint32_t pHash(const char* s) {
  uint32_t h = pHashN(s, strlen(s));
  return h ? h : 1;
}

/** Typkennung für den Datensatz: Zahlen/bool/Gleitkomma nach Art + Größe (unabhängig vom Compiler),
 *  sonst (Struktur, enum, Feld) nach Typname + Größe aus __PRETTY_FUNCTION__ (alle Kerne: gcc). */
template <class T>
inline uint32_t pTypeId() {
  char k[4] = {'s', (char)(sizeof(T) & 0xFF), (char)((sizeof(T) >> 8) & 0xFF), 0};
  if (std::is_same<T, bool>::value) k[0] = 'b';
  else if (std::is_floating_point<T>::value) k[0] = 'f';
  else if (std::is_integral<T>::value) k[0] = std::is_signed<T>::value ? 'i' : 'u';
  uint32_t h = pHashN(k, 3);
  if (k[0] == 's') {
    // "… pTypeId() [with T = Cfg]" → nur der Typname zählt (Rest der Signatur kann je Compiler abweichen)
    const char* f = __PRETTY_FUNCTION__;
    const char* a = strstr(f, "T = ");
    if (a) {
      a += 4;
      const char* e = strchr(a, ';');
      if (!e) e = f + strlen(f) - 1;  // letztes ']'
      h = pHashN(a, (size_t)(e - a), h);
    }
  }
  return h;
}

/** Gemeinsame Basis: Anmeldung (statische Liste), Laden, gebündeltes Sichern. */
class PItem {
public:
  enum class From : uint8_t { New = 0, Flash = 1, Reset = 2 };  // Reset: Datensatz passt nicht → Startwert

  PItem(const char* key, uint8_t ver) : key_(key), tag_(pHash(key)), ver_(ver), ivMs_(SY_PERSIST_S * 1000UL) {
    next_ = first();
    first() = this;
  }
  /** Lokale Variable (selten): beim Verlassen abmelden – vorher selbst save() aufrufen, wenn nötig. */
  virtual ~PItem() {
    for (PItem** p = &first(); *p; p = &(*p)->next_)
      if (*p == this) {
        *p = next_;
        break;
      }
  }
  PItem(const PItem&) = delete;
  PItem& operator=(const PItem&) = delete;
  static PItem*& first() {
    static PItem* f = nullptr;
    return f;
  }
  PItem* next() const { return next_; }
  const char* key() const { return key_; }
  uint32_t tag() const { return tag_; }
  /** Woher der Wert beim Start kam: New (noch nie gespeichert), Flash, Reset (ungültig → Startwert). */
  From from() {
    begin();
    return from_;
  }
  /** Wie oft diese Variable seit dem Start in den Flash geschrieben wurde. */
  uint32_t writes() const { return writes_; }
  /** Letzte Sicherung fehlgeschlagen (kein Speicher, Wert zu groß)? */
  bool failed() const { return failed_; }
  /** Höchstens alle s Sekunden sichern (Standard SY_PERSIST_S). 0 = bei jeder Änderung (sparsam verwenden!). */
  void setInterval(uint32_t s) { ivMs_ = s * 1000UL; }
  /** Gespeicherten Wert lesen (einmal; node.begin() tut das für alle). */
  void begin() {
    if (loaded_) return;
    loaded_ = true;
    checkDuplicate();
    if (dup_) {
      snapshot();
      lateDuplicate() = key_;
      return;
    }
    load();
  }
  /**
   * Gleicher Schlüssel (Hash) wie eine früher angelegte Variable → diese hier bleibt beim Startwert und
   * schreibt nie (sonst überschreiben sich beide). Liste ist neueste zuerst: next_… = früher angelegt.
   * begin() prüft das selbst – gilt damit auch für Variablen, die erst nach node.begin() entstehen (1.1).
   */
  void checkDuplicate() {
    for (PItem* o = next_; o; o = o->next_)
      if (o->tag_ == tag_) dup_ = true;
  }
  /** Zuletzt gesperrter doppelter Schlüssel, bis node.loop() ihn gemeldet hat (nullptr = keiner). */
  static const char*& lateDuplicate() {
    static const char* k = nullptr;
    return k;
  }
  /** Schlüssel schon von einer früher angelegten Variable belegt (node.begin() meldet FEHLER)? */
  bool duplicate() const { return dup_; }
  /** Einmal je Zyklus: Änderung erkennen, nach dem Intervall sichern. */
  void tick(uint32_t now) {
    begin();
    now_ = now;
    if (!dirty_) {
      if (!changed()) return;
      dirty_ = true;
      since_ = now;
    }
    if (now - since_ >= ivMs_) {
      if (!flush()) since_ = now;  // Fehler: nach einem Intervall wieder versuchen
    }
  }
  /** Sofort sichern, wenn geändert (vor Neustart/OTA; auch für eigenen Code). true = gespeichert/unverändert. */
  bool save() {
    begin();
    return flush();
  }

protected:
  virtual size_t encode(uint8_t* out, size_t cap) const = 0;  // 0 = passt nicht
  virtual bool decode(const uint8_t* in, size_t n) = 0;
  virtual bool changed() const = 0;  // anders als zuletzt gespeichert/geladen?
  virtual void snapshot() = 0;       // aktuellen Wert als „gespeichert“ merken
  virtual uint32_t typeId() const = 0;  // Typkennung im Datensatz (anderer Typ → Startwert)

private:
  const char* key_;
  uint32_t tag_;
  uint8_t ver_;
  uint32_t ivMs_, since_ = 0, now_ = 0, writes_ = 0;
  bool loaded_ = false, dirty_ = false, failed_ = false, dup_ = false;
  From from_ = From::New;
  PItem* next_;

  static uint32_t u32(const uint8_t* b) { return (uint32_t)b[0] | (uint32_t)b[1] << 8 | (uint32_t)b[2] << 16 | (uint32_t)b[3] << 24; }
  static void put32(uint8_t* b, uint32_t v) {
    for (int i = 0; i < 4; i++) b[i] = (uint8_t)(v >> (8 * i));
  }
  static void head(uint8_t* b, uint8_t ver, size_t len, uint32_t type) {
    b[0] = P_MAGIC;
    b[1] = ver;
    b[2] = (uint8_t)len;
    b[3] = (uint8_t)(len >> 8);
    memset(b + 4, 0, 4);
    put32(b + 8, type);
  }
  static uint32_t crcOf(const uint8_t* rec, size_t len) {
    uint8_t h[P_HEAD];
    memcpy(h, rec, P_HEAD);
    memset(h + 4, 0, 4);  // CRC-Feld selbst zählt als 0; Typkennung ist mit drin
    return pCrc(rec + P_HEAD, len, pCrc(h, P_HEAD));
  }
  void load() {
    from_ = From::New;
    uint8_t buf[P_HEAD + P_MAX];
    int n = pStore().read ? pStore().read(tag_, buf, sizeof(buf)) : -1;
    if (n >= 0) {
      size_t len = n >= (int)P_HEAD ? (size_t)(buf[2] | (buf[3] << 8)) : 0;
      bool ok = n >= (int)P_HEAD && buf[0] == P_MAGIC && buf[1] == ver_ && len == (size_t)n - P_HEAD && u32(buf + 4) == crcOf(buf, len) &&
                u32(buf + 8) == typeId();
      from_ = ok && decode(buf + P_HEAD, len) ? From::Flash : From::Reset;
    }
    snapshot();  // Startwert bzw. geladener Wert gilt als gespeichert – geschrieben wird erst bei Änderung
  }
  bool flush() {
    if (!changed()) {
      dirty_ = false;
      return true;
    }
    if (dup_ || !pStore().write) {
      failed_ = true;
      return false;
    }
    uint8_t buf[P_HEAD + P_MAX];
    size_t len = encode(buf + P_HEAD, P_MAX);
    bool ok = false;
    if (len || encodesEmpty()) {  // sonst zu groß → nicht speichern, failed()
      head(buf, ver_, len, typeId());
      put32(buf + 4, crcOf(buf, len));
      ok = pStore().write(tag_, buf, P_HEAD + len);
    }
    failed_ = !ok;
    if (ok) {
      snapshot();
      dirty_ = false;
      writes_++;
      persistWrites()++;
    }
    return ok;
  }

protected:
  /** Darf der Inhalt leer sein (leerer Text)? Sonst heißt encode() == 0 „passt nicht“. */
  virtual bool encodesEmpty() const { return false; }
};

/** Zahlen, bool, enum, Strukturen ohne Zeiger. */
template <class T>
class PVar : public PItem {
  static_assert(std::is_trivially_copyable<T>::value, "SyPersist: numbers, bool, enum, structs without pointers - for text use SyPersist<String>");
  static_assert(sizeof(T) <= P_MAX, "SyPersist: at most 512 bytes per variable");

public:
  /** key: eindeutiger Name (bleibt fest, sonst ist der Wert weg). init: Startwert. ver: bei geänderter
   *  Struktur erhöhen → alter Datensatz gilt nicht mehr, Startwert. */
  explicit PVar(const char* key, const T& init = T(), uint8_t ver = 1) : PItem(key, ver), v_(init) { memcpy(&saved_, &v_, sizeof(T)); }

  const T& get() {
    begin();
    return v_;
  }
  void set(const T& v) {
    begin();
    v_ = v;
  }
  operator T() { return get(); }
  PVar& operator=(const T& v) {
    set(v);
    return *this;
  }
  /** Für Strukturen: Feld direkt ändern (cfg->a = 3) – die Änderung wird beim nächsten Zyklus erkannt. */
  T* operator->() {
    begin();
    return &v_;
  }
  T& edit() {
    begin();
    return v_;
  }

  template <class U = T, class = typename std::enable_if<std::is_arithmetic<U>::value && !std::is_same<U, bool>::value>::type>
  PVar& operator+=(const T& d) {
    begin();
    v_ += d;
    return *this;
  }
  template <class U = T, class = typename std::enable_if<std::is_arithmetic<U>::value && !std::is_same<U, bool>::value>::type>
  PVar& operator-=(const T& d) {
    begin();
    v_ -= d;
    return *this;
  }
  template <class U = T, class = typename std::enable_if<std::is_arithmetic<U>::value && !std::is_same<U, bool>::value>::type>
  PVar& operator++() {
    begin();
    ++v_;
    return *this;
  }
  template <class U = T, class = typename std::enable_if<std::is_arithmetic<U>::value && !std::is_same<U, bool>::value>::type>
  T operator++(int) {
    begin();
    return v_++;
  }
  template <class U = T, class = typename std::enable_if<std::is_arithmetic<U>::value && !std::is_same<U, bool>::value>::type>
  PVar& operator--() {
    begin();
    --v_;
    return *this;
  }
  template <class U = T, class = typename std::enable_if<std::is_arithmetic<U>::value && !std::is_same<U, bool>::value>::type>
  T operator--(int) {
    begin();
    return v_--;
  }

protected:
  size_t encode(uint8_t* out, size_t cap) const override {
    if (sizeof(T) > cap) return 0;
    memcpy(out, &v_, sizeof(T));
    return sizeof(T);
  }
  bool decode(const uint8_t* in, size_t n) override {
    if (n != sizeof(T)) return false;
    memcpy(&v_, in, sizeof(T));
    return true;
  }
  bool changed() const override { return memcmp(&v_, &saved_, sizeof(T)) != 0; }
  void snapshot() override { memcpy(&saved_, &v_, sizeof(T)); }
  uint32_t typeId() const override {
    static const uint32_t id = pTypeId<T>();
    return id;
  }

private:
  T v_;
  T saved_;
};

/** Text (String-Klasse S mit c_str()/length()/operator=(const char*)). */
template <class S>
class PText : public PItem {
public:
  explicit PText(const char* key, const char* init = "", uint8_t ver = 1) : PItem(key, ver), v_(init), saved_(init) {}

  const S& get() {
    begin();
    return v_;
  }
  void set(const S& v) {
    begin();
    v_ = v;
  }
  operator const S&() { return get(); }
  const char* c_str() { return get().c_str(); }
  PText& operator=(const S& v) {
    set(v);
    return *this;
  }
  PText& operator=(const char* v) {
    begin();
    v_ = v;
    return *this;
  }
  PText& operator+=(const char* v) {
    begin();
    v_ += v;
    return *this;
  }
  S& edit() {
    begin();
    return v_;
  }

protected:
  size_t encode(uint8_t* out, size_t cap) const override {
    size_t n = v_.length();
    if (n > cap) return 0;
    memcpy(out, v_.c_str(), n);
    return n;
  }
  bool encodesEmpty() const override { return v_.length() == 0; }
  bool decode(const uint8_t* in, size_t n) override {
    char tmp[P_MAX + 1];
    if (n > P_MAX) return false;
    memcpy(tmp, in, n);
    tmp[n] = 0;
    v_ = tmp;
    return true;
  }
  bool changed() const override { return v_.length() != saved_.length() || strcmp(v_.c_str(), saved_.c_str()) != 0; }
  void snapshot() override { saved_ = v_; }
  uint32_t typeId() const override { return pHash("t:text"); }

private:
  S v_;
  S saved_;
};

/** Alle Variablen lesen (node.begin()/io.begin()). */
inline void persistBeginAll() {
  for (PItem* i = PItem::first(); i; i = i->next()) i->begin();
}
inline void persistLoopAll(uint32_t now) {
  for (PItem* i = PItem::first(); i; i = i->next()) i->tick(now);
}
/** Alles Geänderte sofort sichern (vor Neustart, Safe-Mode-Befehl, OTA-Update). */
inline void persistSaveAll() {
  for (PItem* i = PItem::first(); i; i = i->next()) i->save();
}
/** Zwei Variablen mit demselben Schlüssel (gleicher Hash)? Liefert den Namen der ersten, sonst nullptr. */
inline const char* persistDuplicate() {
  for (PItem* a = PItem::first(); a; a = a->next())
    for (PItem* b = a->next(); b; b = b->next())
      if (a->tag() == b->tag()) return a->key();
  return nullptr;
}

template <class T>
struct PSel {
  using type = PVar<T>;
};
#if defined(ARDUINO)
template <>
struct PSel<String> {
  using type = PText<String>;
};
#endif

}  // namespace sy

/** Dauerhafte Variable: SyPersist<int> zaehler{"zaehler", 0}; – siehe sy/persist.h. */
template <class T>
using SyPersist = typename sy::PSel<T>::type;
#ifndef SY_NO_PERSIST_ALIAS
template <class T>
using Persist = SyPersist<T>;
#endif
