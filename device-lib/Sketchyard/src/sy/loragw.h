// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// LoRa-Gateway ohne Funk und ohne Arduino (Host-Test test/loragw_test.cpp): Uplinks der Funkgeräte prüfen
// (Schlüssel, Epoche, Zähler – Zustand dauerhaft gespeichert), 1:1 an den Broker geben (Topics ausgeschrieben,
// HA-Discovery mit via_device am Gateway), Abos der Geräte am Broker, Befehle als Downlink im Empfangsfenster.
// Diagnose je Funkgerät (RSSI, SNR, Paketverlust, zuletzt gesehen …) als HA-Entitäten am Gerät.
// Protokoll: docs/lora-protocol.md, Rahmen: lorawire.h, Funk und Flash: loragw_radio.h.
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include "lorawire.h"

namespace sy {
namespace lora {

/** Eintrag der Geräteliste (vom Server erzeugt): Topic-Name des Geräts (SKETCHYARD_ID), Schlüssel (32 Hex), HA-Kennung. */
struct GwDevice {
  const char* name;
  const char* key;
  const char* haId;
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
template <size_t N, size_t RCAP = 4096>
class Gateway {
public:
  static constexpr size_t SUBS = 384, PEND = 6, PT = 96, PP = 128, HAID = 64;
  enum Rx : int8_t { RX_OK = 0, RX_NEW_EPOCH = 1, RX_FOREIGN = -1, RX_UNKNOWN = -2, RX_BAD = -3, RX_REPLAY = -4, RX_OLD_EPOCH = -5 };

  /** gw = Topic-Name des Gateways, gwHaId = seine HA-Kennung (via_device), prefix = Discovery-Präfix. */
  void begin(const GwDevice* devs, size_t n, const char* gw, const char* gwHaId, const char* prefix, GwIo* io, bool de = false) {
    io_ = io, gw_ = gw, gwHa_ = gwHaId, prefix_ = prefix, de_ = de;
    n_ = n < N ? n : N;
    for (size_t i = 0; i < n_; i++) {
      Dev& d = d_[i];  // nur einmal nach dem Start (kein großes Temporärobjekt auf dem Stack)
      d.name = devs[i].name;
      d.id = devId(devs[i].name);
      d.keyOk = hexKey(devs[i].key, d.key);
      if (devs[i].haId && *devs[i].haId)
        snprintf(d.haId, sizeof d.haId, "%s", devs[i].haId);
      else
        snprintf(d.haId, sizeof d.haId, "sketchyard_%s", devs[i].name);
      snprintf(d.avail, sizeof d.avail, "sketchyard/%s/dev/avail", d.name);
    }
    reply_ = -1;
  }
  size_t count() const { return n_; }
  const char* name(size_t i) const { return d_[i].name; }
  uint32_t id(size_t i) const { return d_[i].id; }
  bool keyOk(size_t i) const { return d_[i].keyOk; }

  /** Gespeicherten Zustand laden (vor dem ersten receive): Epochen-Wächter, letzter Zähler, Abos. */
  void restore(size_t i, const UpGuard::State* g, uint32_t epoch, uint32_t ctr, uint32_t downEpoch, const char* subs, size_t subsLen) {
    Dev& d = d_[i];
    if (g) d.guard.restore(*g);
    if (g && epoch == d.guard.epoch()) {  // Zähler und Downlink-Epoche gehören nur zur selben Geräte-Epoche
      d.guard.raise(ctr);
      d.downEpoch = downEpoch;
    }
    if (subs && subsLen <= SUBS) {
      memcpy(d.subs, subs, subsLen);
      d.subsLen = subsLen;
    }
  }

  // ---------- Uplink ----------

