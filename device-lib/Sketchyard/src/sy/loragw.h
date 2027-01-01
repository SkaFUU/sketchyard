// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// LoRa-Gateway ohne Funk und ohne Arduino (Host-Test test/loragw_test.cpp): Uplinks der Funkgeräte prüfen
// (Schlüssel, Epoche, Zähler – Zustand dauerhaft gespeichert), 1:1 an den Broker geben (Topics ausgeschrieben,
// HA-Discovery mit via_device am Gateway), Abos der Geräte am Broker, Befehle als Downlink im Empfangsfenster.
// Diagnose je Funkgerät (RSSI, SNR, Paketverlust, zuletzt gesehen …) als HA-Entitäten am Gerät.
// Protokoll: docs/lora-protocol.md, Rahmen: lorawire.h, Funk und Flash: loragw_radio.h.
// A31 (ab 0.17.0, Host-Test test/loranet_test.cpp): Mit Netzschlüssel (Hauptschlüssel) lernt das Gateway Geräte
// mit abgeleitetem Schlüssel K = HMAC(master, "sy-lora-kdf-v1" ‖ devId) selbst – auf D statisch reservierten
// Plätzen. Ein gelerntes Gerät darf erst an den Broker, wenn es sich per HELLO mit Namen gemeldet hat
// (devId(Name) = devId im Rahmen). Sperrliste (sperren immer, entsperren nur mit Nonce + HMAC des Hauptschlüssels),
// „Gerät vergessen“ (Platz frei, Replay-Wächter bleibt). Steuer-Topics unter sketchyard/<gw>/lora/.
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include "lorawire.h"
#include "sha256.h"

namespace sy {
namespace lora {

/** Eintrag der Geräteliste (vom Server erzeugt): Topic-Name des Geräts (SKETCHYARD_ID), Schlüssel (32 Hex), HA-Kennung,
 *  Gerätename (SKETCHYARD_DEVICE – derselbe Name, den das Funkgerät selbst in HA meldet; leer = Topic-Name). */
struct GwDevice {
  const char* name;
  const char* key;
  const char* haId;
  const char* label = nullptr;
};

/** Broker und Flash des Gateways (Arduino: loragw_radio.h, Host: Test). Alle false = ging nicht. */
class GwIo {
public:
  virtual bool publish(const char* topic, const uint8_t* payload, size_t len, bool retain) = 0;
  virtual bool subscribe(const char* topic) = 0;
  virtual bool saveGuard(uint32_t dev, const UpGuard::State& s) = 0;
  /** Letzter angenommener Zähler (epoch, ctr) und die Downlink-Epoche des Gateways für dieses Gerät. */
  virtual bool saveCounter(uint32_t dev, uint32_t epoch, uint32_t ctr, uint32_t downEpoch) = 0;
  /** Zufallszahl aus dem Hardware-Zufallsgenerator (Downlink-Epoche). */
  virtual uint32_t random32() = 0;
  virtual bool saveSubs(uint32_t dev, const char* buf, size_t len) = 0;
  // A31 (nur mit Netzschlüssel). Geschrieben wird nur beim Lernen (Namen melden), Sperren, Entsperren, Vergessen.
  /** Gespeicherten Replay-Wächter / letzten Zähler eines Geräts laden (gelerntes Gerät). false = keiner. */
  virtual bool loadGuard(uint32_t, UpGuard::State&) { return false; }
  virtual bool loadCounter(uint32_t, uint32_t&, uint32_t&, uint32_t&) { return false; }
  /** Gelerntes Gerät: "name\0label\0haId" speichern (len 0 = löschen) und die Liste der gelernten devIds. */
  virtual bool saveDyn(uint32_t, const char*, size_t) { return false; }
  virtual bool saveDynList(const uint32_t*, size_t) { return false; }
  /** Sperrliste (devIds). */
  virtual bool saveBlocks(const uint32_t*, size_t) { return false; }
  /** A33: Platz der Geräteliste auf Version 2 festgelegt (dev = devId v1 des Platzes; nur beim Wechsel). */
  virtual bool saveVer(uint32_t, uint8_t) { return false; }
  /** 1.1.1: HA-Discovery dieses Geräts fehlt am Broker (nur beim Wechsel geschrieben, überlebt einen Neustart).
   *  0 = nein, 1 = fehlt, 2 = fehlt und wurde schon angefordert (1.1.2: der Mindestabstand gilt nach dem Neustart). */
  virtual bool saveMiss(uint32_t, uint8_t) { return false; }
};

/** MQTT-Filter (+, #) passt auf Topic. */
inline bool topicMatch(const char* f, const char* t) {
  if (*t == '$' && (*f == '+' || *f == '#')) return false;
  while (*f) {
    if (f[0] == '#') return true;
    if (f[0] == '/' && f[1] == '#' && !f[2] && !*t) return true;  // "a/#" passt auch auf "a"
    if (*f == '+') {
      while (*t && *t != '/') t++;
      f++;
      continue;
    }
    if (*f != *t) return false;
    f++, t++;
  }
  return !*t;
}

inline bool hexKey(const char* s, uint8_t k[16]) {
  if (!s || strlen(s) != 32) return false;
  for (int i = 0; i < 32; i++) {
    char c = s[i];
    int v = c >= '0' && c <= '9' ? c - '0' : c >= 'a' && c <= 'f' ? c - 'a' + 10 : c >= 'A' && c <= 'F' ? c - 'A' + 10 : -1;
    if (v < 0) return false;
    if (i & 1)
      k[i / 2] |= (uint8_t)v;
    else
      k[i / 2] = (uint8_t)(v << 4);
  }
  return true;
}

/**
 * N = Anzahl Funkgeräte, RCAP = größte zusammengesetzte Nachricht (Fragmente, z. B. HA-Discovery).
 * Ablauf je Uplink: receive() → (Weiterleiten am Broker) → stageReply() → Sendezeit prüfen → sealReply().
 * Downlink-Nonce = Gerät ‖ Downlink-Epoche des Gateways ‖ Zähler des beantworteten Uplinks. Die Downlink-
 * Epoche ist eine Zufallszahl je Gerät, neu bei jeder neuen Geräte-Epoche und wenn keine gespeichert ist
 * (Gateway gelöscht/getauscht) – so wiederholt sich keine Nonce, auch nicht nach dem Löschen des Gateways.
 * Uplink-Zähler und Downlink-Epoche sind gespeichert, bevor geantwortet wird. Trotzdem nur EIN Gateway je
 * Schlüssel (zwei würden dieselben Uplinks annehmen).
 */
template <size_t N, size_t RCAP = 4096, size_t D = 0>
class Gateway {
public:
  static constexpr size_t SUBS = 384, PEND = 6, PT = 96, PP = 128, HAID = 64;
  /** Plätze: N aus der Geräteliste, dahinter D für gelernte Geräte (A31). NAME/LABEL = Puffer gelernter Geräte. */
  static constexpr size_t SLOTS = N + D > 0 ? N + D : 1, NAME = 48, LABEL = 33;
  /** Höchstens so viele gesperrte Geräte (wie LORA_BLOCK_MAX der App); Entsperr-Versuche höchstens alle 60 s. */
  static constexpr size_t BLOCKS = 32;
  static constexpr uint32_t UNBLOCK_MS = 60000;
  /** Antworten je Uplink-Zähler (Original + Wiederholungen des Geräts; mehr = Mitschnitt) / Sendungen je Befehl. */
  static constexpr uint8_t REPLIES = 3, SENDS = 5;
  /** 1.3: Nach SENDS Sendungen ohne Bestätigung geht ein Befehl noch alle RESEND_MS hinaus, bis er bestätigt ist
   *  oder seine Zeit (setCommandTtl) um ist. Diagnose bei Abfragen höchstens alle STATS_MS. */
  static constexpr uint32_t RESEND_MS = 30000, STATS_MS = 30000;
  /** Gelernter Platz ohne gültiges HELLO: frei nach HELLO_BAD abgelehnten HELLOs oder BIND_MS ohne Bindung;
   *  HELLO_REQ an ihn höchstens alle HELLO_REQ_MS. */
  static constexpr uint8_t HELLO_BAD = 3;
  static constexpr uint32_t BIND_MS = 600000, HELLO_REQ_MS = 120000;
  /** 1.1.1 Discovery nachholen: So lange vor dem bemerkten Abbruch gilt Gesendetes als verloren (tote Verbindung
   *  fällt erst nach 45 s auf) / Mindestabstand je Gerät / Ruhe, bis das nächste Gerät dran ist / höchstens so
   *  lange wartet das nächste. */
  static constexpr uint32_t GAP_MS = 60000, ASK_MIN_MS = 1800000, ASK_QUIET_MS = 60000, ASK_MAX_MS = 600000;
  /** RX_REPEAT = Wiederholung des letzten Uplinks (Antwort ging verloren): nichts an den Broker, neu antworten.
   *  RX_FULL = gültiges neues Gerät, aber kein Platz frei; RX_BLOCKED = Gerät steht auf der Sperrliste. */
  enum Rx : int8_t { RX_OK = 0, RX_NEW_EPOCH = 1, RX_REPEAT = 2, RX_FOREIGN = -1, RX_UNKNOWN = -2, RX_BAD = -3, RX_REPLAY = -4, RX_OLD_EPOCH = -5, RX_FULL = -6, RX_BLOCKED = -7 };
  /** Ereignisse fürs Log (takeEvent): nie mit Schlüssel, Nonce oder MAC, nur devId. */
  enum Ev : uint8_t {
    EV_NONE,
    EV_LEARNED,        // gelerntes Gerät hat sich mit Namen gemeldet (gespeichert)
    EV_RENAMED,        // Anzeigename/HA-Kennung eines gelernten Geräts geändert (gespeichert)
    EV_HELLO_BAD,      // HELLO eines gelernten Geräts abgelehnt (Name passt nicht zur devId, ungültig, HA-Kennung fremd/belegt)
    EV_UNBOUND_FREED,  // gelernter Platz ohne gültiges HELLO wieder frei (3 Ablehnungen oder 10 min)
    EV_FULL,           // neues Gerät mit gültigem Schlüssel, aber alle D Plätze belegt
    EV_BLOCKED,        // gesperrt
    EV_BLOCK_KNOWN,    // war schon gesperrt
    EV_BLOCK_FULL,     // Sperrliste voll
    EV_UNBLOCKED,      // entsperrt (gültiger HMAC)
    EV_NOT_BLOCKED,    // gültiger HMAC, Gerät war nicht gesperrt
    EV_UNBLOCK_FAIL,   // HMAC oder Nonce falsch
    EV_UNBLOCK_EARLY,  // Versuch vor Ablauf von 60 s – ignoriert, Nonce bleibt
    EV_UNBLOCK_NOKEY,  // Gateway ohne Netzschlüssel: Entsperren nicht möglich
    EV_FORGOTTEN,      // gelerntes Gerät vergessen
    EV_FORGET_LIST,    // Gerät aus der Geräteliste – lässt sich nicht vergessen
    EV_FORGET_UNKNOWN, // Gerät hat keinen Platz
    EV_BAD_PAYLOAD,    // Steuer-Nachricht ungültig (Format)
    EV_SAVE_ERR,       // Speichern im Flash ging nicht (gilt bis zum Neustart trotzdem)
    EV_UPGRADED        // A33: gelerntes Gerät auf Version 2 umgestiegen, alter v1-Platz frei (devId = neuer Platz)
  };

