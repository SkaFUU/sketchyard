// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
// Host-Test A31 (sy/loragw.h + sy/loracore.h): Netzschlüssel, Geräte lernen (abgeleiteter Schlüssel), Name per
// HELLO, HELLO_REQ, falscher Schlüssel, Name passt nicht, devId des Gateways, Plätze voll, N = 0, Mitschnitt
// nach dem Vergessen (REPLAY/OLD_EPOCH belegen keinen Platz), Sperren/Entsperren (Nonce, HMAC, 60 s ohne neue
// Nonce), Vergessen (Wächter bleibt), Neustart des Gateways (gespeicherter Zustand), Schreibzugriffe nicht je Paket.
//   g++ -std=gnu++17 -Wall -Wextra -I../src loranet_test.cpp -o /tmp/loranet_test && /tmp/loranet_test
#include <stdio.h>
#include <map>
#include <string>
#include <vector>
#include "sy/loracore.h"
#include "sy/loragw.h"

static int fails = 0, checks = 0;
#define CHECK(c)                                            \
  do {                                                      \
    checks++;                                               \
    if (!(c)) {                                             \
      fails++;                                              \
      printf("FEHLER %s:%d: %s\n", __FILE__, __LINE__, #c); \
    }                                                       \
  } while (0)

namespace L = sy::lora;
using Core = L::Core<4096>;
using Gw = L::Gateway<1, 4096, 2>;

static const char* KEY_T = "000102030405060708090a0b0c0d0e0f";
static const char* NETKEY = "8f1e2d3c4b5a69788796a5b4c3d2e1f0";  // Testwert, kein echter Schlüssel
static uint8_t master[16];

struct Pub {
  std::string topic, payload;
  bool retain;
};
struct Io : L::GwIo {
  std::vector<Pub> pubs;
  std::vector<std::string> subs;
  std::map<uint32_t, L::UpGuard::State> guards;
  struct Ctr {
    uint32_t epoch, ctr, down;
  };
  std::map<uint32_t, Ctr> ctrs;
  std::map<uint32_t, std::string> subStore, dyn;
  std::vector<uint32_t> dynList, blocks;
  int dynWrites = 0, listWrites = 0, blockWrites = 0;
  uint32_t rng = 0x2468ace1u;
  uint32_t random32() override {
    rng ^= rng << 13, rng ^= rng >> 17, rng ^= rng << 5;
    return rng;
  }
  bool publish(const char* t, const uint8_t* p, size_t l, bool r) override {
    pubs.push_back({t, std::string((const char*)p, l), r});
    return true;
  }
  bool subscribe(const char* t) override {
    subs.push_back(t);
    return true;
  }
  bool saveGuard(uint32_t d, const L::UpGuard::State& s) override {
    guards[d] = s;
    return true;
  }
  bool saveCounter(uint32_t d, uint32_t e, uint32_t c, uint32_t down) override {
    ctrs[d] = {e, c, down};
    return true;
  }
  bool saveSubs(uint32_t d, const char* b, size_t l) override {
    if (l)
      subStore[d] = std::string(b, l);
    else
      subStore.erase(d);
    return true;
  }
  bool loadGuard(uint32_t d, L::UpGuard::State& s) override {
    auto it = guards.find(d);
    if (it == guards.end()) return false;
    s = it->second;
    return true;
  }
  bool loadCounter(uint32_t d, uint32_t& e, uint32_t& c, uint32_t& down) override {
    auto it = ctrs.find(d);
    if (it == ctrs.end()) return false;
    e = it->second.epoch, c = it->second.ctr, down = it->second.down;
    return true;
  }
  bool saveDyn(uint32_t d, const char* r, size_t l) override {
    dynWrites++;
    if (l)
      dyn[d] = std::string(r, l);
    else
      dyn.erase(d);
    return true;
  }
  bool saveDynList(const uint32_t* ids, size_t n) override {
    listWrites++;
    dynList.assign(ids, ids + n);
    return true;
  }
  bool saveBlocks(const uint32_t* ids, size_t n) override {
    blockWrites++;
    blocks.assign(ids, ids + n);
    return true;
  }
  const Pub* find(const std::string& t) const {
    for (auto it = pubs.rbegin(); it != pubs.rend(); ++it)
      if (it->topic == t) return &*it;
    return nullptr;
  }
  int writes() const { return dynWrites + listWrites + blockWrites; }
};

static const L::GwDevice DEVS[] = {{"tracker", KEY_T, "sketchyard_tracker"}};
static bool saveTrue(uint32_t, void*) { return true; }
static void onMsg(const char*, const char*, void*) {}
static uint32_t now = 1000;

/** Gerät mit abgeleitetem Schlüssel. */
static void devBegin(Core& c, const char* name, uint32_t epoch, const uint8_t* m = master) {
  uint8_t k[16];
  L::kdf(m, L::devId(name), k);
  c.begin(name, "homeassistant", k);
  c.setCounters(epoch, 1, 0, saveTrue, saveTrue, nullptr);
}
/** Ein Uplink des Geräts, Antwort des Gateways zurück ans Gerät. Ergebnis des Gateways. */
static Gw::Rx exchange(Gw& g, Core& c, std::vector<uint8_t>* rec = nullptr) {
  uint8_t f[L::MAX_FRAME], dn[L::MAX_FRAME];
  size_t n;
  if (c.retryDue()) {  // unbestätigter Rahmen (z. B. gesperrt): erst die Wiederholung
    c.retried();
    n = c.retryLen();
    memcpy(f, c.retryFrame(), n);
  } else {
    if (!c.stage()) return (Gw::Rx)99;
    n = c.seal(f);
  }
  if (rec) rec->assign(f, f + n);
  Gw::Rx r = g.receive(f, n, -70, 8.0f, now);
  if (g.stageReply()) {
    size_t dl = g.sealReply(dn);
    g.replyDone(true);
    c.receive(dn, dl, onMsg, nullptr);
  }
  c.windowClosed();
  return r;
}
static Gw::Rx raw(Gw& g, const std::vector<uint8_t>& f) { return g.receive(f.data(), f.size(), -70, 8.0f, now); }
static bool hasEvent(Gw& g, Gw::Ev want, uint32_t dev = 0) {
  Gw::Ev e;
  uint32_t d;
  bool found = false;
  while (g.takeEvent(e, d))
    if (e == want && (!dev || d == dev)) found = true;
  return found;
}
static std::string hex(const uint8_t* p, size_t n) {
  std::string s;
  char b[3];
  for (size_t i = 0; i < n; i++) snprintf(b, sizeof b, "%02x", p[i]), s += b;
  return s;
}
static std::string idHex(uint32_t id) {
  char b[9];
  snprintf(b, sizeof b, "%08x", (unsigned)id);
  return b;
}
static std::string nonceOf(Io& io) {
  const Pub* p = io.find("sketchyard/gateway/lora/unblock/nonce");
  return p ? p->payload : "";
}
static std::string unblockPayload(uint32_t id, const std::string& nonceHex, const uint8_t* m = master) {
  uint8_t n[16], mac[32];
  for (int i = 0; i < 16; i++) n[i] = (uint8_t)strtoul(nonceHex.substr(2 * i, 2).c_str(), nullptr, 16);
  L::unblockMac(m, id, n, mac);
  return idHex(id) + nonceHex + hex(mac, 32);
}
static int slotOf(Gw& g, uint32_t id) {
  for (size_t i = 0; i < g.slots(); i++)
    if (g.used(i) && g.id(i) == id) return (int)i;
  return -1;
}
static size_t usedLearned(Gw& g) {
  size_t c = 0;
  for (size_t i = 0; i < g.slots(); i++) c += g.learned(i);
  return c;
}

int main() {
  L::hexKey(NETKEY, master);
  const uint32_t S1 = L::devId("sensor1"), S2 = L::devId("sensor2"), S3 = L::devId("sensor3"), T = L::devId("tracker");

  Io io;
  static Gw gw;
  gw.begin(DEVS, 1, "gateway", "sketchyard_gateway", "homeassistant", &io, false, NETKEY);
  CHECK(gw.netKeyOk() && !gw.netKeyBad() && gw.slots() == 3 && gw.count() == 1);
  gw.connected();
  gw.loop(now, 1800000);
  // Steuer-Topics abonniert, Sperrliste leer, Nonce da (32 Hex)
  int ctl = 0;
  for (auto& s : io.subs) ctl += s.rfind("sketchyard/gateway/lora/", 0) == 0;
  CHECK(ctl == 3);
  CHECK(io.find("sketchyard/gateway/lora/blocked") && io.find("sketchyard/gateway/lora/blocked")->payload == "[]" && io.find("sketchyard/gateway/lora/blocked")->retain);
  std::string n0 = nonceOf(io);
  CHECK(n0.size() == 32);

  // ---------- 1. Lernen: ohne Namen (HELLO mit 2 Feldern) → Platz, aber nichts an den Broker, HELLO_REQ ----------
  static Core s1;
  devBegin(s1, "sensor1", 0x11110001u);
  s1.hello("0.17.0", "1.0.0", now);  // ohne Namen (z. B. alte Firmware-Konfiguration)
  s1.subscribe("sketchyard/sensor1/ha/+/c/#", now);
  s1.publish("sketchyard/sensor1/ha/t/state", (const uint8_t*)"21.5", 4, false, now);
  size_t pubsBefore = io.pubs.size();
  CHECK(exchange(gw, s1) == Gw::RX_NEW_EPOCH);
  int i1 = slotOf(gw, S1);
  CHECK(i1 >= 1 && gw.learned(i1) && !gw.bound(i1));
  CHECK(gw.lastDevice() == -1 && !gw.heard(i1) && gw.ageS(i1, now) == 0xFFFFFFFFu);  // ohne Namen: nicht anzeigen
  CHECK(io.pubs.size() == pubsBefore);  // nichts an den Broker, keine Abos
  CHECK(io.dyn.empty() && io.dynList.empty());
  CHECK(s1.takeHelloReq() && !s1.takeHelloReq());  // Gerät hat HELLO_REQ bekommen (einmal)
  CHECK(io.guards.count(S1));                      // Replay-Wächter wie bisher (neue Epoche)
  // Gerät meldet HELLO mit Namen + Abos neu (wie LoraLink nach takeHelloReq)
  s1.hello("0.17.0", "1.0.0", now, "sensor1", "Sensor Stall", "");
  s1.subscribe("sketchyard/sensor1/ha/+/c/#", now);
  s1.publish("sketchyard/sensor1/ha/t/state", (const uint8_t*)"21.6", 4, false, now);
  CHECK(exchange(gw, s1) == Gw::RX_OK);
  CHECK(gw.bound(i1) && !strcmp(gw.name(i1), "sensor1") && !strcmp(gw.label(i1), "Sensor Stall") && !strcmp(gw.haId(i1), "sketchyard_sensor1"));
  CHECK(gw.lastDevice() == i1 && gw.heard(i1) && gw.rssi(i1) < 0 && gw.ageS(i1, now + 5500) == 5);
  CHECK(!gw.heard(0) && gw.rssi(0) == 0 && gw.ageS(0, now) == 0xFFFFFFFFu);  // Listengerät noch nie gehört
  CHECK(hasEvent(gw, Gw::EV_LEARNED, S1));
  CHECK(io.dyn.count(S1) && io.dyn[S1] == std::string("sensor1\0Sensor Stall\0sketchyard_sensor1", 39));
  CHECK(io.dynList.size() == 1 && io.dynList[0] == S1);
  CHECK(io.find("sketchyard/sensor1/ha/t/state") && io.find("sketchyard/sensor1/ha/t/state")->payload == "21.6");
  CHECK(io.find("sketchyard/sensor1/dev/avail") && io.find("sketchyard/sensor1/dev/avail")->payload == "online");
  const Pub* dz = io.find("homeassistant/sensor/sketchyard_sensor1/lgw_rssi/config");
  CHECK(dz && dz->payload.find("\"via_device\":\"sketchyard_gateway\"") != std::string::npos && dz->payload.find("Sensor Stall") != std::string::npos);
  CHECK(io.subs.back() == "sketchyard/sensor1/ha/+/c/#");
  CHECK(!s1.takeHelloReq());  // gebunden: kein HELLO_REQ mehr
  CHECK(gw.message("sketchyard/sensor1/ha/licht/c/set", "ON", now) && gw.pending(i1) == 1);

  // ---------- 2. Schreibzugriffe nur beim Lernen/Sperren/Entsperren/Vergessen, nie je Paket ----------
  int w0 = io.writes();
  for (int k = 0; k < 20; k++) {
    s1.publish("sketchyard/sensor1/ha/t/state", (const uint8_t*)"22", 2, false, now);
    CHECK(exchange(gw, s1) == Gw::RX_OK);
  }
  s1.hello("0.17.0", "1.0.0", now, "sensor1", "Sensor Stall", "");  // gleiches HELLO: nichts gespeichert
  CHECK(exchange(gw, s1) == Gw::RX_OK);
  CHECK(io.writes() == w0);
  s1.hello("0.17.0", "1.0.1", now, "sensor1", "Stall", "");  // Anzeigename geändert: einmal gespeichert
  CHECK(exchange(gw, s1) == Gw::RX_OK);
  CHECK(io.dynWrites == 1 + 1 && hasEvent(gw, Gw::EV_RENAMED, S1) && !strcmp(gw.haId(i1), "sketchyard_sensor1"));
  s1.hello("0.17.0", "1.0.1", now, "sensor1", "Stall", "sketchyard_sensor1");  // eigene Kennung ausdrücklich = leer
  CHECK(exchange(gw, s1) == Gw::RX_OK && io.dynWrites == 2);
  // M1: eigene HA-Kennung frei wählen geht nicht (Namensraum sketchyard_<Name>); gebunden bleibt gebunden
  s1.hello("0.17.0", "1.0.1", now, "sensor1", "Stall", "stall_sensor");
  CHECK(exchange(gw, s1) == Gw::RX_OK && hasEvent(gw, Gw::EV_HELLO_BAD, S1) && gw.bound(i1) && !strcmp(gw.haId(i1), "sketchyard_sensor1") && io.dynWrites == 2);

  // ---------- 3. Falscher Schlüssel (anderer Hauptschlüssel) → kein Platz ----------
  uint8_t other[16];
  L::hexKey("ffeeddccbbaa99887766554433221100", other);
  static Core ev;
  devBegin(ev, "sensor2", 0x22220001u, other);
  ev.hello("0.17.0", "1.0.0", now, "sensor2", "", "");
  uint32_t f0 = gw.foreign();
  CHECK(exchange(gw, ev) == Gw::RX_UNKNOWN && gw.foreign() == f0 + 1 && slotOf(gw, S2) < 0 && usedLearned(gw) == 1);

  // ---------- 4. HELLO-Name passt nicht zur devId → nicht gebunden, nichts an den Broker ----------
  static Core s2;
  devBegin(s2, "sensor2", 0x22220002u);
  s2.hello("0.17.0", "1.0.0", now, "sensor3", "", "");  // fremder Name mit eigenem Schlüssel
  s2.publish("sketchyard/sensor3/ha/t/state", (const uint8_t*)"1", 1, false, now);
  pubsBefore = io.pubs.size();
  CHECK(exchange(gw, s2) == Gw::RX_NEW_EPOCH);
  int i2 = slotOf(gw, S2);
  CHECK(i2 >= 0 && !gw.bound(i2) && hasEvent(gw, Gw::EV_HELLO_BAD, S2) && io.pubs.size() == pubsBefore && !io.dyn.count(S2));
  CHECK(s2.takeHelloReq());
  // M1: gültiger Schlüssel, fremde HA-Kennung (Gerät eines anderen Netzes) → abgelehnt; dessen Discovery
  // schreiben oder löschen geht nicht
  static const char* KF = "homeassistant/sensor/sketchyard_kesselfuehler/t/config";
  s2.hello("0.17.0", "1.0.0", now, "sensor2", "", "sketchyard_kesselfuehler");
  s2.publish(KF, (const uint8_t*)"{\"ids\":[\"sketchyard_kesselfuehler\"]}", 37, true, now);
  CHECK(exchange(gw, s2) == Gw::RX_OK && !gw.bound(i2) && hasEvent(gw, Gw::EV_HELLO_BAD, S2) && io.pubs.size() == pubsBefore);
  // L1: drittes abgelehntes HELLO (Steuerzeichen im Anzeigenamen) → Platz frei, nichts an den Broker
  s2.hello("0.17.0", "1.0.0", now, "sensor2", "Bad \x01", "");
  CHECK(exchange(gw, s2) == Gw::RX_OK && slotOf(gw, S2) < 0 && hasEvent(gw, Gw::EV_UNBOUND_FREED, S2) && usedLearned(gw) == 1);
  CHECK(io.pubs.size() == pubsBefore && !io.dyn.count(S2) && io.guards.count(S2));
  // gültiges HELLO: wieder gelernt (Wächter aus dem Flash, Zähler läuft weiter) und gebunden
  // Das Gerät wiederholt zuerst seinen unbestätigten Rahmen: jedes Mal REPLAY, belegt keinen Platz
  s2.hello("0.17.0", "1.0.0", now, "sensor2", "", "");
  Gw::Rx rx2 = exchange(gw, s2);
  int reps = 0;
  for (; rx2 == Gw::RX_REPLAY && reps < 8; reps++) {
    CHECK(slotOf(gw, S2) < 0);
    rx2 = exchange(gw, s2);
  }
  CHECK(reps >= 1 && rx2 == Gw::RX_OK);
  i2 = slotOf(gw, S2);
  CHECK(i2 >= 0 && gw.bound(i2) && !strcmp(gw.haId(i2), "sketchyard_sensor2"));
  // gebunden: fremde Kennung im HELLO abgelehnt (bleibt gebunden, nichts gespeichert), fremde Discovery
  // schreiben und löschen verworfen
  int dw = io.dynWrites;
  s2.hello("0.17.0", "1.0.0", now, "sensor2", "", "sketchyard_kesselfuehler");
  s2.publish(KF, (const uint8_t*)"{\"ids\":[\"sketchyard_kesselfuehler\"]}", 37, true, now);
  s2.publish(KF, (const uint8_t*)"", 0, true, now);
  for (int k = 0; k < 4 && exchange(gw, s2) != (Gw::Rx)99; k++) {}
  CHECK(hasEvent(gw, Gw::EV_HELLO_BAD, S2) && gw.bound(i2) && !strcmp(gw.haId(i2), "sketchyard_sensor2") && io.dynWrites == dw);
  CHECK(!io.find(KF) && gw.rejected(i2) >= 2);
  for (auto& p : io.pubs) CHECK(p.topic.find("kesselfuehler") == std::string::npos);

  // ---------- 5. devId des Gateways → nie lernen ----------
  static Core fake;
  devBegin(fake, "gateway", 0x33330001u);
  fake.hello("0.17.0", "1.0.0", now, "gateway", "", "");
  CHECK(exchange(gw, fake) == Gw::RX_UNKNOWN && slotOf(gw, L::devId("gateway")) < 0);

  // ---------- 6. Plätze voll ----------
  static Core s3;
  devBegin(s3, "sensor3", 0x44440001u);
  s3.hello("0.17.0", "1.0.0", now, "sensor3", "", "");
  uint32_t full0 = gw.full();
  CHECK(exchange(gw, s3) == Gw::RX_FULL && gw.full() == full0 + 1 && hasEvent(gw, Gw::EV_FULL, S3) && slotOf(gw, S3) < 0);

  // ---------- 7. Vergessen: Platz frei, Wächter bleibt; Liste nicht vergessbar ----------
  std::vector<uint8_t> oldS2;  // Mitschnitt von sensor2 (Epoche 0x22220002)
  s2.publish("sketchyard/sensor2/ha/t/state", (const uint8_t*)"5", 1, false, now);
  CHECK(exchange(gw, s2, &oldS2) == Gw::RX_OK);
  w0 = io.writes();
  CHECK(gw.message("sketchyard/gateway/lora/forget/set", idHex(S2).c_str(), now));
  CHECK(hasEvent(gw, Gw::EV_FORGOTTEN, S2) && slotOf(gw, S2) < 0 && !io.dyn.count(S2) && io.dynList.size() == 1);
  CHECK(io.guards.count(S2) && io.ctrs.count(S2));  // Replay-Wächter bleibt
  CHECK(io.writes() == w0 + 2);
  gw.loop(now, 1800000);
  CHECK(io.find("sketchyard/sensor2/dev/avail")->payload == "offline");
  // Mitschnitt nach dem Vergessen: REPLAY, belegt keinen Platz
  CHECK(raw(gw, oldS2) == Gw::RX_REPLAY && slotOf(gw, S2) < 0 && usedLearned(gw) == 1);
  // ältere Epoche: OLD_EPOCH, belegt keinen Platz
  {
    static Core s2b;
    devBegin(s2b, "sensor2", 0x22220003u);  // Neustart mit neuer Epoche, dann vergessen, dann Mitschnitt der alten
    s2b.hello("0.17.0", "1.0.0", now, "sensor2", "", "");
    CHECK(exchange(gw, s2b) == Gw::RX_NEW_EPOCH && slotOf(gw, S2) >= 0);
    CHECK(gw.message("sketchyard/gateway/lora/forget/set", idHex(S2).c_str(), now) && slotOf(gw, S2) < 0);
    CHECK(raw(gw, oldS2) == Gw::RX_OLD_EPOCH && slotOf(gw, S2) < 0);
  }
  CHECK(gw.message("sketchyard/gateway/lora/forget/set", idHex(T).c_str(), now) && hasEvent(gw, Gw::EV_FORGET_LIST, T) && slotOf(gw, T) == 0);
  CHECK(gw.message("sketchyard/gateway/lora/forget/set", "deadbeef", now) && hasEvent(gw, Gw::EV_FORGET_UNKNOWN, 0xdeadbeefu));
  CHECK(gw.message("sketchyard/gateway/lora/forget/set", "DEADBEEF", now) && hasEvent(gw, Gw::EV_BAD_PAYLOAD));
  // L1: ungebundener Platz (HELLO ohne Namen) – HELLO_REQ höchstens alle 2 min, nach 10 min frei
  s3.hello("0.17.0", "1.0.0", now);
  CHECK(exchange(gw, s3) == Gw::RX_NEW_EPOCH && slotOf(gw, S3) >= 0 && !gw.bound(slotOf(gw, S3)) && s3.takeHelloReq());
  now += 60000;
  s3.publish("sketchyard/sensor3/ha/t/state", (const uint8_t*)"1", 1, false, now);
  CHECK(exchange(gw, s3) == Gw::RX_OK && !s3.takeHelloReq());  // nach 1 min: keine Rückfrage
  now += 60000;
  s3.publish("sketchyard/sensor3/ha/t/state", (const uint8_t*)"2", 1, false, now);
  CHECK(exchange(gw, s3) == Gw::RX_OK && s3.takeHelloReq());  // nach 2 min: wieder
  gw.loop(now, 1800000);
  CHECK(slotOf(gw, S3) >= 0);
  now += Gw::BIND_MS;
  gw.loop(now, 1800000);
  CHECK(slotOf(gw, S3) < 0 && hasEvent(gw, Gw::EV_UNBOUND_FREED, S3) && !io.dyn.count(S3));
  // meldet sich das Gerät richtig: gelernt
  s3.hello("0.17.0", "1.0.0", now, "sensor3", "", "");
  CHECK(exchange(gw, s3) == Gw::RX_OK && gw.bound(slotOf(gw, S3)));

  // ---------- 8. Sperren ----------
  w0 = io.writes();
  CHECK(gw.message("sketchyard/gateway/lora/block/set", idHex(S3).c_str(), now));
  CHECK(hasEvent(gw, Gw::EV_BLOCKED, S3) && gw.isBlocked(S3) && slotOf(gw, S3) < 0 && io.blocks.size() == 1 && !io.dyn.count(S3));
  gw.loop(now, 1800000);
  CHECK(io.find("sketchyard/gateway/lora/blocked")->payload == "[\"" + idHex(S3) + "\"]");
  CHECK(io.find("sketchyard/sensor3/dev/avail")->payload == "offline");
  uint32_t b0 = gw.blockedRx();
  s3.publish("sketchyard/sensor3/ha/t/state", (const uint8_t*)"9", 1, false, now);
  CHECK(exchange(gw, s3) == Gw::RX_BLOCKED && gw.blockedRx() == b0 + 1 && slotOf(gw, S3) < 0);
  CHECK(gw.message("sketchyard/gateway/lora/block/set", idHex(S3).c_str(), now) && hasEvent(gw, Gw::EV_BLOCK_KNOWN, S3));
  // Gerät der Liste sperren: Platz bleibt, Rahmen verworfen, Befehle weg
  static Core tr;
  {
    uint8_t kt[16];
    L::hexKey(KEY_T, kt);
    tr.begin("tracker", "homeassistant", kt);
    tr.setCounters(0x55550001u, 1, 0, saveTrue, saveTrue, nullptr);
    tr.hello("0.16.0", "1.0.0", now);
    CHECK(exchange(gw, tr) == Gw::RX_NEW_EPOCH && !tr.takeHelloReq());  // Gerät der Liste: kein HELLO_REQ
  }
  CHECK(gw.message("sketchyard/gateway/lora/block/set", idHex(T).c_str(), now) && slotOf(gw, T) == 0);
  tr.publish("sketchyard/tracker/x", (const uint8_t*)"1", 1, false, now);
  CHECK(exchange(gw, tr) == Gw::RX_BLOCKED);

  // ---------- 9. Entsperren: Nonce + HMAC, 60 s, neue Nonce nur nach gerechnetem Versuch ----------
  gw.loop(now, 1800000);
  std::string n1 = nonceOf(io);
  CHECK(n1.size() == 32);
  // Format falsch: ignoriert, zählt nicht als Versuch, Nonce bleibt
  CHECK(gw.message("sketchyard/gateway/lora/unblock/set", "1234", now) && hasEvent(gw, Gw::EV_BAD_PAYLOAD));
  std::string good = unblockPayload(S3, n1);
  std::string upper = good;
  for (auto& c : upper) c = (char)toupper((unsigned char)c);
  CHECK(gw.message("sketchyard/gateway/lora/unblock/set", upper.c_str(), now) && hasEvent(gw, Gw::EV_BAD_PAYLOAD));
  gw.loop(now, 1800000);
  CHECK(nonceOf(io) == n1);
  // falscher MAC (anderer Hauptschlüssel) → FAIL, neue Nonce
  CHECK(gw.message("sketchyard/gateway/lora/unblock/set", unblockPayload(S3, n1, other).c_str(), now) && hasEvent(gw, Gw::EV_UNBLOCK_FAIL, S3));
  gw.loop(now, 1800000);
  std::string n2 = nonceOf(io);
  CHECK(n2.size() == 32 && n2 != n1 && gw.isBlocked(S3) && gw.unblockFails() == 1);
  // zu früh (auch mit richtigem MAC): ignoriert, KEINE neue Nonce
  size_t np = io.pubs.size();
  now += 30000;
  CHECK(gw.message("sketchyard/gateway/lora/unblock/set", unblockPayload(S3, n2).c_str(), now) && hasEvent(gw, Gw::EV_UNBLOCK_EARLY));
  gw.loop(now, 1800000);
  CHECK(nonceOf(io) == n2 && gw.isBlocked(S3));
  bool noncePub = false;
  for (size_t k = np; k < io.pubs.size(); k++) noncePub |= io.pubs[k].topic == "sketchyard/gateway/lora/unblock/nonce";
  CHECK(!noncePub);
  // alte Nonce (Mitschnitt des richtigen Entsperrens mit n1) nach 60 s → FAIL
  now += 31000;
  CHECK(gw.message("sketchyard/gateway/lora/unblock/set", good.c_str(), now) && hasEvent(gw, Gw::EV_UNBLOCK_FAIL, S3) && gw.isBlocked(S3));
  gw.loop(now, 1800000);
  std::string n3 = nonceOf(io);
  CHECK(n3 != n2);
  // richtig nach 60 s → entsperrt, gespeichert, neue Nonce; dieselbe Nachricht noch einmal → FAIL
  now += 60000;
  w0 = io.blockWrites;
  std::string ok3 = unblockPayload(S3, n3);
  CHECK(gw.message("sketchyard/gateway/lora/unblock/set", ok3.c_str(), now) && hasEvent(gw, Gw::EV_UNBLOCKED, S3));
  CHECK(!gw.isBlocked(S3) && io.blockWrites == w0 + 1 && io.blocks.size() == 1 && io.blocks[0] == T);
  gw.loop(now, 1800000);
  CHECK(nonceOf(io) != n3 && io.find("sketchyard/gateway/lora/blocked")->payload == "[\"" + idHex(T) + "\"]");
  now += 60000;
  CHECK(gw.message("sketchyard/gateway/lora/unblock/set", ok3.c_str(), now) && hasEvent(gw, Gw::EV_UNBLOCK_FAIL, S3));
  // gültig, aber nicht gesperrt
  now += 60000;
  gw.loop(now, 1800000);
  CHECK(gw.message("sketchyard/gateway/lora/unblock/set", unblockPayload(S1, nonceOf(io)).c_str(), now) && hasEvent(gw, Gw::EV_NOT_BLOCKED, S1));
  // Gerät der Liste entsperren
  now += 60000;
  gw.loop(now, 1800000);
  CHECK(gw.message("sketchyard/gateway/lora/unblock/set", unblockPayload(T, nonceOf(io)).c_str(), now) && !gw.isBlocked(T));
  // entsperrtes sensor3 lernt wieder (gleicher Platz-Ablauf, HELLO_REQ, Wächter aus dem Flash)
  s3.publish("sketchyard/sensor3/ha/t/state", (const uint8_t*)"9", 1, false, now);
  CHECK(exchange(gw, s3) == Gw::RX_OK && slotOf(gw, S3) >= 0 && !gw.bound(slotOf(gw, S3)) && s3.takeHelloReq());
  s3.hello("0.17.0", "1.0.0", now, "sensor3", "", "");
  CHECK(exchange(gw, s3) == Gw::RX_OK && gw.bound(slotOf(gw, S3)));

  // ---------- 10. Neustart des Gateways: Sperrliste, gelernte Geräte, Wächter aus dem Flash ----------
  CHECK(gw.message("sketchyard/gateway/lora/block/set", "0badc0de", now));
  std::vector<uint8_t> lastS1;
  s1.publish("sketchyard/sensor1/ha/t/state", (const uint8_t*)"23", 2, false, now);
  CHECK(exchange(gw, s1, &lastS1) == Gw::RX_OK);
  {
    Io& io2 = io;  // derselbe Flash
    static Gw g2;
    g2.begin(DEVS, 1, "gateway", "sketchyard_gateway", "homeassistant", &io2, false, NETKEY);
    g2.restoreBlocks(io2.blocks.data(), io2.blocks.size());
    CHECK(g2.isBlocked(0x0badc0deu) && g2.blockCount() == 1);
    // M1: NVS-Altbestand mit fremder HA-Kennung wird nicht geladen (Platz frei)
    CHECK(g2.restoreDyn(S2, "sensor2\0\0sketchyard_kesselfuehler", 33) < 0 && slotOf(g2, S2) < 0);
    CHECK(g2.restoreDyn(S2, "sensor2\0\0stall_sensor", 21) < 0 && slotOf(g2, S2) < 0);
    for (uint32_t id : io2.dynList) {
      const std::string& r = io2.dyn[id];
      int s = g2.restoreDyn(id, r.data(), r.size());
      CHECK(s >= 1);
      auto gi = io2.guards.find(id);
      auto ci = io2.ctrs.find(id);
      auto si = io2.subStore.find(id);
      g2.restore((size_t)s, gi == io2.guards.end() ? nullptr : &gi->second, ci->second.epoch, ci->second.ctr, ci->second.down,
                 si == io2.subStore.end() ? nullptr : si->second.data(), si == io2.subStore.end() ? 0 : si->second.size());
    }
    int k1 = slotOf(g2, S1);
    CHECK(k1 >= 1 && g2.bound(k1) && !strcmp(g2.haId(k1), "sketchyard_sensor1") && !strcmp(g2.label(k1), "Stall"));
    CHECK(slotOf(g2, S3) >= 1 && g2.bound(slotOf(g2, S3)));
    // Eintrag passt nicht zur devId / falsche HA-Kennung / kein Platz → -1
    CHECK(g2.restoreDyn(S2, "sensor9\0\0", 9) < 0);
    CHECK(g2.restoreDyn(S1, "sensor1\0\0", 9) < 0);  // schon da
    CHECK(g2.restoreDyn(L::devId("gateway"), "gateway\0\0", 9) < 0);
    // Mitschnitt des letzten Rahmens nach Neustart → wie bisher nur „Wiederholung“ (nichts an den Broker,
    // höchstens REPLIES Antworten), kein neuer Zähler
    size_t pb = io2.pubs.size();
    Gw::Rx rr = raw(g2, lastS1);
    CHECK(rr == Gw::RX_REPEAT || rr == Gw::RX_REPLAY);
    bool fwd = false;
    for (size_t k = pb; k < io2.pubs.size(); k++) fwd |= io2.pubs[k].topic == "sketchyard/sensor1/ha/t/state";
    CHECK(!fwd);
    g2.skipReply();
    s1.publish("sketchyard/sensor1/ha/t/state", (const uint8_t*)"24", 2, false, now);
    CHECK(exchange(g2, s1) == Gw::RX_OK && !s1.takeHelloReq());
    g2.connected();
    g2.loop(now, 1800000);
    CHECK(nonceOf(io2).size() == 32);  // neue Nonce nach dem Start
  }

  // ---------- 11. Ohne Netzschlüssel: kein Lernen, Sperren ja, Entsperren nein ----------
  {
    Io io3;
    static Gw g3;
    g3.begin(DEVS, 1, "gateway", "sketchyard_gateway", "homeassistant", &io3, false, nullptr);
    CHECK(!g3.netKeyOk() && !g3.netKeyBad());
    g3.connected();
    g3.loop(now, 1800000);
    const Pub* np3 = io3.find("sketchyard/gateway/lora/unblock/nonce");
    CHECK(np3 && np3->payload.empty() && np3->retain);  // leer = keine Nonce
    static Core s4;
    devBegin(s4, "sensor4", 0x66660001u);
    s4.hello("0.17.0", "1.0.0", now, "sensor4", "", "");
    CHECK(exchange(g3, s4) == Gw::RX_UNKNOWN && usedLearned(g3) == 0);
    CHECK(g3.message("sketchyard/gateway/lora/block/set", idHex(T).c_str(), now) && g3.isBlocked(T) && io3.blocks.size() == 1);
    CHECK(g3.message("sketchyard/gateway/lora/unblock/set", unblockPayload(T, std::string(32, '0')).c_str(), now) && hasEvent(g3, Gw::EV_UNBLOCK_NOKEY));
    CHECK(g3.isBlocked(T));
    // „Sperrliste leeren“ = Neubau: Liste startet leer (restoreBlocks mit 0)
    static Gw g3b;
    g3b.begin(DEVS, 1, "gateway", "sketchyard_gateway", "homeassistant", &io3, false, nullptr);
    g3b.restoreBlocks(nullptr, 0);
    CHECK(!g3b.isBlocked(T));
    // falscher Netzschlüssel
    static Gw g3c;
    g3c.begin(DEVS, 1, "gateway", "sketchyard_gateway", "homeassistant", &io3, false, "xyz");
    CHECK(g3c.netKeyBad() && !g3c.netKeyOk());
    // ohne Lernplätze (D = 0) ist der Netzschlüssel wirkungslos
    static L::Gateway<1> g3d;
    g3d.begin(DEVS, 1, "gateway", "sketchyard_gateway", "homeassistant", &io3, false, NETKEY);
    CHECK(!g3d.netKeyOk());
  }

  // ---------- 12. N = 0: nur gelernte Geräte ----------
  {
    Io io4;
    using G0 = L::Gateway<0, 4096, 1>;
    static G0 g4;
    g4.begin(nullptr, 0, "gateway", "sketchyard_gateway", "homeassistant", &io4, false, NETKEY);
    CHECK(g4.count() == 0 && g4.slots() == 1 && g4.netKeyOk());
    g4.connected();
    static Core s5;
    uint8_t k[16];
    L::kdf(master, L::devId("sensor5"), k);
    s5.begin("sensor5", "homeassistant", k);
    s5.setCounters(0x77770001u, 1, 0, saveTrue, saveTrue, nullptr);
    s5.hello("0.17.0", "1.0.0", now, "sensor5", "Fünf", "");
    s5.publish("sketchyard/sensor5/ha/t/state", (const uint8_t*)"5", 1, false, now);
    uint8_t f[L::MAX_FRAME];
    s5.stage();
    size_t n = s5.seal(f);
    CHECK(g4.receive(f, n, -70, 8.0f, now) == G0::RX_NEW_EPOCH && g4.bound(0) && !strcmp(g4.label(0), "Fünf"));
    CHECK(io4.find("sketchyard/sensor5/ha/t/state") != nullptr);
  }

  // ---------- 13. HELLO-Format: ohne Namen unverändert (2 Felder), mit Namen 5 Felder ----------
  {
    static Core h;
    devBegin(h, "sensor1", 0x88880001u);
    h.hello("0.17.0", "1.0.0", now);
    CHECK(h.queued() == 3 + strlen("0.17.0") + 1 + strlen("1.0.0"));
    static Core h2;
    devBegin(h2, "sensor1", 0x88880002u);
    h2.hello("0.17.0", "1.0.0", now, "sensor1", "S", "x");
    CHECK(h2.queued() == 3 + strlen("0.17.0") + 1 + strlen("1.0.0") + 1 + 7 + 1 + 1 + 1 + 1);
  }

  printf("loranet_test: %d Prüfungen, %d Fehler\n", checks, fails);
  return fails ? 1 : 0;
}