  /** Rahmen vom Funk. rssi/snr des Empfangs, now = ms. Weiterleiten am Broker passiert hier. */
  Rx receive(const uint8_t* frame, size_t len, int16_t rssi, float snr, uint32_t now) {
    reply_ = -1;
    uint32_t dev, epoch, ctr;
    uint8_t dir;
    if (!peek(frame, len, dev, epoch, ctr, dir) || dir != Up) {
      foreign_++;
      return RX_FOREIGN;
    }
    int i = find(dev);
    if (i < 0) {
      foreign_++;
      return RX_UNKNOWN;
    }
    Dev& d = d_[i];
    int pl = d.keyOk ? open(d.key, frame, len, plain_) : -1;
    if (pl < 0) {
      d.rejected++;
      return RX_BAD;
    }
    uint32_t prevEpoch = d.guard.epoch(), prevLast = d.guard.last();
    bool prevSeen = d.guard.seen();
    UpGuard::Result g = d.guard.accept(epoch, ctr);
    if (g == UpGuard::REPLAY || g == UpGuard::OLD_EPOCH) {
      d.rejected++;
      return g == UpGuard::REPLAY ? RX_REPLAY : RX_OLD_EPOCH;
    }
    // Zustand sichern, bevor etwas gesendet wird: nach einem Neustart des Gateways darf derselbe Zähler
    // nie wieder angenommen werden (sonst zweiter Downlink mit derselben Nonce). Neue Geräte-Epoche oder
    // keine gespeicherte Downlink-Epoche (Gateway gelöscht/getauscht) → neue Downlink-Epoche.
    if (g == UpGuard::NEW_EPOCH || !d.downEpoch) {
      uint32_t e;
      do e = io_->random32();
      while (!e || e == d.downEpoch);
      d.downEpoch = e;
    }
    bool saved = (g != UpGuard::NEW_EPOCH || io_->saveGuard(d.id, d.guard.state())) && io_->saveCounter(d.id, epoch, ctr, d.downEpoch);
    if (!saved) saveErr_++;
    if (g == UpGuard::NEW_EPOCH && prevSeen) d.restarts++;
    d.rx++;
    d.rssi = rssi, d.snr = snr, d.seenMs = now;
    // Lücke im Zähler = verlorene Pakete (nicht nach HELLO: Neustart springt bis zu 64 weiter)
    uint32_t gap = g == UpGuard::OK && prevSeen && epoch == prevEpoch && ctr > prevLast + 1 ? ctr - prevLast - 1 : 0;
    bool hello = false, subsChanged = false;
    Reader r(plain_, (size_t)pl);
    uint8_t t, l;
    const uint8_t* p;
    while (r.next(t, p, l)) {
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
        for (auto& e : d.pend) e.used = false;
        size_t a = strnlen((const char*)p, l);
        snprintf(d.lib, sizeof d.lib, "%.*s", (int)a, (const char*)p);
        snprintf(d.fw, sizeof d.fw, "%.*s", a < l ? (int)(l - a - 1) : 0, a < l ? (const char*)p + a + 1 : "");
      } else if (t == DIAG && l >= 4) {
        d.devRssi = (int8_t)p[0], d.devSnr4 = (int8_t)p[1], d.devAir = (uint16_t)(p[2] | (p[3] << 8)), d.diag = true;
      }
    }
    if (!hello) d.lost += gap;
    if (subsChanged && !io_->saveSubs(d.id, d.subs, d.subsLen)) saveErr_++;
    if (!d.online) {
      d.online = true;
      io_->publish(d.avail, (const uint8_t*)"online", 6, true);
    }
    publishStats(d);
    if (saved) reply_ = i, replyCtr_ = ctr;
    return g == UpGuard::NEW_EPOCH ? RX_NEW_EPOCH : RX_OK;
  }

  // ---------- Downlink ----------

  /** Wartende Befehle für das Gerät des letzten Uplinks: Rahmenlänge oder 0 (nichts / nicht erlaubt). */
  size_t stageReply() {
    staged_ = 0;
    if (reply_ < 0) return 0;
    Dev& d = d_[reply_];
    Writer w(out_, MAX_PLAIN);
    for (auto& e : d.pend)
      if (e.used) w.pub(e.t, e.p, e.retain);  // passt einer nicht mehr, bleibt er für den nächsten Uplink
    staged_ = w.len();
    if (!staged_) reply_ = -1;  // nur direkt nach dem Uplink
    return staged_ ? HDR + staged_ + TAG : 0;
  }
  /** Versiegeln (Zähler = beantworteter Uplink) und die gesendeten Befehle austragen. Länge oder 0. */
  size_t sealReply(uint8_t* frame) {
    if (reply_ < 0 || !staged_) return 0;
    Dev& d = d_[reply_];
    size_t used = 0;
    for (auto& e : d.pend)  // dieselbe Reihenfolge wie stageReply
      if (e.used) {
        size_t l = 2 + 1 + strlen(e.t) + 1 + strlen(e.p);
        if (used + l > staged_) continue;
        used += l;
        e.used = false;
      }
    size_t n = sealDown(d.key, d.id, d.downEpoch, d.guard.epoch(), replyCtr_, out_, staged_, frame);
    reply_ = -1, staged_ = 0;
    d.down++;
    return n;
  }
  /** Antwort fällt aus (Sendezeit, Fenster zu kurz) – Befehle warten auf den nächsten Uplink. */
  void skipReply() { reply_ = -1, staged_ = 0, skipped_++; }