  /** gw = Topic-Name des Gateways, gwHaId = seine HA-Kennung (via_device), prefix = Discovery-Präfix,
   *  netKey = Hauptschlüssel des LoRa-Netzes (32 Hex) oder nullptr/leer (kein Lernen, kein Entsperren).
   *  net = Netz-ID (A33) für ein Gateway ohne Hauptschlüssel (von der App); mit Hauptschlüssel gilt netId(master). */
  void begin(const GwDevice* devs, size_t n, const char* gw, const char* gwHaId, const char* prefix, GwIo* io, bool de = false, const char* netKey = nullptr,
             uint16_t net = 0) {
    io_ = io, gw_ = gw, gwHa_ = gwHaId, prefix_ = prefix, de_ = de;
    netOk_ = D > 0 && netKey && *netKey && hexKey(netKey, master_);
    netBad_ = netKey && *netKey && !netOk_;
    net_ = netOk_ ? ::sy::lora::netId(master_) : net;
    gwId_ = devId(gw), gwId2_ = devId2(net_, gw);
    n_ = n < N ? n : N;
    for (size_t i = 0; i < n_; i++) {
      Dev& d = d_[i];  // nur einmal nach dem Start (kein großes Temporärobjekt auf dem Stack)
      d.used = true, d.dyn = false, d.bound = true;
      d.name = devs[i].name;
      d.label = devs[i].label && *devs[i].label ? devs[i].label : devs[i].name;
      d.id = devId(devs[i].name);
      d.id2 = devId2(net_, devs[i].name), d.id0 = devId2(0, devs[i].name);
      d.ver = 0;
      d.keyOk = hexKey(devs[i].key, d.key);
      if (devs[i].haId && *devs[i].haId)
        snprintf(d.haId, sizeof d.haId, "%s", devs[i].haId);
      else
        snprintf(d.haId, sizeof d.haId, "sketchyard_%s", devs[i].name);
      snprintf(d.avail, sizeof d.avail, "sketchyard/%s/dev/avail", d.name);
      d.cmdNum = (uint16_t)io->random32();  // nach einem Neustart des Gateways nicht wieder bei denselben Nummern
    }
    for (size_t i = N; i < SLOTS; i++) d_[i].dyn = true;
    reply_ = -1;
  }
  /** 1.3: So lange wird ein Befehl wiederholt (ms, 0 = bis er bestätigt ist). Danach geht er nie mehr hinaus. */
  void setCommandTtl(uint32_t ms) { ttl_ = ms; }
  /** 1.3: kürzester Abstand der Abfragen je Gerät (s, 0 = keine), steht in jeder Bestätigung. */
  void setPollS(uint8_t s) { pollS_ = s; }
  uint8_t pollS() const { return pollS_; }
  /** Geräte, die gerade online sind. */
  size_t active() const {
    size_t c = 0;
    for (const Dev& d : d_) c += d.used && d.online;
    return c;
  }
  /** Geräte aus der Liste (Plätze 0..count()-1). */
  size_t count() const { return n_; }
  /** Alle Plätze (Liste + gelernt); used(i) = belegt. */
  size_t slots() const { return SLOTS; }
  bool used(size_t i) const { return d_[i].used; }
  bool learned(size_t i) const { return d_[i].used && d_[i].dyn; }
  /** Gelerntes Gerät hat sich mit Namen gemeldet (erst dann geht etwas an den Broker). */
  bool bound(size_t i) const { return d_[i].bound; }
  const char* name(size_t i) const { return d_[i].name; }
  const char* label(size_t i) const { return d_[i].label; }
  /** 1.2: Platz des zuletzt gehörten Geräts (nur mit Namen gemeldete), -1 = seit dem Start keines. */
  int lastDevice() const { return last_; }
  /** Seit dem Start gehört / Empfang des letzten Pakets / Sekunden seither (0xFFFFFFFF = noch nie gehört). */
  bool heard(size_t i) const { return i < SLOTS && d_[i].used && d_[i].bound && (d_[i].rx || d_[i].repeated); }
  int16_t rssi(size_t i) const { return heard(i) ? d_[i].rssi : 0; }
  float snr(size_t i) const { return heard(i) ? d_[i].snr : 0; }
  uint32_t ageS(size_t i, uint32_t now) const { return heard(i) ? (now - d_[i].seenMs) / 1000 : 0xFFFFFFFFu; }
  uint32_t id(size_t i) const { return d_[i].id; }
  /** A33: devId v2 eines Listenplatzes (eigene Netz-ID) / Version des Platzes (0 = Liste, noch v1 und v2;
   *  1/2 = festgelegt) / Schlüssel im Flash (Wächter, Zähler, Abos: nach dem Wechsel auf v2 die devId v2). */
  uint32_t id2(size_t i) const { return d_[i].dyn ? d_[i].id : d_[i].id2; }
  uint8_t version(size_t i) const { return d_[i].ver; }
  uint32_t storeId(size_t i) const { return sid(d_[i]); }
  /** Gespeicherte Version eines Listenplatzes laden – vor restore() (das dann den Stand unter storeId lädt). */
  void restoreVer(size_t i, uint8_t v) {
    if (i < n_ && v == VERSION2) d_[i].ver = VERSION2;
  }
  /** 1.1.1: gespeicherten Merker „Discovery fehlt am Broker“ laden (steht unter storeId). Schon angefordert (2):
   *  Wie lange das her ist, weiß nach dem Neustart niemand – der Mindestabstand läuft ab jetzt. */
  void restoreMiss(size_t i, uint8_t state) {
    d_[i].miss = state, d_[i].missKept = state;
    if (state == 2) d_[i].asked = true, d_[i].askMs = now_;
  }
  bool discoveryMissing(size_t i) const { return d_[i].miss; }
  uint16_t netId() const { return net_; }
  bool keyOk(size_t i) const { return d_[i].keyOk; }
  /** Netzschlüssel gültig (Lernen + Entsperren an) / angegeben, aber kein 32-Hex-Wert. */
  bool netKeyOk() const { return netOk_; }
  bool netKeyBad() const { return netBad_; }

  /** Gespeicherte Sperrliste laden (vor dem ersten receive). */
  void restoreBlocks(const uint32_t* ids, size_t n) {
    nBlk_ = 0;
    for (size_t i = 0; i < n && nBlk_ < BLOCKS; i++)
      if (!isBlocked(ids[i])) blk_[nBlk_++] = ids[i];
  }
  /** Gespeichertes gelerntes Gerät ("name\0label\0haId", A33 v2: "…\0" "2") auf einen freien Platz laden. Platz
   *  oder -1 (kein Netzschlüssel, kein Platz, Eintrag passt nicht zur devId). Danach restore() für Wächter, Zähler, Abos. */
  int restoreDyn(uint32_t dev, const char* rec, size_t len) {
    if (!netOk_ || isGw(dev) || isBlocked(dev)) return -1;
    const char* f[4];
    size_t fl[4];
    size_t nf = split(rec, len, 0, f, fl, 4);
    if (nf < 3) return -1;
    uint8_t v = nf == 4 && fl[3] == 1 && f[3][0] == '2' ? VERSION2 : VERSION;
    if (v == VERSION2 && netOf(dev) != net_) return -1;  // anderes Netz (Hauptschlüssel gewechselt)
    bool stale;
    if (findRx(dev, v, stale) >= 0) return -1;
    int s = freeSlot();
    if (s < 0) return -1;
    Dev& d = d_[s];
    if (!nameOk(f[0], fl[0], dev, v) || !labelOk(f[1], fl[1]) || !haIdOk(f[2], fl[2], f[0], fl[0], &d)) return -1;
    d.used = true, d.id = dev, d.ver = v;
    if (v == VERSION2)
      kdf2(master_, dev, d.key);
    else
      kdf(master_, dev, d.key);
    d.keyOk = true;
    d.cmdNum = (uint16_t)io_->random32();
    setIdentity(d, f[0], fl[0], f[1], fl[1]);
    return s;
  }
  /** Sperrliste. */
  size_t blockCount() const { return nBlk_; }
  uint32_t blockedId(size_t i) const { return blk_[i]; }
  bool isBlocked(uint32_t dev) const {
    for (size_t i = 0; i < nBlk_; i++)
      if (blk_[i] == dev) return true;
    return false;
  }
  /** Nächstes Ereignis fürs Log (false = keins). dev = betroffene devId (0 = keine). */
  bool takeEvent(Ev& ev, uint32_t& dev) {
    if (evN_ == 0) return false;
    ev = evs_[evR_].ev, dev = evs_[evR_].dev;
    evR_ = (uint8_t)((evR_ + 1) % EVQ), evN_--;
    return true;
  }

  /** Gespeicherten Zustand laden (vor dem ersten receive): Epochen-Wächter, letzter Zähler, Abos. */
  void restore(size_t i, const UpGuard::State* g, uint32_t epoch, uint32_t ctr, uint32_t downEpoch, const char* subs, size_t subsLen) {
    Dev& d = d_[i];
    if (g) d.guard.restore(*g);
    if (g && epoch == d.guard.epoch()) {  // Zähler und Downlink-Epoche gehören nur zur selben Geräte-Epoche
      d.guard.raise(ctr);
      d.downEpoch = downEpoch;
    }
    d.subsLen = 0;
    if (subs && subsLen <= SUBS)  // nur erlaubte Abos (gespeichert von älteren Versionen ohne Prüfung)
      for (size_t o = 0; o < subsLen;) {
        size_t l = strnlen(subs + o, subsLen - o);
        if (o + l >= subsLen) break;
        if (subOk(d, subs + o)) {
          memcpy(d.subs + d.subsLen, subs + o, l + 1);
          d.subsLen += l + 1;
        }
        o += l + 1;
      }
  }

  // ---------- Uplink ----------