  // ---------- Broker ----------

  /** Nach jedem (Neu-)Verbinden mit dem Broker: Abos der Geräte, Discovery der Diagnose. */
  void connected() {
    for (size_t i = 0; i < n_; i++) {
      Dev& d = d_[i];
      for (size_t o = 0; o < d.subsLen; o += strlen(d.subs + o) + 1) io_->subscribe(d.subs + o);
      publishDiscovery(d);
    }
  }
  /** Nachricht vom Broker: für jedes Gerät, das das Topic abonniert hat, als Befehl vormerken. true = gehört einem Gerät. */
  bool message(const char* topic, const char* payload) {
    bool any = false;
    for (size_t i = 0; i < n_; i++) {
      Dev& d = d_[i];
      for (size_t o = 0; o < d.subsLen; o += strlen(d.subs + o) + 1)
        if (topicMatch(d.subs + o, topic)) {
          queue(d, topic, payload);
          any = true;
          break;
        }
    }
    return any;
  }

  /** Regelmäßig: Geräte ohne Uplink seit offlineMs → offline. */
  void loop(uint32_t now, uint32_t offlineMs) {
    for (size_t i = 0; i < n_; i++) {
      Dev& d = d_[i];
      // vorzeichenbehaftet: seenMs darf nie „in der Zukunft“ liegen und dadurch sofort offline schalten
      if (d.online && (int32_t)(now - d.seenMs) > (int32_t)offlineMs) {
        d.online = false;
        io_->publish(d.avail, (const uint8_t*)"offline", 7, true);
      }
    }
  }

  // ---------- Diagnose ----------
  uint32_t foreign() const { return foreign_; }
  uint32_t saveErrors() const { return saveErr_; }
  uint32_t skipped() const { return skipped_; }
  uint32_t dropped() const { return dropped_; }
  uint32_t rejected(size_t i) const { return d_[i].rejected; }
  uint32_t received(size_t i) const { return d_[i].rx; }
  uint32_t lost(size_t i) const { return d_[i].lost; }
  uint32_t restarts(size_t i) const { return d_[i].restarts; }
  uint32_t downlinks(size_t i) const { return d_[i].down; }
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
    bool retain, used;
  };
  struct Dev {
    const char* name = "";
    uint32_t id = 0;
    uint8_t key[16] = {};
    bool keyOk = false, online = false, diag = false;
    char haId[HAID] = "";
    char avail[96] = "";
    UpGuard guard;
    uint32_t downEpoch = 0;  // eigene Epoche für Downlinks an dieses Gerät (0 = noch keine)
    Reassembly<RCAP> frags;
    char subs[SUBS];
    size_t subsLen = 0;
    Pend pend[PEND] = {};
    int16_t rssi = 0;
    float snr = 0;
    int8_t devRssi = 0, devSnr4 = 0;
    uint16_t devAir = 0;
    uint32_t seenMs = 0, rx = 0, lost = 0, restarts = 0, rejected = 0, hellos = 0, down = 0;
    char lib[16] = "", fw[24] = "";
  };
  Dev d_[N];
  size_t n_ = 0;
  GwIo* io_ = nullptr;
  const char* gw_ = "";
  const char* gwHa_ = "";
  const char* prefix_ = "homeassistant";
  bool de_ = false;
  int reply_ = -1;
  uint32_t replyCtr_ = 0, foreign_ = 0, saveErr_ = 0, skipped_ = 0, dropped_ = 0;
  size_t staged_ = 0;
  uint8_t plain_[MAX_PLAIN];
  uint8_t out_[MAX_PLAIN];
  char topic_[192];
  char msg_[RCAP + HAID + 32];