  /** Rahmen vom Funk. rssi/snr des Empfangs, now = ms. Weiterleiten am Broker passiert hier. */
  Rx receive(const uint8_t* frame, size_t len, int16_t rssi, float snr, uint32_t now) {
    reply_ = -1;
    now_ = now;
    uint32_t dev, epoch, ctr;
    uint8_t dir, ver;
    if (!peek(frame, len, dev, epoch, ctr, dir, ver) || dir != Up) {
      foreign_++;
      return RX_FOREIGN;
    }
    if (isBlocked(dev)) {  // vor jeder Krypto: gesperrte Geräte kosten nur diesen Vergleich
      blockedRx_++;
      return RX_BLOCKED;
    }
    if (ver == VERSION2 && netOf(dev) != net_ && netOf(dev) != 0) {  // A33: fremdes Netz, vor jeder Krypto
      foreign_++, foreignNet_++;
      return RX_FOREIGN;
    }
    replyDev_ = dev, replyVer_ = ver;  // Antwort mit derselben devId und Version
    bool stale = false;
    int i = findRx(dev, ver, stale), pl;
    if (stale) {  // Listenplatz ist auf v2 festgelegt: kein Herabstufen, keine alten v1-Mitschnitte
      d_[i].rejected++;
      return RX_REPLAY;
    }
    if (i >= 0 && !d_[i].dyn && (isBlocked(d_[i].id) || isBlocked(d_[i].id2) || isBlocked(d_[i].id0))) {  // Listengerät unter der anderen devId gesperrt
      blockedRx_++;
      return RX_BLOCKED;
    }
    bool learnt = false;
    if (i < 0) {
      Rx lr = learn(dev, ver, frame, len, i, pl);
      if (lr != RX_OK) return lr;
      learnt = true;
      d_[i].learnMs = now;
    } else {
      Dev& k = d_[i];
      pl = k.keyOk ? open(k.key, frame, len, plain_) : -1;
      if (pl < 0) {
        k.rejected++;
        return RX_BAD;
      }
      if (ver == VERSION2 && !k.dyn && k.ver != VERSION2) pinV2(k);
    }
    Dev& d = d_[i];
    uint32_t prevEpoch = d.guard.epoch(), prevLast = d.guard.last();
    bool prevSeen = d.guard.seen();
    uint32_t ackVal = 0;
    bool ack = findAck(plain_, (size_t)pl, ackVal);
    // 1.3: reine Abfrage. Trägt sie eine Downlink-Epoche von nach unserem Start, hat das Gerät seither eine Antwort
    // gehört: sie ist frisch. heard = zuletzt gehörte (Wiederholungen ohne angekommene Antwort wechseln die Epoche)
    bool poll = pl == (int)ACK_POLL && plain_[0] == ACK && plain_[1] == ACK_POLL - 2;
    uint16_t echo = poll ? (uint16_t)(plain_[6] | (plain_[7] << 8)) : 0;
    bool live = !poll || (d.epochOk && (echo == (uint16_t)d.downEpoch || (d.heardOk && echo == d.heard)));
    UpGuard::Result g = d.guard.check(epoch, ctr);
    if (g == UpGuard::REPLAY && learnt) {  // auch die „Wiederholung“ des letzten Rahmens: belegt keinen Platz
      d.rejected++;
      release(i, false);
      return RX_REPLAY;
    }
    if (g == UpGuard::REPLAY && ack && ctr == prevLast) return repeat(i, d, epoch, ctr, ackVal, rssi, snr, now);
    g = d.guard.accept(epoch, ctr);
    if (g == UpGuard::REPLAY || g == UpGuard::OLD_EPOCH) {
      d.rejected++;
      if (learnt) release(i, false);  // Mitschnitt eines bekannten Geräts: belegt keinen Platz
      return g == UpGuard::REPLAY ? RX_REPLAY : RX_OLD_EPOCH;
    }
    d.replies = 0, d.liveUp = live;  // neuer Zähler
    // Zustand sichern, bevor etwas gesendet wird: nach einem Neustart des Gateways darf derselbe Zähler
    // nie wieder angenommen werden (sonst zweiter Downlink mit derselben Nonce). Neue Geräte-Epoche oder
    // keine gespeicherte Downlink-Epoche (Gateway gelöscht/getauscht) → neue Downlink-Epoche.
    // 1.3: Der Zähler einer reinen Abfrage wird nicht gesichert (Flash: sonst alle paar Sekunden ein Schreiben je
    // Gerät). Nach einem Neustart könnte sie also noch einmal angenommen werden – deshalb beginnt jedes Gerät nach
    // dem Start mit einer neuen Downlink-Epoche (gesichert, keine Nonce doppelt), und eine Abfrage ohne diese
    // Epoche bekommt keine Befehle und bestätigt keine.
    bool first = !d.epochOk;
    if (first || g == UpGuard::NEW_EPOCH)
      d.heardOk = false;
    else if (poll && live)
      d.heard = echo, d.heardOk = true;
    if (g == UpGuard::NEW_EPOCH || !d.downEpoch || first) {
      uint32_t e;
      do e = io_->random32();
      while (!e || e == d.downEpoch);
      d.downEpoch = e;
    }
    bool saved = (poll && g == UpGuard::OK && !first) ||
                 ((g != UpGuard::NEW_EPOCH || io_->saveGuard(sid(d), d.guard.state())) && io_->saveCounter(sid(d), epoch, ctr, d.downEpoch));
    if (!saved) saveErr_++;
    d.epochOk = saved;
    if (g == UpGuard::NEW_EPOCH && prevSeen) d.restarts++;
    d.rx++;
    d.rssi = rssi, d.snr = snr, d.seenMs = now;
    // Lücke im Zähler = verlorene Pakete (nicht nach HELLO: Neustart springt bis zu 64 weiter;
    // nicht beim ersten Paket nach unserem Start: Abfragen davor sind nicht gesichert)
    uint32_t gap = g == UpGuard::OK && !first && prevSeen && epoch == prevEpoch && ctr > prevLast + 1 ? ctr - prevLast - 1 : 0;
    bool hello = false, subsChanged = false;
    Reader r(plain_, (size_t)pl);
    uint8_t t, l;
    const uint8_t* p;
    while (r.next(t, p, l)) {
      if (t == HELLO && d.dyn && !bind(d, p, l)) continue;  // gelerntes Gerät: erst mit passendem Namen
      if (!d.bound) continue;  // vorher geht nichts an den Broker (keine Abos, keine Diagnose)
      if (t == PUB) {
        deliver(d, p, l);
      } else if (t == FRAG) {
        if (d.frags.add(p, l)) deliver(d, d.frags.data(), d.frags.len());
      } else if (t == SUB) {
        subsChanged |= addSub(d, p, l);
      } else if (t == HELLO) {
        hello = true;
        d.hellos++;
        if (d.subsLen) subsChanged = true;
        d.subsLen = 0;  // Gerät meldet seine Abos gleich neu
        // Gesendetes hat das Gerät vielleicht schon ausgeführt (z. B. „Neustart“): nicht noch einmal. Was noch nie
        // hinausging, bleibt, solange seine Zeit nicht um ist (1.3)
        for (auto& e : d.pend)
          if (e.tries || e.req) {
            if (e.used && !e.req && !(ack && e.carried && ackVal >= e.carried)) d.cmdLost++;  // nicht bestätigt
            e.used = e.sent = false;
          }
        // lib ‖ 0 ‖ fw [‖ 0 ‖ Name ‖ 0 ‖ Anzeigename ‖ 0 ‖ HA-Kennung] – %.*s endet an der nächsten 0
        size_t a = strnlen((const char*)p, l);
        snprintf(d.lib, sizeof d.lib, "%.*s", (int)a, (const char*)p);
        snprintf(d.fw, sizeof d.fw, "%.*s", a < l ? (int)(l - a - 1) : 0, a < l ? (const char*)p + a + 1 : "");
      } else if (t == DIAG && l >= 4) {
        d.devRssi = (int8_t)p[0], d.devSnr4 = (int8_t)p[1], d.devAir = (uint16_t)(p[2] | (p[3] << 8)), d.diag = true;
      }
    }
    if (!hello) d.lost += gap;
    if (d.dyn && !d.bound && d.helloBad >= HELLO_BAD) {  // Platz nicht länger blockieren (Zähler ist gespeichert)
      release(i, false);
      event(EV_UNBOUND_FREED, dev);
      return g == UpGuard::NEW_EPOCH ? RX_NEW_EPOCH : RX_OK;
    }
    if (subsChanged && !io_->saveSubs(sid(d), d.subs, d.subsLen)) saveErr_++;
    bool changed = acked(d, ack, live ? ackVal : 0);
    changed |= expire(d);
    if (d.bound) {
      last_ = i;
      if (!d.online) {
        d.online = true;
        io_->publish(d.avail, (const uint8_t*)"online", 6, true);  // ohne Broker: connected() holt es nach
      }
      ask(i, d);
      if (!poll || changed || now - d.statMs >= STATS_MS) publishStats(d);
    }
    if (saved) reply_ = i, replyCtr_ = ctr, replyAck_ = ack, replyAll_ = live, replyAgain_ = 0, replyHello_ = helloDue(d, now);
    return g == UpGuard::NEW_EPOCH ? RX_NEW_EPOCH : RX_OK;
  }

  // ---------- Downlink ----------

  /** Antwort für das Gerät des letzten Uplinks: Rahmenlänge oder 0 (nichts / nicht erlaubt). Neue Geräte
   *  (Uplink mit ACK) bekommen immer eine Antwort (Bestätigung, dazu wartende Befehle), ältere nur Befehle. */
  size_t stageReply() {
    staged_ = 0;
    if (reply_ < 0) return 0;
    Dev& d = d_[reply_];
    Writer w(out_, MAX_PLAIN);
    if (replyAck_) w.rec(ACK, &pollS_, 1);
    for (auto& e : d.pend) e.in = false;
    if (replyHello_) w.rec(HELLO_REQ, out_, 0);  // gelerntes Gerät ohne Namen: HELLO + Abos bitte neu
    for (int own = 0; own < 2; own++)  // zuerst Befehle aus HA, dann die eigene Anforderung
      for (size_t k = 0; k < PEND; k++) {
        Pend& e = d.pend[k];
        // tries: ein inzwischen ersetzter Befehl ist neu, er war nicht in der ersten Antwort
        bool may = replyAll_ || (e.tries && (replyAgain_ >> k & 1));
        if (may && e.used && e.req == (own == 1) && (e.tries < SENDS || now_ - e.sentMs >= RESEND_MS))
          e.in = w.pub(e.t, e.p, e.retain, e.num);  // passt einer nicht mehr, bleibt er für den nächsten Uplink
      }
    staged_ = w.len();
    if (!staged_) reply_ = -1;  // nur direkt nach dem Uplink
    return staged_ ? HDR + staged_ + TAG : 0;
  }
  /** Versiegeln (Zähler = beantworteter Uplink), die Befehle im Rahmen als „unterwegs“ merken. Länge oder 0.
   *  Danach immer replyDone(): erst ein gesendeter Rahmen trägt die Befehle aus. */
  size_t sealReply(uint8_t* frame) {
    if (reply_ < 0 || !staged_) return 0;
    if (sentDev_ >= 0) replyDone(false);
    sentReq_ = false;
    Dev& d = d_[reply_];
    for (auto& e : d.pend)
      if (e.in) {
        e.in = false, e.sent = true;
        if (e.req) sentReq_ = true;
      }
    size_t n = sealDown(d.key, replyDev_, d.downEpoch, d.guard.epoch(), replyCtr_, out_, staged_, frame, replyVer_);
    sentDev_ = reply_, sentCtr_ = replyCtr_, sentAck_ = replyAck_;
    reply_ = -1, staged_ = 0;
    return n;
  }
  /** Ergebnis des Sendens: ok = Rahmen ging hinaus. Ältere Geräte: Befehle austragen (außer ein neuerer Wert
   *  kam inzwischen). Neue Geräte: Befehle bleiben, bis ein Uplink den Downlink-Zähler meldet, der sie trug.
   *  Nicht gesendet (zu spät, Sendefehler): sie gehen im nächsten Fenster des Geräts. */
  void replyDone(bool ok) {
    if (sentDev_ < 0) return;
    Dev& d = d_[sentDev_];
    sentDev_ = -1;
    // Mindestabstand zählt ab dem Senden – auch wenn inzwischen ein Befehl aus HA den Platz der Anforderung hat
    if (ok && sentReq_) {
      d.asked = true, d.askMs = now_;
      if (d.miss) keepMiss(d);
    }
    for (auto& e : d.pend)
      if (e.sent) {
        d.statsDue = true;  // reine Bestätigungen melden nichts (1.3)
        if (ok && sentAck_) {
          e.carried = sentCtr_, e.sentMs = now_;
          if (e.tries < 255) e.tries++;
        } else if (ok) {
          if (e.used && e.req) answered(d);
          e.used = false;
        }
        e.sent = false;
      }
    if (ok) {
      d.down++;
      if (d.replies < 255) d.replies++;
    } else
      failed_++, d.statsDue = true;
  }
  /** Antwort fällt aus (Sendezeit, Fenster zu kurz) – Befehle warten auf den nächsten Uplink. */
  void skipReply() {
    if (reply_ >= 0)
      for (auto& e : d_[reply_].pend) e.in = false;  // sonst verfiele der Befehl nie (expire)
    reply_ = -1, staged_ = 0, skipped_++;
  }

  // ---------- Broker ----------

  /** Nach jedem (Neu-)Verbinden mit dem Broker: Abos der Geräte, Discovery der Diagnose, Steuer-Topics,
   *  Sperrliste und Entsperr-Nonce (retained; ohne Netzschlüssel leer = gelöscht). Dazu online/offline der Geräte,
   *  soweit seit dem Start des Gateways bekannt (Änderungen ohne Broker gingen verloren). */
  void connected() {
    disconnected();  // Abbruch und neue Verbindung zwischen zwei Durchläufen
    up_ = true;
    for (size_t i = 0; i < SLOTS; i++) {
      Dev& d = d_[i];
      if (!d.used || !d.bound) continue;
      for (size_t o = 0; o < d.subsLen; o += strlen(d.subs + o) + 1) io_->subscribe(d.subs + o);
      publishDiscovery(d);
      if (d.rx) io_->publish(d.avail, (const uint8_t*)(d.online ? "online" : "offline"), d.online ? 6 : 7, true);
    }
    static const char* const ctl[] = {"block/set", "unblock/set", "forget/set"};
    for (const char* c : ctl) {
      snprintf(topic_, sizeof topic_, "sketchyard/%s/lora/%s", gw_, c);
      io_->subscribe(topic_);
    }
    // erst jetzt (WLAN an → echter Zufall) die erste Nonce
    if (netOk_ && !nonceOk_) newNonce();
    publishBlocked();
    publishNonce();
  }
  /** Verbindung zum Broker weg: Discovery der letzten GAP_MS kam vielleicht nicht mehr an → später neu anfordern.
   *  Wartende Anforderungen fallen weg (die Antwort ginge ohne Broker verloren). */
  void disconnected() {
    if (!up_) return;
    up_ = false, askDev_ = -1;
    for (Dev& d : d_) {
      if (!d.used || !d.bound) continue;
      if (d.cfgSeen && now_ - d.cfgMs < GAP_MS) setMiss(d, true);
      d.cfgSeen = d.asking = false;
      for (auto& e : d.pend)
        if (e.req) e.used = false;
    }
  }
  /** Nachricht vom Broker: Steuer-Topic des Gateways (sperren, entsperren, vergessen) oder für jedes Gerät, das
   *  das Topic abonniert hat, als Befehl vormerken. true = erledigt. now = ms (Mindestabstand beim Entsperren).
   *  Veröffentlicht wird hier nichts (topic/payload zeigen in den Puffer des MQTT-Clients) – das macht loop(). */
  bool message(const char* topic, const char* payload, uint32_t now = 0) {
    if (now) now_ = now;  // Zeit des Befehls, auch vor dem ersten loop()
    if (control(topic, payload, now)) return true;
    bool any = false;
    for (size_t i = 0; i < SLOTS; i++) {
      Dev& d = d_[i];
      if (!d.used || !d.bound) continue;
      for (size_t o = 0; o < d.subsLen; o += strlen(d.subs + o) + 1)
        if (topicMatch(d.subs + o, topic)) {
          queue(d, topic, payload);
          any = true;
          break;
        }
    }
    return any;
  }

  /** Regelmäßig: Geräte ohne Uplink seit offlineMs → offline; geänderte Diagnose (Befehl wartet) senden. */
  void loop(uint32_t now, uint32_t offlineMs) {
    now_ = now;
    if (blockedDue_) publishBlocked();
    if (nonceDue_) publishNonce();
    for (; offN_; offN_--) {  // gesperrte/vergessene Geräte: in HA nicht verfügbar
      snprintf(topic_, sizeof topic_, "sketchyard/%s/dev/avail", off_[offN_ - 1]);
      io_->publish(topic_, (const uint8_t*)"offline", 7, true);
    }
    for (size_t i = 0; i < SLOTS; i++) {
      Dev& d = d_[i];
      if (d.used && d.dyn && !d.bound && now - d.learnMs > BIND_MS) {  // nie gemeldet: Platz wieder frei
        uint32_t id = d.id;
        release((int)i, false);
        event(EV_UNBOUND_FREED, id);
        continue;
      }
      if (!d.used || !d.bound) continue;
      if (expire(d, true)) d.statsDue = true;
      if (d.statsDue) {  // nicht in message(): dort zeigen topic/payload in den Puffer des MQTT-Clients
        d.statsDue = false;
        publishStats(d);
      }
      // vorzeichenbehaftet: seenMs darf nie „in der Zukunft“ liegen und dadurch sofort offline schalten
      if (d.online && (int32_t)(now - d.seenMs) > (int32_t)offlineMs) {
        d.online = false;
        io_->publish(d.avail, (const uint8_t*)"offline", 7, true);
      }
    }
  }

  // ---------- Diagnose ----------
  uint32_t foreign() const { return foreign_; }
  /** A33, Teilmengen von foreign(): v2 mit fremder Netz-ID oder v1 ohne passenden Schlüssel / v2 mit eigener
   *  Netz-ID, aber unbekanntem Gerät oder falschem Tag. */
  uint32_t foreignNet() const { return foreignNet_; }
  uint32_t ownUnknown() const { return ownUnknown_; }
  uint32_t saveErrors() const { return saveErr_; }
  uint32_t skipped() const { return skipped_; }
  uint32_t dropped() const { return dropped_; }
  /** Antworten, die versiegelt, aber nicht gesendet wurden (zu spät, Sendefehler) – Befehle blieben. */
  uint32_t failed() const { return failed_; }
  /** A31: Rahmen gesperrter Geräte / gültige neue Geräte ohne freien Platz / falsche Entsperr-Versuche. */
  uint32_t blockedRx() const { return blockedRx_; }
  uint32_t full() const { return full_; }
  uint32_t unblockFails() const { return unblockFail_; }
  uint32_t rejected(size_t i) const { return d_[i].rejected; }
  uint32_t received(size_t i) const { return d_[i].rx; }
  uint32_t lost(size_t i) const { return d_[i].lost; }
  /** HELLO seit dem Start des Gateways (Gerät neu gestartet; nicht nach Tiefschlaf mit RTC-Stand). */
  uint32_t hellos(size_t i) const { return d_[i].hellos; }
  uint32_t restarts(size_t i) const { return d_[i].restarts; }
  uint32_t downlinks(size_t i) const { return d_[i].down; }
  /** Wiederholte Uplinks (Antwort ging verloren) / Befehle, deren Zeit ohne Bestätigung um war. */
  uint32_t repeated(size_t i) const { return d_[i].repeated; }
  uint32_t commandsLost(size_t i) const { return d_[i].cmdLost; }
  bool online(size_t i) const { return d_[i].online; }
  const char* haId(size_t i) const { return d_[i].haId; }
  const char* subs(size_t i, size_t& len) const {
    len = d_[i].subsLen;
    return d_[i].subs;
  }
  size_t pending(size_t i) const {
    size_t c = 0;
    for (auto& e : d_[i].pend) c += e.used;
    return c;
  }
  const UpGuard& guard(size_t i) const { return d_[i].guard; }
  uint32_t downEpoch(size_t i) const { return d_[i].downEpoch; }

private:
  struct Pend {
    char t[PT];
    char p[PP];
    uint16_t num;  // Befehlsnummer: bleibt beim Wiederholen, das Gerät führt sie nur einmal aus
    bool retain, used, sent;  // sent = im versiegelten Rahmen, Senden noch nicht bestätigt
    bool req;                 // eigene Anforderung „discovery“ (1.1.1), kein Befehl aus HA: hat immer Nachrang
    uint32_t carried;         // Downlink-Zähler, der ihn zuletzt trug (0 = keiner) – wartet auf das ACK des Geräts
    uint8_t tries;            // Sendungen (neue Geräte)
    bool in;                  // 1.3: im vorbereiteten Rahmen (stageReply)
    uint32_t atMs, sentMs;    // 1.3: vorgemerkt / zuletzt gesendet
  };
  struct Dev {
    const char* name = "";
    const char* label = "";  // Gerätename in HA
    uint32_t id = 0;        // Liste: devId v1 (fnv32); gelernt: devId der Version ver
    uint32_t id2 = 0, id0 = 0;  // nur Liste: devId v2 mit eigener Netz-ID / mit Netz-ID 0
    uint8_t ver = 0;        // Liste: 0 = v1 und v2, 2 = auf v2 festgelegt; gelernt: 1 oder 2
    uint8_t key[16] = {};
    bool keyOk = false, online = false, diag = false, statsDue = false;
    bool used = false, dyn = false, bound = false;  // belegt / gelernter Platz / mit Namen gemeldet
    char nameBuf[NAME] = "", labelBuf[LABEL] = "";  // nur gelernte Geräte
    char haId[HAID] = "";
    char avail[96] = "";
    UpGuard guard;
    uint16_t cmdNum = 0;     // zuletzt vergebene Befehlsnummer (Start zufällig, nur RAM)
    bool epochOk = false;    // 1.3: downEpoch ist seit unserem Start neu und gesichert
    bool liveUp = false;     // 1.3: der letzte Zähler kam seit unserem Start und war sicher frisch
    bool heardOk = false;
    uint16_t heard = 0;      // 1.3: Epoche (16 Bit) der Antwort, die das Gerät zuletzt nachweislich gehört hat
    uint32_t statMs = 0;     // letzte Diagnose an den Broker
    uint32_t downEpoch = 0;  // eigene Epoche für Downlinks an dieses Gerät (0 = noch keine)
    Reassembly<RCAP> frags;
    char subs[SUBS];
    size_t subsLen = 0;
    Pend pend[PEND] = {};
    int16_t rssi = 0;
    float snr = 0;
    int8_t devRssi = 0, devSnr4 = 0;
    uint16_t devAir = 0;
    uint32_t seenMs = 0, rx = 0, lost = 0, restarts = 0, rejected = 0, hellos = 0, down = 0, repeated = 0, cmdLost = 0;
    uint8_t replies = 0;  // gesendete Antworten auf den letzten Zähler (nur RAM)
    uint8_t helloBad = 0;                 // abgelehnte HELLOs, solange ungebunden
    bool reqSent = false;                 // HELLO_REQ schon einmal angesetzt
    // 1.1.1: Discovery fehlt am Broker (gespeichert) / Anforderung läuft, seither ging nichts verloren / askMs gültig /
    // cfgMs gültig
    bool miss = false, asking = false, asked = false, cfgSeen = false;
    uint8_t missKept = 0;                 // so gespeichert (GwIo::saveMiss)
    uint32_t learnMs = 0, reqMs = 0;      // Platz gelernt / letztes HELLO_REQ
    uint32_t cfgMs = 0, askMs = 0;        // letzte Discovery an den Broker / Anforderung zuletzt gesendet
    char lib[16] = "", fw[24] = "";
  };
  Dev d_[SLOTS];
  size_t n_ = 0;
  GwIo* io_ = nullptr;
  const char* gw_ = "";
  const char* gwHa_ = "";
  const char* prefix_ = "homeassistant";
  bool de_ = false, replyAck_ = false, sentAck_ = false, sentReq_ = false, replyHello_ = false;
  bool up_ = false;                 // Broker verbunden
  int reply_ = -1, sentDev_ = -1;
  int last_ = -1;                   // zuletzt gehörtes Gerät (lastDevice)
  int askDev_ = -1;                 // zuletzt nach der Discovery gefragtes Gerät (immer nur eines auf einmal)
  uint32_t now_ = 0, askAt_ = 0;
  uint32_t replyCtr_ = 0, sentCtr_ = 0, foreign_ = 0, saveErr_ = 0, skipped_ = 0, dropped_ = 0, failed_ = 0;
  // A33
  uint16_t net_ = 0;
  uint32_t gwId2_ = 0, replyDev_ = 0, foreignNet_ = 0, ownUnknown_ = 0;
  uint8_t replyVer_ = VERSION;
  // A31
  uint8_t master_[16] = {};
  bool netOk_ = false, netBad_ = false;
  uint32_t gwId_ = 0;
  uint32_t blk_[BLOCKS] = {};
  size_t nBlk_ = 0;
  uint8_t nonce_[16] = {};
  bool nonceOk_ = false, tried_ = false, blockedDue_ = false, nonceDue_ = false;
  uint32_t lastTry_ = 0, blockedRx_ = 0, full_ = 0, unblockFail_ = 0;
  static constexpr uint8_t EVQ = 8, OFFQ = 4;
  struct EvE {
    Ev ev;
    uint32_t dev;
  } evs_[EVQ] = {};
  uint8_t evR_ = 0, evN_ = 0;
  char off_[OFFQ][NAME] = {};  // Namen für „offline“ in loop()
  uint8_t offN_ = 0;