  int find(uint32_t dev) const {
    for (size_t i = 0; i < n_; i++)
      if (d_[i].id == dev) return (int)i;
    return -1;
  }

  /** PUB-Daten (flags ‖ Topic ‖ 0 ‖ Payload) an den Broker. */
  void deliver(Dev& d, const uint8_t* p, size_t l) {
    if (l < 2) return;
    const uint8_t* z = (const uint8_t*)memchr(p + 1, 0, l - 1);
    if (!z) return;
    bool retain = p[0] & 1;
    expand((const char*)(p + 1), d.name, prefix_, topic_, sizeof topic_);
    const uint8_t* pay = z + 1;
    size_t plen = (size_t)(p + l - pay);
    if (isConfig(topic_)) {
      // HA-Discovery: Gerät hängt in HA „über“ dem Gateway (via_device), Kennung merken für die Diagnose
      size_t n = withVia(d, pay, plen);
      if (n) {
        io_->publish(topic_, (const uint8_t*)msg_, n, retain);
        return;
      }
    }
    io_->publish(topic_, pay, plen, retain);
  }
  bool isConfig(const char* t) const {
    size_t np = strlen(prefix_), tl = strlen(t);
    return !strncmp(t, prefix_, np) && t[np] == '/' && tl > 7 && !strcmp(t + tl - 7, "/config");
  }
  /** Discovery-JSON mit "via_device" in msg_ (Länge) – 0 = unverändert lassen. */
  size_t withVia(Dev& d, const uint8_t* pay, size_t plen) {
    if (plen >= sizeof msg_ - HAID - 32) return 0;
    memcpy(msg_, pay, plen);
    msg_[plen] = 0;
    const char* dv = strstr(msg_, "\"device\":{");
    size_t key = 10;
    if (!dv) dv = strstr(msg_, "\"dev\":{"), key = 7;
    if (!dv) return 0;
    const char* ids = strstr(dv, "\"identifiers\":[\"");
    size_t il = 16;
    if (!ids) ids = strstr(dv, "\"ids\":[\""), il = 8;
    if (ids) {
      const char* e = strchr(ids + il, '"');
      if (e && (size_t)(e - ids - il) < sizeof d.haId) snprintf(d.haId, sizeof d.haId, "%.*s", (int)(e - ids - il), ids + il);
    }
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

  /** Befehl vormerken: gleiches Topic ersetzt, sonst freier Platz; zu groß für einen Rahmen → verworfen. */
  void queue(Dev& d, const char* topic, const char* payload) {
    char t[PT];
    shorten(topic, d.name, prefix_, t, sizeof t);
    size_t tl = strlen(t), pl = strlen(payload);
    if (tl + 1 >= PT || pl >= PP || 2 + 1 + tl + 1 + pl > MAX_PLAIN) {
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
    if (!slot) {
      dropped_++;
      return;
    }
    memcpy(slot->t, t, tl + 1);
    memcpy(slot->p, payload, pl + 1);
    slot->retain = false, slot->used = true;
  }

  // ---------- Diagnose in HA (am Funkgerät, Werte vom Gateway) ----------
  void publishStats(Dev& d) {
    char t[128], js[256];
    snprintf(t, sizeof t, "sketchyard/%s/lora/%s", gw_, d.name);
    uint32_t all = d.rx + d.lost;
    float loss = all ? 100.0f * (float)d.lost / (float)all : 0.0f;
    int n = snprintf(js, sizeof js, "{\"rssi\":%d,\"snr\":%.1f,\"loss\":%.1f,\"restarts\":%lu,\"rejected\":%lu,\"received\":%lu", d.rssi, (double)d.snr, (double)loss,
                     (unsigned long)d.restarts, (unsigned long)d.rejected, (unsigned long)d.rx);
    if (d.diag) n += snprintf(js + n, sizeof js - n, ",\"dev_rssi\":%d,\"dev_snr\":%.2f", d.devRssi, d.devSnr4 / 4.0);
    snprintf(js + n, sizeof js - n, "}");
    io_->publish(t, (const uint8_t*)js, strlen(js), false);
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
      n += snprintf(msg_ + n, sizeof msg_ - n, ",\"dev\":{\"ids\":[\"%s\"]}}", d.haId);
      io_->publish(t, (const uint8_t*)msg_, (size_t)n, true);
    }
  }
};

}  // namespace lora
}  // namespace sy