  void event(Ev ev, uint32_t dev) {
    if (evN_ == EVQ) evR_ = (uint8_t)((evR_ + 1) % EVQ), evN_--;  // voll: ältestes fällt hinaus
    evs_[(evR_ + evN_) % EVQ] = {ev, dev};
    evN_++;
  }
  void offline(Dev& d) {
    if (!d.bound || !*d.name) return;
    d.online = false;
    if (offN_ < OFFQ) snprintf(off_[offN_++], NAME, "%s", d.name);
  }

  // ---------- Discovery nachholen (1.1.1) ----------
  // Das Gateway bestätigt jeden Rahmen, auch wenn der Broker weg ist – das Gerät sendet seine Discovery dann nicht
  // noch einmal. Fehlt sie am Broker, bittet das Gateway später mit dem Befehl „discovery“ darum.
  void setMiss(Dev& d, bool on) {
    if (d.miss == on) return;
    d.miss = on;
    keepMiss(d);
  }
  /** Merker speichern, nur bei Änderung. */
  void keepMiss(Dev& d) {
    uint8_t s = !d.miss ? 0 : d.asked && now_ - d.askMs < ASK_MIN_MS ? 2 : 1;
    if (s == d.missKept) return;
    d.missKept = s;
    if (!io_->saveMiss(sid(d), s)) saveErr_++;
  }
  /** Discovery (oder die Liste der Einträge) ging an den Broker / ging verloren. */
  void noteConfig(Dev& d, bool ok) {
    if (ok)
      d.cfgSeen = true, d.cfgMs = now_;
    else
      d.asking = false, setMiss(d, true);
  }
  /** Gerät hat die Anforderung: erledigt, außer seither ging wieder etwas verloren. */
  void answered(Dev& d) {
    if (d.asking) d.asking = false, setMiss(d, false);
  }
  /** Das zuletzt gefragte Gerät sendet noch (oder hatte noch keine Zeit dazu). */
  bool askBusy() const {
    if (askDev_ < 0) return false;
    const Dev& o = d_[askDev_];
    uint32_t t = now_ - askAt_;
    return t < ASK_MAX_MS && (t < ASK_QUIET_MS || (o.cfgSeen && now_ - o.cfgMs < ASK_QUIET_MS));
  }
  /** Gerät gerade gehört, Discovery fehlt: anfordern. Nur mit Broker, ein Gerät nach dem anderen, je Gerät mit
   *  Mindestabstand, nur auf einen freien Platz und nie neben einem anderen Befehl auf demselben Topic. */
  void ask(int i, Dev& d) {
    if (!up_ || !d.miss || (d.asked && now_ - d.askMs < ASK_MIN_MS) || (askDev_ != i && askBusy())) return;
    snprintf(topic_, sizeof topic_, "sketchyard/%s/dev/cmd", d.name);
    bool sub = false;
    for (size_t o = 0; o < d.subsLen && !sub; o += strlen(d.subs + o) + 1) sub = topicMatch(d.subs + o, topic_);
    char t[PT];
    shorten(topic_, d.name, prefix_, t, sizeof t);
    Pend* slot = nullptr;
    for (auto& e : d.pend) {
      if (e.used && (e.req || !strcmp(e.t, t))) return;
      if (!e.used && !slot) slot = &e;
    }
    if (!sub || !slot) return;
    put(d, *slot, t, "discovery", true);
    d.asking = true, askDev_ = i, askAt_ = now_;
  }

  /** Neues Gerät lernen (nur mit Netzschlüssel): Rahmen mit abgeleitetem Schlüssel prüfen, erst dann einen
   *  Platz belegen; gespeicherten Replay-Wächter laden (bleibt auch nach „vergessen“). Der Schlüssel liegt
   *  nur im Platz, der Zwischenwert auf dem Stack wird gelöscht. */
  Rx learn(uint32_t dev, uint8_t ver, const uint8_t* frame, size_t len, int& slot, int& pl) {
    // A33: v2 lernt nur mit eigener Netz-ID (nie mit 0); v1 lässt sich keinem Netz zuordnen → „fremdes Netz“
    bool own = ver == VERSION2 && net_ && netOf(dev) == net_;
    if (!netOk_ || isGw(dev) || (ver == VERSION2 && !own))  // devId des Gateways: ein Gerät mit seinem Namen dürfte in seine Topics
      return miss(own);
    uint8_t k[16];
    if (ver == VERSION2)
      kdf2(master_, dev, k);
    else
      kdf(master_, dev, k);
    pl = open(k, frame, len, plain_);
    if (pl < 0) {
      wipe(k, sizeof k);
      return miss(own);
    }
    int s = freeSlot();
    if (s < 0) {
      wipe(k, sizeof k);
      full_++;
      event(EV_FULL, dev);
      return RX_FULL;
    }
    Dev& d = d_[s];
    d.used = true, d.id = dev, d.ver = ver, d.keyOk = true;
    memcpy(d.key, k, sizeof k);
    wipe(k, sizeof k);
    d.cmdNum = (uint16_t)io_->random32();
    UpGuard::State g;
    uint32_t e = 0, c = 0, de = 0;
    bool hg = io_->loadGuard(dev, g);
    if (!io_->loadCounter(dev, e, c, de)) e = c = de = 0;
    restore((size_t)s, hg ? &g : nullptr, e, c, de, nullptr, 0);
    slot = s;
    return RX_OK;
  }
  Rx miss(bool own) {
    foreign_++;
    if (own)
      ownUnknown_++;
    else
      foreignNet_++;
    return RX_UNKNOWN;
  }
  bool isGw(uint32_t dev) const { return dev == gwId_ || dev == gwId2_; }
  /** Schlüssel im Flash: Listenplatz nach dem Wechsel auf v2 unter devId v2 (neuer Replay-Wächter). */
  static uint32_t sid(const Dev& d) { return !d.dyn && d.ver == VERSION2 ? d.id2 : d.id; }
  /** Platz für einen Uplink: gelernt = gleiche devId und Version; Liste = v1 über fnv32, v2 über die devId v2
   *  (eigene Netz-ID oder 0). stale = v1 an einen auf v2 festgelegten Listenplatz. */
  int findRx(uint32_t dev, uint8_t ver, bool& stale) const {
    stale = false;
    for (size_t i = 0; i < SLOTS; i++) {
      const Dev& d = d_[i];
      if (!d.used) continue;
      if (d.dyn) {
        if (d.id == dev && d.ver == ver) return (int)i;
      } else if (ver == VERSION2 ? d.id2 == dev || d.id0 == dev : d.id == dev) {
        stale = ver == VERSION && d.ver == VERSION2;
        return (int)i;
      }
    }
    return -1;
  }
  /** Erster gültiger v2-Rahmen an einen Listenplatz: auf v2 festlegen (gespeichert) und den Stand unter der
   *  devId v2 laden – keiner gespeichert → leer, der Rahmen kommt als neue Epoche. Der v1-Wächter bleibt im Flash. */
  void pinV2(Dev& d) {
    bool miss = d.miss;
    setMiss(d, false);  // steht unter der alten devId
    d.ver = VERSION2;
    setMiss(d, miss);
    if (!io_->saveVer(d.id, VERSION2)) saveErr_++;
    UpGuard::State g;
    uint32_t e = 0, c = 0, de = 0;
    bool hg = io_->loadGuard(d.id2, g);
    if (!io_->loadCounter(d.id2, e, c, de)) e = c = de = 0;
    d.guard.restore(hg ? g : UpGuard::State{});
    d.downEpoch = 0, d.replies = 0, d.epochOk = false;
    if (hg && e == d.guard.epoch()) d.guard.raise(c), d.downEpoch = de;
  }
  /** Gebundener gelernter v1-Platz mit diesem Namen (Umstieg auf v2) oder -1. */
  int findV1(const char* n, size_t nl) const {
    for (size_t i = N; i < SLOTS; i++) {
      const Dev& o = d_[i];
      if (o.used && o.bound && o.ver == VERSION && strlen(o.nameBuf) == nl && !strncmp(o.nameBuf, n, nl)) return (int)i;
    }
    return -1;
  }
  int freeSlot() const {
    for (size_t i = N; i < SLOTS; i++)
      if (!d_[i].used) return (int)i;
    return -1;
  }
  /** Gelernten Platz freigeben. persist = gespeicherten Namen und Abos löschen (vergessen/sperren). Replay-
   *  Wächter und Zähler bleiben im Flash: Ein altes Paket des Geräts wird auch danach nicht angenommen. */
  void release(int i, bool persist) {
    Dev& d = d_[i];
    if (!d.dyn) return;
    uint32_t id = d.id;
    bool wasBound = d.bound;
    d.used = d.bound = d.keyOk = d.online = d.diag = d.statsDue = d.epochOk = false;
    if (persist && wasBound) {
      bool ok = io_->saveDyn(id, nullptr, 0) && io_->saveSubs(id, "", 0);
      ok = saveDynList() && ok;
      if (d.miss) ok = io_->saveMiss(id, 0) && ok;
      if (!ok) saveErr_++, event(EV_SAVE_ERR, id);
    }
    wipe(d.key, sizeof d.key);
    d.id = 0, d.ver = 0, d.name = d.label = "";
    d.nameBuf[0] = d.labelBuf[0] = d.haId[0] = d.avail[0] = 0;
    d.guard.restore(UpGuard::State{});
    d.cmdNum = 0, d.downEpoch = 0, d.subsLen = 0, d.replies = 0;
    d.helloBad = 0, d.reqSent = false, d.learnMs = d.reqMs = 0;
    d.miss = d.asking = d.asked = d.cfgSeen = false, d.missKept = 0, d.cfgMs = d.askMs = 0;
    if (askDev_ == i) askDev_ = -1;
    d.frags.reset();
    memset(d.pend, 0, sizeof d.pend);
    d.rssi = 0, d.snr = 0, d.devRssi = d.devSnr4 = 0, d.devAir = 0;
    d.seenMs = d.rx = d.lost = d.restarts = d.rejected = d.hellos = d.down = d.repeated = d.cmdLost = 0;
    d.lib[0] = d.fw[0] = 0;
    if (reply_ == i) reply_ = -1, staged_ = 0;
    if (sentDev_ == i) sentDev_ = -1;
    if (last_ == i) last_ = -1;
  }
  bool saveDynList() {
    uint32_t ids[D > 0 ? D : 1];
    size_t n = 0;
    for (size_t i = N; i < SLOTS; i++)
      if (d_[i].used && d_[i].bound) ids[n++] = d_[i].id;
    return io_->saveDynList(ids, n);
  }

  /** Felder (0-getrennt, nach den ersten skip) aus p/l, höchstens max. Eine 0 am Ende = leeres letztes Feld. */
  static size_t split(const char* p, size_t l, size_t skip, const char** f, size_t* fl, size_t max) {
    size_t n = 0, k = 0;
    for (size_t o = 0; o <= l && n < max;) {
      size_t e = o;
      while (e < l && p[e]) e++;
      if (k++ >= skip) f[n] = p + o, fl[n] = e - o, n++;
      o = e + 1;
    }
    return n;
  }
  /** Name eines gelernten Geräts: [a-z0-9_], 1..NAME-1 Zeichen, devId(Name) = devId im Rahmen (v2: devId2 mit
   *  der eigenen Netz-ID). */
  bool nameOk(const char* s, size_t l, uint32_t dev, uint8_t ver) const {
    if (!l || l >= NAME) return false;
    char b[NAME];
    for (size_t i = 0; i < l; i++) {
      char c = s[i];
      if (!((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '_')) return false;
      b[i] = c;
    }
    b[l] = 0;
    return (ver == VERSION2 ? devId2(net_, b) : devId(b)) == dev;
  }
  /** Anzeigename: bis LABEL-1 Byte UTF-8, keine Steuerzeichen (leer = Name). */
  static bool labelOk(const char* s, size_t l) {
    if (l >= LABEL) return false;
    for (size_t i = 0; i < l; i++)
      if ((uint8_t)s[i] < 0x20 || s[i] == 0x7f) return false;
    return true;
  }
  /** HA-Kennung eines gelernten Geräts: immer sketchyard_<Name> (Namensraum erzwungen, die gemeldete wird nicht
   *  übernommen). Gemeldet werden darf nur genau diese oder leer. Nicht die des Gateways und keine, die ein
   *  anderer Platz schon hat (sonst überschriebe das Gerät dessen Discovery). skip = v1-Platz, der beim Umstieg frei wird. */
  bool haIdOk(const char* s, size_t l, const char* name, size_t nl, const Dev* self, const Dev* skip = nullptr) const {
    char h[HAID];
    int hl = snprintf(h, sizeof h, "sketchyard_%.*s", (int)nl, name);
    if (hl <= 0 || (size_t)hl >= sizeof h || !strcmp(gwHa_, h)) return false;
    if (l && (l != (size_t)hl || memcmp(s, h, l))) return false;
    for (size_t i = 0; i < SLOTS; i++) {
      const Dev& o = d_[i];
      if (&o != self && &o != skip && o.used && o.bound && !strcmp(o.haId, h)) return false;
    }
    return true;
  }
  /** Name, Anzeigename, HA-Kennung (sketchyard_<Name>, siehe haIdOk) in die Puffer des Platzes; Topics danach. */
  void setIdentity(Dev& d, const char* n, size_t nl, const char* lb, size_t ll) {
    memcpy(d.nameBuf, n, nl), d.nameBuf[nl] = 0;
    memcpy(d.labelBuf, lb, ll), d.labelBuf[ll] = 0;
    d.name = d.nameBuf;
    d.label = ll ? d.labelBuf : d.nameBuf;
    snprintf(d.haId, sizeof d.haId, "sketchyard_%s", d.nameBuf);
    snprintf(d.avail, sizeof d.avail, "sketchyard/%s/dev/avail", d.name);
    d.bound = true;
  }
  /** HELLO eines gelernten Geräts: lib ‖ 0 ‖ fw ‖ 0 ‖ Name ‖ 0 ‖ Anzeigename ‖ 0 ‖ HA-Kennung. Der Rahmen ist mit
   *  K = kdf(master, devId) geprüft; der Name muss zu genau dieser devId gehören. Gespeichert wird nur, wenn
   *  sich etwas ändert (nie je Paket). false = HELLO abgelehnt (Gerät bleibt, wie es war).
   *  A33 Umstieg: Ein neuer v2-Platz mit dem Namen eines gebundenen gelernten v1-Platzes übernimmt dessen
   *  HA-Kennung; der v1-Platz wird frei (wie vergessen, sein Replay-Wächter bleibt im Flash). */
  bool bind(Dev& d, const uint8_t* p, uint8_t l) {
    const char* f[3];
    size_t fl[3];
    bool ok = split((const char*)p, l, 2, f, fl, 3) == 3 && nameOk(f[0], fl[0], d.id, d.ver) && labelOk(f[1], fl[1]);
    int up = ok && !d.bound && d.ver == VERSION2 ? findV1(f[0], fl[0]) : -1;
    ok = ok && haIdOk(f[2], fl[2], f[0], fl[0], &d, up >= 0 ? &d_[up] : nullptr);
    if (ok && d.bound && (strlen(d.nameBuf) != fl[0] || strncmp(d.nameBuf, f[0], fl[0]))) ok = false;  // (FNV-Kollision)
    if (!ok) {
      d.rejected++;
      if (!d.bound && d.helloBad < 255) d.helloBad++;
      event(EV_HELLO_BAD, d.id);
      return false;
    }
    bool same = d.bound && strlen(d.labelBuf) == fl[1] && !strncmp(d.labelBuf, f[1], fl[1]);  // Name + Kennung stehen fest
    if (same) return true;
    bool was = d.bound;
    if (up >= 0) release(up, true);  // nicht offline melden: dieselbe HA-Kennung lebt im v2-Platz weiter
    setIdentity(d, f[0], fl[0], f[1], fl[1]);
    char rec[NAME + LABEL + HAID + 2];  // "name\0label\0haId[\0" "2"] – Kennung mitgespeichert, beim Laden wieder geprüft
    size_t rl = 0, hl = strlen(d.haId);
    memcpy(rec, f[0], fl[0]), rl += fl[0], rec[rl++] = 0;
    memcpy(rec + rl, f[1], fl[1]), rl += fl[1], rec[rl++] = 0;
    memcpy(rec + rl, d.haId, hl), rl += hl;
    if (d.ver == VERSION2) rec[rl++] = 0, rec[rl++] = '2';
    bool saved = io_->saveDyn(d.id, rec, rl);
    saved = saveDynList() && saved;
    if (!saved) saveErr_++, event(EV_SAVE_ERR, d.id);
    event(up >= 0 ? EV_UPGRADED : was ? EV_RENAMED : EV_LEARNED, d.id);
    publishDiscovery(d);
    // Erst auf HELLO_REQ gemeldet: Das Gerät lief schon vor dem Gateway, seine Discovery ging ins Leere → nachfordern
    if (!was && d.reqSent) setMiss(d, true);
    return true;
  }

  // ---------- Steuer-Topics sketchyard/<gw>/lora/{block,unblock,forget}/set ----------
  static int hexv(char c) { return c >= '0' && c <= '9' ? c - '0' : c >= 'a' && c <= 'f' ? c - 'a' + 10 : -1; }
  /** Genau 2n Hex-Ziffern klein → n Byte. */
  static bool unhexLower(const char* s, size_t n, uint8_t* out) {
    for (size_t i = 0; i < n; i++) {
      int a = hexv(s[2 * i]), b = a < 0 ? -1 : hexv(s[2 * i + 1]);
      if (b < 0) return false;
      out[i] = (uint8_t)(a << 4 | b);
    }
    return true;
  }
  /** devId in Textform: genau 8 Hex-Ziffern klein. */
  static bool parseId(const char* s, size_t l, uint32_t& id) {
    uint8_t b[4];
    if (l != 8 || !unhexLower(s, 4, b)) return false;
    id = (uint32_t)b[0] << 24 | (uint32_t)b[1] << 16 | (uint32_t)b[2] << 8 | b[3];
    return true;
  }
  bool control(const char* topic, const char* payload, uint32_t now) {
    size_t gl = strlen(gw_);
    if (strncmp(topic, "sketchyard/", 11) || strncmp(topic + 11, gw_, gl) || strncmp(topic + 11 + gl, "/lora/", 6)) return false;
    const char* c = topic + 17 + gl;
    size_t pl = strnlen(payload, 128);
    uint32_t id = 0;
    if (!strcmp(c, "block/set")) {
      if (!parseId(payload, pl, id)) return event(EV_BAD_PAYLOAD, 0), true;
      block(id);
    } else if (!strcmp(c, "unblock/set")) {
      unblock(payload, pl, now);
    } else if (!strcmp(c, "forget/set")) {
      if (!parseId(payload, pl, id)) return event(EV_BAD_PAYLOAD, 0), true;
      int i = find(id);
      if (i < 0)
        event(EV_FORGET_UNKNOWN, id);
      else if (!d_[i].dyn)
        event(EV_FORGET_LIST, id);
      else {
        offline(d_[i]);
        release(i, true);
        event(EV_FORGOTTEN, id);
      }
    } else
      return false;
    return true;
  }
  /** Sperren geht immer (auch ohne Netzschlüssel; der Broker ist die Vertrauensgrenze). Gelernter Platz wird
   *  frei (wie vergessen), ein Gerät der Liste behält seinen Platz, seine Rahmen werden verworfen. */
  void block(uint32_t id) {
    if (isBlocked(id)) return event(EV_BLOCK_KNOWN, id);
    if (nBlk_ >= BLOCKS) return event(EV_BLOCK_FULL, id);
    blk_[nBlk_++] = id;
    if (!io_->saveBlocks(blk_, nBlk_)) saveErr_++, event(EV_SAVE_ERR, id);
    blockedDue_ = true;
    int i = find(id);
    if (i >= 0) {
      Dev& d = d_[i];
      offline(d);
      if (d.dyn)
        release(i, true);
      else
        for (auto& e : d.pend) e.used = e.sent = false;
    }
    event(EV_BLOCKED, id);
  }
  /** Entsperren: devId ‖ Nonce ‖ HMAC(master, "sy-lora-unblock-v1" ‖ devId LE ‖ Nonce) als 104 Hex klein.
   *  Format falsch → ignoriert. Versuch innerhalb von 60 s nach dem letzten gerechneten → ignoriert, die Nonce
   *  bleibt. Sonst: rechnen (Vergleich in konstanter Zeit, auch die Nonce), danach IMMER neue Nonce. */
  void unblock(const char* s, size_t l, uint32_t now) {
    if (!netOk_) return event(EV_UNBLOCK_NOKEY, 0);
    uint32_t id;
    uint8_t n[16], mac[32];
    if (l != 104 || !parseId(s, 8, id) || !unhexLower(s + 8, 16, n) || !unhexLower(s + 40, 32, mac)) return event(EV_BAD_PAYLOAD, 0);
    if (tried_ && now - lastTry_ < UNBLOCK_MS) return event(EV_UNBLOCK_EARLY, id);
    tried_ = true, lastTry_ = now;
    uint8_t want[32];
    unblockMac(master_, id, nonce_, want);
    bool ok = nonceOk_ & ctEqual(n, nonce_, 16) & ctEqual(mac, want, 32);
    wipe(want, sizeof want);
    newNonce();
    if (!ok) {
      unblockFail_++;
      return event(EV_UNBLOCK_FAIL, id);
    }
    size_t k = 0;
    while (k < nBlk_ && blk_[k] != id) k++;
    if (k == nBlk_) return event(EV_NOT_BLOCKED, id);
    blk_[k] = blk_[--nBlk_];
    if (!io_->saveBlocks(blk_, nBlk_)) saveErr_++, event(EV_SAVE_ERR, id);
    blockedDue_ = true;
    event(EV_UNBLOCKED, id);
  }
  void newNonce() {
    for (int i = 0; i < 4; i++) put32(nonce_ + 4 * i, io_->random32());
    nonceOk_ = true, nonceDue_ = true;
  }
  void publishNonce() {
    nonceDue_ = false;
    snprintf(topic_, sizeof topic_, "sketchyard/%s/lora/unblock/nonce", gw_);
    char h[33] = "";
    if (netOk_ && nonceOk_)
      for (int i = 0; i < 16; i++) snprintf(h + 2 * i, 3, "%02x", nonce_[i]);
    io_->publish(topic_, (const uint8_t*)h, strlen(h), true);  // leer = keine (App löscht ihre)
  }
  void publishBlocked() {
    blockedDue_ = false;
    snprintf(topic_, sizeof topic_, "sketchyard/%s/lora/blocked", gw_);
    char js[BLOCKS * 11 + 3];
    size_t o = 0;
    js[o++] = '[';
    for (size_t i = 0; i < nBlk_; i++) o += (size_t)snprintf(js + o, sizeof js - o, "%s\"%08lx\"", i ? "," : "", (unsigned long)blk_[i]);
    js[o++] = ']';
    io_->publish(topic_, (const uint8_t*)js, o, true);
  }

  static bool findAck(const uint8_t* p, size_t len, uint32_t& v) {
    Reader r(p, len);
    uint8_t t, l;
    const uint8_t* d;
    while (r.next(t, d, l))
      if (t == ACK && l >= 4) {
        v = get32(d);
        return true;
      }
    return false;
  }
  /** ACK eines Uplinks: Befehle, deren Downlink angekommen ist, austragen; unbestätigte erneut senden
   *  (die eigene Anforderung nach SENDS Sendungen verwerfen). Uplink ohne ACK (älteres Gerät): Gesendetes gilt als
   *  zugestellt. true = ein Befehl ist erledigt oder verworfen. */
  bool acked(Dev& d, bool ack, uint32_t v) {
    bool changed = false;
    for (auto& e : d.pend) {
      if (!e.used || !e.carried) continue;
      if (!ack || v >= e.carried) {
        e.used = false, changed = true;
        if (e.req) answered(d);
      } else if (e.req && e.tries >= SENDS) {
        e.used = false, changed = true;  // der Merker bleibt, später noch einmal
      }
      e.carried = 0;
    }
    return changed;
  }
  /** 1.3: Befehle aus HA, deren Zeit um ist, verwerfen und zählen – vor jedem Senden, egal wie oft sie schon
   *  hinausgingen (ein später Befehl kann gefährlich sein). idle = aus loop(): auf die Bestätigung eines gerade
   *  gesendeten noch RESEND_MS warten. */
  bool expire(Dev& d, bool idle = false) {
    bool changed = false;
    if (ttl_)
      for (auto& e : d.pend) {
        if (!e.used || e.req || e.in || e.sent || now_ - e.atMs < ttl_) continue;
        if (idle && e.carried && now_ - e.sentMs < RESEND_MS) continue;
        e.used = false, e.carried = 0, changed = true;
        d.cmdLost++;
      }
    return changed;
  }
  /** Wiederholung des letzten Uplinks (gültiger Tag, derselbe Zähler, mit ACK): Antwort ging verloren. Nichts
   *  an den Broker; neue Downlink-Epoche (gespeichert, bevor geantwortet wird) → keine Nonce doppelt.
   *  Höchstens REPLIES Antworten je Zähler – mehr ist ein Mitschnitt.
   *  1.3: Mit dürfen nur Befehle, die schon eine Antwort auf diesen Zähler trug. Hat das Gerät die erste Antwort doch
   *  gehört (Mitschnitt), meldet es denselben Downlink-Zähler und würde einen neueren Befehl ungesehen bestätigen. Nach
   *  unserem Neustart trug noch keine etwas → leer. Ging noch gar keine Antwort hinaus, dürfen alle mit. */
  Rx repeat(int i, Dev& d, uint32_t epoch, uint32_t ctr, uint32_t ackVal, int16_t rssi, float snr, uint32_t now) {
    if (d.replies >= REPLIES) {
      d.rejected++;
      return RX_REPLAY;
    }
    uint32_t e;
    do e = io_->random32();
    while (!e || e == d.downEpoch);
    d.downEpoch = e;
    bool saved = io_->saveCounter(sid(d), epoch, ctr, e);
    if (!saved) saveErr_++;
    bool all = d.liveUp && !d.replies;
    uint32_t again = 0;
    for (size_t k = 0; k < PEND; k++)
      if (d.pend[k].used && d.pend[k].carried == ctr) again |= 1u << k;
    d.epochOk = saved;
    d.repeated++;
    d.rssi = rssi, d.snr = snr, d.seenMs = now;
    acked(d, true, d.liveUp ? ackVal : 0);
    expire(d);
    if (d.bound) last_ = i, publishStats(d);
    if (saved) reply_ = i, replyCtr_ = ctr, replyAck_ = true, replyAll_ = all, replyAgain_ = again, replyHello_ = helloDue(d, now);
    return RX_REPEAT;
  }
  /** HELLO_REQ an einen ungebundenen Platz: höchstens alle HELLO_REQ_MS (Sendezeit). */
  bool helloDue(Dev& d, uint32_t now) {
    if (d.bound) return false;
    if (d.reqSent && now - d.reqMs < HELLO_REQ_MS) return false;
    d.reqSent = true, d.reqMs = now;
    return true;
  }
  size_t staged_ = 0;
  static_assert(PEND <= 32, "replyAgain_ hat 32 Bit");
  bool replyAll_ = false;    // 1.3: Uplink sicher frisch → alle Befehle dürfen mit
  uint32_t replyAgain_ = 0;  // 1.3: sonst nur diese (Bit = Platz in pend): sie waren schon in einer Antwort auf diesen Zähler
  uint8_t pollS_ = 1;
  uint32_t ttl_ = 3600000;
  uint8_t plain_[MAX_PLAIN];
  uint8_t out_[MAX_PLAIN];
  char topic_[192];
  char msg_[RCAP + HAID + 32];

  /** Platz zu einer devId (Steuer-Topics): gelernt über seine devId, Liste über jede ihrer devIds. */
  int find(uint32_t dev) const {
    for (size_t i = 0; i < SLOTS; i++) {
      const Dev& d = d_[i];
      if (d.used && (d.id == dev || (!d.dyn && (d.id2 == dev || d.id0 == dev)))) return (int)i;
    }
    return -1;
  }

  /** PUB-Daten (flags ‖ Topic ‖ 0 ‖ Payload) an den Broker – nur in den eigenen Bereich des Geräts:
   *  sketchyard/<name>/… und die eigene HA-Discovery (<prefix>/<typ>/<haId>/…/config, haId aus der App).
   *  Alles andere wird verworfen und gezählt (ein Funkgerät mit bekanntem Schlüssel darf weder fremde
   *  Geräte schalten noch fremde Discovery überschreiben). */
  void deliver(Dev& d, const uint8_t* p, size_t l) {
    if (l < 2) return;
    const uint8_t* z = (const uint8_t*)memchr(p + 1, 0, l - 1);
    if (!z) return;
    bool retain = p[0] & 1;
    expand((const char*)(p + 1), d.name, prefix_, topic_, sizeof topic_);
    const uint8_t* pay = z + 1;
    size_t plen = (size_t)(p + l - pay);
    bool cfg = ownConfig(d, topic_);
    if (strpbrk(topic_, "+#") || (!cfg && !ownTopic(d, topic_))) {
      d.rejected++;
      return;
    }
    if (cfg && plen) {  // leere Nachricht = Entität entfernen, immer erlaubt
      if (plen >= sizeof msg_ - HAID - 32 || memchr(pay, 0, plen)) {
        d.rejected++;
        return;
      }
      memcpy(msg_, pay, plen);
      msg_[plen] = 0;
      if (!discOk(d, msg_)) {
        d.rejected++;
        return;
      }
      // HA-Discovery: Gerät hängt in HA „über“ dem Gateway (via_device)
      size_t n = withVia(plen);
      if (n) {
        noteConfig(d, io_->publish(topic_, (const uint8_t*)msg_, n, retain));
        return;
      }
    }
    bool ok = io_->publish(topic_, pay, plen, retain);
    if (cfg || !strcmp(topic_ + 11 + strlen(d.name), "/dev/ents")) noteConfig(d, ok);
  }
  /** "sketchyard/<name>/…" (Wildcards dahinter bleiben im eigenen Bereich). */
  static bool ownTopic(const Dev& d, const char* t) {
    size_t nl = strlen(d.name);
    return nl && !strncmp(t, "sketchyard/", 11) && !strncmp(t + 11, d.name, nl) && t[11 + nl] == '/' && t[12 + nl];
  }
  /** "<prefix>/<typ>/<haId>/config" oder "<prefix>/<typ>/<haId>/<objekt>/config". */
  bool ownConfig(const Dev& d, const char* t) const {
    size_t np = strlen(prefix_), hl = strlen(d.haId);
    if (!hl || strncmp(t, prefix_, np) || t[np] != '/') return false;
    const char* c = t + np + 1;
    const char* s = strchr(c, '/');
    if (!s || s == c || strncmp(s + 1, d.haId, hl) || s[1 + hl] != '/') return false;
    const char* r = s + 2 + hl;
    if (!strcmp(r, "config")) return true;
    const char* o = strchr(r, '/');
    return o && o != r && !strcmp(o + 1, "config");
  }
  /** Abo erlaubt: eigener Bereich oder die Uhrzeit der App (sketchyard/time). */
  static bool subOk(const Dev& d, const char* t) { return ownTopic(d, t) || !strcmp(t, "sketchyard/time"); }
  static bool keyIs(const char* s, size_t l, const char* k) { return strlen(k) == l && !strncmp(s, k, l); }
  static bool keyEnds(const char* s, size_t l, const char* k) {
    size_t kl = strlen(k);
    return l > kl && !strncmp(s + l - kl, k, kl);
  }
  static const char* ws(const char* q) {
    while (*q == ' ' || *q == '\t' || *q == '\n' || *q == '\r') q++;
    return q;
  }
  /** Discovery-JSON prüfen: alle "identifiers"/"ids" = haId des Geräts (mindestens einmal), keine
   *  "connections" (HA würde Geräte darüber zusammenlegen), "~" und alle Topics (…_t, …_topic, topic, t) im
   *  eigenen Bereich, keine Escapes in Schlüsseln. */
  bool discOk(const Dev& d, const char* js) const {
    char own[80];
    int ol = snprintf(own, sizeof own, "sketchyard/%s/", d.name);
    if (ol <= 0 || (size_t)ol >= sizeof own) return false;
    size_t hl = strlen(d.haId);
    bool ids = false;
    const char* p = js;
    while ((p = strchr(p, '"'))) {
      const char* s = ++p;
      bool esc = false;
      while (*p && *p != '"') {
        if (*p == '\\') {
          esc = true;
          if (!*++p) return false;
        }
        p++;
      }
      if (!*p) return false;
      size_t sl = (size_t)(p - s);
      const char* q = ws(p + 1);
      p++;
      if (*q != ':') continue;  // Wert, kein Schlüssel
      if (esc) return false;
      q = ws(q + 1);
      if (keyIs(s, sl, "connections") || keyIs(s, sl, "cns")) return false;
      if (keyIs(s, sl, "identifiers") || keyIs(s, sl, "ids")) {
        bool arr = *q == '[';
        if (arr) q = ws(q + 1);
        for (;;) {
          if (*q != '"' || strncmp(q + 1, d.haId, hl) || q[1 + hl] != '"') return false;
          q = ws(q + hl + 2);
          ids = true;
          if (!arr) break;
          if (*q == ',') {
            q = ws(q + 1);
            continue;
          }
          if (*q != ']') return false;
          q++;
          break;
        }
        p = q;
        continue;
      }
      bool tilde = keyIs(s, sl, "~");
      if (tilde || keyIs(s, sl, "topic") || keyIs(s, sl, "t") || keyEnds(s, sl, "_t") || keyEnds(s, sl, "_topic")) {
        if (*q != '"') return false;
        if (!(q[1] == '~' && !tilde) && strncmp(q + 1, own, (size_t)ol)) return false;
      }
      p = q;
    }
    return ids;
  }
  /** Discovery-JSON in msg_ (Länge plen) um "via_device" ergänzen – Länge oder 0 = unverändert lassen. */
  size_t withVia(size_t plen) {
    const char* dv = strstr(msg_, "\"device\":{");
    size_t key = 10;
    if (!dv) dv = strstr(msg_, "\"dev\":{"), key = 7;
    if (!dv) return 0;
    if (!*gwHa_ || strstr(dv, "\"via_device\"")) return 0;
    char ins[HAID + 24];
    int il2 = snprintf(ins, sizeof ins, "\"via_device\":\"%s\",", gwHa_);
    if (il2 <= 0 || (size_t)il2 >= sizeof ins) return 0;
    size_t at = (size_t)(dv - msg_) + key;
    memmove(msg_ + at + il2, msg_ + at, plen - at + 1);
    memcpy(msg_ + at, ins, (size_t)il2);
    return plen + (size_t)il2;
  }

  /** Abo eines Geräts merken und am Broker anmelden. Nicht weitergegeben: <prefix>/status (sonst
   *  Discovery aller Funkgeräte nach jedem HA-Neustart) und das Wiederherstellen der Zustände (…/s/#,
   *  das 2,5-s-Fenster des Geräts ist für den Funk zu kurz). true = Liste geändert. */
  bool addSub(Dev& d, const uint8_t* p, uint8_t l) {
    char raw[PT];
    if (l == 0 || l >= sizeof raw) return false;
    memcpy(raw, p, l);
    raw[l] = 0;
    expand(raw, d.name, prefix_, topic_, sizeof topic_);
    char skip[PT];
    snprintf(skip, sizeof skip, "%s/status", prefix_);
    if (!strcmp(topic_, skip)) return false;
    snprintf(skip, sizeof skip, "sketchyard/%s/ha/+/s/#", d.name);
    if (!strcmp(topic_, skip)) return false;
    if (!subOk(d, topic_)) {  // fremde Topics, „#“, „+/…“: nicht abonnieren
      d.rejected++;
      return false;
    }
    size_t tl = strlen(topic_);
    for (size_t o = 0; o < d.subsLen; o += strlen(d.subs + o) + 1)
      if (!strcmp(d.subs + o, topic_)) return false;
    if (tl + 1 >= PT || d.subsLen + tl + 1 > SUBS) {
      dropped_++;
      return false;
    }
    memcpy(d.subs + d.subsLen, topic_, tl + 1);
    d.subsLen += tl + 1;
    io_->subscribe(topic_);
    return true;
  }

  /** Befehl vormerken: gleiches Topic ersetzt, sonst freier Platz, sonst der Platz der eigenen Anforderung (die
   *  kommt später wieder); zu groß für einen Rahmen → verworfen. */
  void queue(Dev& d, const char* topic, const char* payload) {
    char t[PT];
    shorten(topic, d.name, prefix_, t, sizeof t);
    size_t tl = strlen(t), pl = strlen(payload);
    if (tl + 1 >= PT || pl >= PP || ACK_DOWN + 2 + pubLen(tl, pl, 1) > MAX_PLAIN) {
      dropped_++;
      return;
    }
    Pend* slot = nullptr;
    for (auto& e : d.pend)
      if (e.used && !strcmp(e.t, t)) slot = &e;
    if (!slot)
      for (auto& e : d.pend)
        if (!e.used) {
          slot = &e;
          break;
        }
    if (!slot)
      for (auto& e : d.pend)
        if (e.req) slot = &e;
    if (!slot) {
      dropped_++;
      return;
    }
    put(d, *slot, t, payload, false);
    d.statsDue = true;
  }
  /** Platz der Warteschlange füllen (t = gekürztes Topic; Längen geprüft). */
  void put(Dev& d, Pend& e, const char* t, const char* payload, bool req) {
    snprintf(e.t, sizeof e.t, "%s", t);
    snprintf(e.p, sizeof e.p, "%s", payload);
    if (!++d.cmdNum) d.cmdNum = 1;  // jeder neue Befehl eine neue Nummer (0 = keine)
    e.num = d.cmdNum;
    e.retain = false, e.used = true, e.req = req;
    e.sent = e.in = false;  // neuerer Wert: geht auch dann, wenn der ältere gerade unterwegs ist
    e.carried = 0, e.tries = 0;
    e.atMs = e.sentMs = now_;
  }

  // ---------- Diagnose in HA (am Funkgerät, Werte vom Gateway) ----------
  void publishStats(Dev& d) {
    d.statMs = now_;
    char t[128], js[320];
    snprintf(t, sizeof t, "sketchyard/%s/lora/%s", gw_, d.name);
    uint32_t all = d.rx + d.lost;
    float loss = all ? 100.0f * (float)d.lost / (float)all : 0.0f;
    int n = snprintf(js, sizeof js, "{\"rssi\":%d,\"snr\":%.1f,\"loss\":%.1f,\"restarts\":%lu,\"rejected\":%lu,\"received\":%lu", d.rssi, (double)d.snr, (double)loss,
                     (unsigned long)d.restarts, (unsigned long)d.rejected, (unsigned long)d.rx);
    size_t w = 0;
    for (auto& e : d.pend) w += e.used && !e.req;
    n += snprintf(js + n, sizeof js - n, ",\"waiting\":%u,\"repeated\":%lu,\"cmd_lost\":%lu", (unsigned)w, (unsigned long)d.repeated, (unsigned long)d.cmdLost);
    if (d.diag) n += snprintf(js + n, sizeof js - n, ",\"dev_rssi\":%d,\"dev_snr\":%.2f", d.devRssi, d.devSnr4 / 4.0);
    snprintf(js + n, sizeof js - n, "}");
    io_->publish(t, (const uint8_t*)js, strlen(js), false);
  }
  /** Text als JSON-String-Inhalt (ohne Anführungszeichen) schreiben; Rückgabe = geschriebene Zeichen. */
  static int jsonEsc(char* out, size_t cap, const char* s) {
    size_t o = 0;
    for (; *s && o + 2 < cap; s++) {
      unsigned char c = (unsigned char)*s;
      if (c < 0x20) continue;
      if (c == '"' || c == '\\') out[o++] = '\\';
      out[o++] = (char)c;
    }
    if (cap) out[o < cap ? o : cap - 1] = 0;
    return (int)o;
  }
  void publishDiscovery(Dev& d) {
    struct E {
      const char *key, *en, *de, *tpl, *unit, *cls, *sc, *icon;
    };
    static const E es[] = {
        {"rssi", "LoRa RSSI at gateway", "LoRa RSSI am Gateway", "{{ value_json.rssi }}", "dBm", "signal_strength", "measurement", nullptr},
        {"snr", "LoRa SNR at gateway", "LoRa SNR am Gateway", "{{ value_json.snr }}", "dB", nullptr, "measurement", "mdi:signal-variant"},
        {"loss", "LoRa packet loss", "LoRa Paketverlust", "{{ value_json.loss }}", "%", nullptr, "measurement", "mdi:package-variant-remove"},
        {"seen", "LoRa last seen", "LoRa zuletzt gesehen", "{{ now().isoformat() }}", nullptr, "timestamp", nullptr, nullptr},
        {"restarts", "LoRa restarts without counter", "LoRa Neustarts ohne Zählerstand", "{{ value_json.restarts }}", nullptr, nullptr, "total_increasing", "mdi:restart-alert"},
        {"rejected", "LoRa rejected packets", "LoRa verworfene Pakete", "{{ value_json.rejected }}", nullptr, nullptr, "total_increasing", "mdi:shield-alert-outline"},
        {"waiting", "LoRa commands waiting", "LoRa Befehl wartet", "{{ value_json.waiting | default(0) }}", nullptr, nullptr, "measurement", "mdi:timer-sand"},
        {"repeated", "LoRa repeated packets", "LoRa wiederholte Pakete", "{{ value_json.repeated | default(0) }}", nullptr, nullptr, "total_increasing", "mdi:repeat"},
        {"cmd_lost", "LoRa commands lost", "LoRa Befehle verloren", "{{ value_json.cmd_lost | default(0) }}", nullptr, nullptr, "total_increasing", "mdi:message-alert-outline"},
    };
    for (const E& e : es) {
      char t[160];
      snprintf(t, sizeof t, "%s/sensor/%s/lgw_%s/config", prefix_, d.haId, e.key);
      int n = snprintf(msg_, sizeof msg_,
                       "{\"name\":\"%s\",\"uniq_id\":\"%s_lgw_%s\",\"stat_t\":\"sketchyard/%s/lora/%s\",\"val_tpl\":\"%s\",\"ent_cat\":\"diagnostic\","
                       "\"avty_t\":\"sketchyard/%s/dev/avail\"",
                       de_ ? e.de : e.en, d.haId, e.key, gw_, d.name, e.tpl, gw_);
      if (e.unit) n += snprintf(msg_ + n, sizeof msg_ - n, ",\"unit_of_meas\":\"%s\"", e.unit);
      if (e.cls) n += snprintf(msg_ + n, sizeof msg_ - n, ",\"dev_cla\":\"%s\"", e.cls);
      if (e.sc) n += snprintf(msg_ + n, sizeof msg_ - n, ",\"stat_cla\":\"%s\"", e.sc);
      if (e.icon) n += snprintf(msg_ + n, sizeof msg_ - n, ",\"ic\":\"%s\"", e.icon);
      // Gerät mit eigenem Namen und am Gateway: Kommt diese Discovery vor der des Funkgeräts, legt HA das
      // Gerät sonst ohne Namen an (HA zeigt dann einen Ersatznamen, z. B. den Titel der MQTT-Integration).
      n += snprintf(msg_ + n, sizeof msg_ - n, ",\"dev\":{\"ids\":[\"%s\"],\"name\":\"", d.haId);
      n += jsonEsc(msg_ + n, sizeof msg_ - n, d.label);
      n += snprintf(msg_ + n, sizeof msg_ - n, "\"");
      if (*gwHa_) n += snprintf(msg_ + n, sizeof msg_ - n, ",\"via_device\":\"%s\"", gwHa_);
      n += snprintf(msg_ + n, sizeof msg_ - n, "}}");
      if ((size_t)n >= sizeof msg_) continue;  // zu lang: lieber keine als eine abgeschnittene Discovery
      io_->publish(t, (const uint8_t*)msg_, (size_t)n, true);
    }
  }
};

}  // namespace lora
}  // namespace sy
