// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
// Host-Test A33 Protokoll Version 2 am Gateway (sy/loragw.h) mit echtem Gerät (sy/loracore.h): Listengerät
// v1 und v2 (Antwort in derselben Version), Festlegen auf v2 (danach v1 = Wiederholung), Netz-ID (fremdes
// Netz, eigenes Netz unbekannt, Netz-ID 0), Lernen mit kdf2, Umstieg v1 → v2 per HELLO, Neustart (Version
// und Stand unter storeId), devId v2 des Gateways, Gateway ohne Hauptschlüssel mit Netz-ID aus der App.
//   g++ -std=gnu++17 -Wall -Wextra -I../src loranet2_test.cpp -o /tmp/loranet2_test && /tmp/loranet2_test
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
using Gw = L::Gateway<1, 4096, 3>;

static const char* KEY_T = "000102030405060708090a0b0c0d0e0f";
static const char* NETKEY = "8f1e2d3c4b5a69788796a5b4c3d2e1f0";  // Testwert, kein echter Schlüssel
static uint8_t master[16], kT[16];

struct Pub {
  std::string topic, payload;
  bool retain;
};
struct Io : L::GwIo {
  std::vector<Pub> pubs;
  std::map<uint32_t, L::UpGuard::State> guards;
  struct Ctr {
    uint32_t epoch, ctr, down;
  };
  std::map<uint32_t, Ctr> ctrs;
  std::map<uint32_t, std::string> subStore, dyn;
  std::map<uint32_t, uint8_t> vers;
  std::vector<uint32_t> dynList, blocks;
  uint32_t rng = 0x13572468u;
  uint32_t random32() override {
    rng ^= rng << 13, rng ^= rng >> 17, rng ^= rng << 5;
    return rng;
  }
  bool publish(const char* t, const uint8_t* p, size_t l, bool r) override {
    pubs.push_back({t, std::string((const char*)p, l), r});
    return true;
  }
  bool subscribe(const char*) override { return true; }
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
    if (l)
      dyn[d] = std::string(r, l);
    else
      dyn.erase(d);
    return true;
  }
  bool saveDynList(const uint32_t* ids, size_t n) override {
    dynList.assign(ids, ids + n);
    return true;
  }
  bool saveBlocks(const uint32_t* ids, size_t n) override {
    blocks.assign(ids, ids + n);
    return true;
  }
  bool saveVer(uint32_t d, uint8_t v) override {
    vers[d] = v;
    return true;
  }
  const Pub* find(const std::string& t) const {
    for (auto it = pubs.rbegin(); it != pubs.rend(); ++it)
      if (it->topic == t) return &*it;
    return nullptr;
  }
};

static const L::GwDevice DEVS[] = {{"tracker", KEY_T, "sketchyard_tracker"}};
static bool saveTrue(uint32_t, void*) { return true; }
static int msgs = 0;
static void onMsg(const char*, const char*, void*) { msgs++; }
static uint32_t now = 1000;

/** Gerät v2 mit aus dem Hauptschlüssel abgeleitetem Schlüssel (kdf2 über devId2). */
static void devBegin2(Core& c, const char* name, uint16_t net, uint32_t epoch, const uint8_t* m = master) {
  uint8_t k[16];
  L::kdf2(m, L::devId2(net, name), k);
  c.beginV2(name, "homeassistant", k, net);
  c.setCounters(epoch, 1, 0, saveTrue, saveTrue, nullptr);
}
static void devBegin1(Core& c, const char* name, uint32_t epoch) {
  uint8_t k[16];
  L::kdf(master, L::devId(name), k);
  c.begin(name, "homeassistant", k);
  c.setCounters(epoch, 1, 0, saveTrue, saveTrue, nullptr);
}
/** Ein Uplink, Antwort zurück ans Gerät. dr = Ergebnis des Geräts für die Antwort (-1 = keine). */
static int lastDown = -1;
static std::vector<uint8_t> lastDn;
template <class G>
static typename G::Rx exchange(G& g, Core& c, std::vector<uint8_t>* rec = nullptr) {
  uint8_t f[L::MAX_FRAME], dn[L::MAX_FRAME];
  lastDown = -1;
  if (!c.stage()) return (typename G::Rx)99;
  size_t n = c.seal(f);
  if (rec) rec->assign(f, f + n);
  typename G::Rx r = g.receive(f, n, -70, 8.0f, now);
  if (g.stageReply()) {
    size_t dl = g.sealReply(dn);
    g.replyDone(true);
    lastDn.assign(dn, dn + dl);
    lastDown = (int)c.receive(dn, dl, onMsg, nullptr);
  }
  c.windowClosed();
  return r;
}
static bool hasEvent(Gw& g, Gw::Ev want, uint32_t dev = 0) {
  Gw::Ev e;
  uint32_t d;
  bool found = false;
  while (g.takeEvent(e, d))
    if (e == want && (!dev || d == dev)) found = true;
  return found;
}
static int slotOf(Gw& g, uint32_t id) {
  for (size_t i = 0; i < g.slots(); i++)
    if (g.used(i) && g.id(i) == id) return (int)i;
  return -1;
}
static void put(Core& c, const char* name, const char* v) {
  std::string t = std::string("sketchyard/") + name + "/ha/t/state";
  c.publish(t.c_str(), (const uint8_t*)v, strlen(v), false, now);
}
static void restoreSlot(Gw& g, Io& io, size_t s) {
  uint32_t id = g.storeId(s);
  auto gi = io.guards.find(id);
  auto ci = io.ctrs.find(id);
  auto si = io.subStore.find(id);
  bool c = ci != io.ctrs.end();
  g.restore(s, gi == io.guards.end() ? nullptr : &gi->second, c ? ci->second.epoch : 0, c ? ci->second.ctr : 0, c ? ci->second.down : 0,
            si == io.subStore.end() ? nullptr : si->second.data(), si == io.subStore.end() ? 0 : si->second.size());
}

int main() {
  L::hexKey(NETKEY, master);
  L::hexKey(KEY_T, kT);
  const uint16_t NET = L::netId(master);
  CHECK(NET != 0);
  const uint32_t T1 = L::devId("tracker"), T2 = L::devId2(NET, "tracker"), T0 = L::devId2(0, "tracker");

  Io io;
  static Gw gw;
  gw.begin(DEVS, 1, "gateway", "sketchyard_gateway", "homeassistant", &io, false, NETKEY, 0x4242);
  CHECK(gw.netId() == NET);  // mit Hauptschlüssel gilt dessen Netz-ID, nicht die aus der App
  CHECK(gw.id(0) == T1 && gw.id2(0) == T2 && gw.version(0) == 0 && gw.storeId(0) == T1);
  gw.connected();

  // ---------- 1. Listengerät v1: wie bisher, Antwort v1 ----------
  static Core t1;
  t1.begin("tracker", "homeassistant", kT);
  t1.setCounters(0xA1A10001u, 1, 0, saveTrue, saveTrue, nullptr);
  put(t1, "tracker", "1");
  std::vector<uint8_t> recV1;
  CHECK(exchange(gw, t1, &recV1) == Gw::RX_NEW_EPOCH && lastDown == (int)Core::RX_OK && !t1.unconfirmed());
  CHECK((recV1[0] >> 4) == 1 && lastDn.size() && (lastDn[0] >> 4) == 1 && L::get32(lastDn.data() + 1) == T1);
  CHECK(gw.version(0) == 0 && io.guards.count(T1) && !io.guards.count(T2));
  put(t1, "tracker", "2");
  std::vector<uint8_t> recV1b;
  CHECK(exchange(gw, t1, &recV1b) == Gw::RX_OK);

  // ---------- 2. Dasselbe Gerät auf v2 (Update 0.20): Platz auf v2 festgelegt, Stand unter devId v2 ----------
  static Core t2;
  t2.beginV2("tracker", "homeassistant", kT, NET);
  t2.setCounters(0xA2A20001u, 1, 0, saveTrue, saveTrue, nullptr);
  t2.subscribe("sketchyard/tracker/ha/+/c/#", now);
  put(t2, "tracker", "3");
  size_t pb = io.pubs.size();
  std::vector<uint8_t> recV2;
  CHECK(exchange(gw, t2, &recV2) == Gw::RX_NEW_EPOCH && lastDown == (int)Core::RX_OK && !t2.unconfirmed());
  CHECK((recV2[0] >> 4) == 2 && L::get32(recV2.data() + 1) == T2);
  CHECK((lastDn[0] >> 4) == 2 && L::get32(lastDn.data() + 1) == T2);  // Antwort in derselben Version und devId
  CHECK(gw.version(0) == 2 && gw.storeId(0) == T2 && io.vers.count(T1) && io.vers[T1] == 2);
  CHECK(io.guards.count(T2) && io.ctrs.count(T2) && io.guards.count(T1));  // v1-Wächter bleibt im Flash
  CHECK(io.find("sketchyard/tracker/ha/t/state") && io.find("sketchyard/tracker/ha/t/state")->payload == "3" && io.pubs.size() > pb);
  // Befehl im Downlink an v2
  CHECK(gw.message("sketchyard/tracker/ha/licht/c/set", "ON", now));
  msgs = 0;
  put(t2, "tracker", "4");
  CHECK(exchange(gw, t2) == Gw::RX_OK && lastDown == (int)Core::RX_OK && msgs == 1);
  // ---------- 3. Danach v1 (alte Firmware, Mitschnitt): Wiederholung, nichts an den Broker ----------
  pb = io.pubs.size();
  uint32_t rej = gw.rejected(0);
  put(t1, "tracker", "5");
  CHECK(exchange(gw, t1) == Gw::RX_REPLAY && gw.rejected(0) == rej + 1 && io.pubs.size() == pb && lastDown == -1);
  CHECK(gw.receive(recV1b.data(), recV1b.size(), -70, 8.0f, now) == Gw::RX_REPLAY);
  CHECK(gw.receive(recV2.data(), recV2.size(), -70, 8.0f, now) == Gw::RX_REPLAY);  // v2-Mitschnitt: Wächter

  // ---------- 4. Fremdes Netz: vor jeder Krypto verworfen ----------
  static Core fx;
  fx.beginV2("tracker", "homeassistant", kT, (uint16_t)(NET ^ 0x0101));
  fx.setCounters(0xF0F00001u, 1, 0, saveTrue, saveTrue, nullptr);
  put(fx, "tracker", "x");
  uint32_t fo = gw.foreign();
  CHECK(exchange(gw, fx) == Gw::RX_FOREIGN && gw.foreignNet() == 1 && gw.foreign() == fo + 1 && gw.ownUnknown() == 0);

  // ---------- 5. Eigenes Netz, aber unbekannt (falscher Schlüssel): ownUnknown ----------
  uint8_t other[16];
  L::hexKey("ffeeddccbbaa99887766554433221100", other);
  static Core ou;
  devBegin2(ou, "sensor9", NET, 0x99990001u, other);
  ou.hello("0.20.0", "1.0.0", now, "sensor9", "", "");
  CHECK(exchange(gw, ou) == Gw::RX_UNKNOWN && gw.ownUnknown() == 1 && gw.foreignNet() == 1 && slotOf(gw, ou.id()) < 0);

  // ---------- 6. Netz-ID 0: Listengerät ja (eigener Gateway), lernen nie ----------
  {
    Io ioz;
    static Gw gz;
    gz.begin(DEVS, 1, "gateway", "sketchyard_gateway", "homeassistant", &ioz, false, NETKEY);
    static Core z;
    z.beginV2("tracker", "homeassistant", kT, 0);
    z.setCounters(0xB0B00001u, 1, 0, saveTrue, saveTrue, nullptr);
    put(z, "tracker", "0");
    CHECK(exchange(gz, z) == Gw::RX_NEW_EPOCH && lastDown == (int)Core::RX_OK && L::get32(lastDn.data() + 1) == T0);
    CHECK(gz.version(0) == 2 && gz.storeId(0) == T2);  // Stand immer unter der devId mit eigener Netz-ID
    static Core z2;
    devBegin2(z2, "sensor8", 0, 0xB0B00002u);  // Netz-ID 0, Schlüssel passend abgeleitet: trotzdem nicht lernen
    z2.hello("0.20.0", "1.0.0", now, "sensor8", "", "");
    CHECK(exchange(gz, z2) == Gw::RX_UNKNOWN && gz.foreignNet() == 1 && gz.ownUnknown() == 0 && slotOf(gz, z2.id()) < 0);
  }

  // ---------- 7. Lernen v2 mit kdf2 ----------
  static Core s1;
  devBegin2(s1, "sensor1", NET, 0x11110001u);
  const uint32_t S1 = L::devId2(NET, "sensor1");
  s1.hello("0.20.0", "1.0.0", now, "sensor1", "Stall", "");
  put(s1, "sensor1", "21");
  CHECK(exchange(gw, s1) == Gw::RX_NEW_EPOCH && lastDown == (int)Core::RX_OK);
  int i1 = slotOf(gw, S1);
  CHECK(i1 >= 1 && gw.learned(i1) && gw.bound(i1) && gw.version(i1) == 2 && gw.storeId(i1) == S1 && gw.id2(i1) == S1);
  CHECK(hasEvent(gw, Gw::EV_LEARNED, S1) && !strcmp(gw.haId(i1), "sketchyard_sensor1"));
  CHECK(io.dyn.count(S1) && io.dyn[S1] == std::string("sensor1\0Stall\0sketchyard_sensor1\0" "2", 34));
  CHECK(io.find("sketchyard/sensor1/ha/t/state") && io.find("sketchyard/sensor1/ha/t/state")->payload == "21");
  // derselbe Name mit v1-Schlüssel (kdf) als v2-Rahmen → passt nicht (anderes Label der Ableitung)
  {
    static Core w;
    uint8_t k[16];
    L::kdf(master, S1, k);
    w.beginV2("sensor1", "homeassistant", k, NET);
    w.setCounters(0x11110009u, 1, 0, saveTrue, saveTrue, nullptr);
    put(w, "sensor1", "x");
    CHECK(exchange(gw, w) == Gw::RX_BAD);
  }

  // ---------- 8. devId v2 des Gateways → nie lernen ----------
  {
    static Core g;
    devBegin2(g, "gateway", NET, 0x77770001u);
    g.hello("0.20.0", "1.0.0", now, "gateway", "", "");
    uint32_t ou0 = gw.ownUnknown();
    CHECK(exchange(gw, g) == Gw::RX_UNKNOWN && slotOf(gw, g.id()) < 0 && gw.ownUnknown() == ou0 + 1);
  }

  // ---------- 9. Umstieg v1 → v2: gleiche HA-Kennung, alter Platz frei ----------
  static Core a1;
  devBegin1(a1, "sensor2", 0x22220001u);
  const uint32_t A1 = L::devId("sensor2"), A2 = L::devId2(NET, "sensor2");
  a1.hello("0.19.0", "1.0.0", now, "sensor2", "Boje", "");
  put(a1, "sensor2", "7");
  CHECK(exchange(gw, a1) == Gw::RX_NEW_EPOCH);
  int ia = slotOf(gw, A1);
  CHECK(ia >= 1 && gw.bound(ia) && gw.version(ia) == 1 && io.dyn.count(A1));
  hasEvent(gw, Gw::EV_LEARNED);
  static Core a2;
  devBegin2(a2, "sensor2", NET, 0x22220002u);
  a2.hello("0.20.0", "1.0.0", now);  // HELLO ohne Namen → Platz, nicht gebunden
  put(a2, "sensor2", "8");
  CHECK(exchange(gw, a2) == Gw::RX_NEW_EPOCH);
  int ib = slotOf(gw, A2);
  CHECK(ib >= 1 && ib != ia && !gw.bound(ib) && gw.bound(ia) && a2.takeHelloReq());
  a2.hello("0.20.0", "1.0.0", now, "sensor2", "Boje", "");
  CHECK(exchange(gw, a2) == Gw::RX_OK);
  CHECK(gw.bound(ib) && !strcmp(gw.haId(ib), "sketchyard_sensor2") && slotOf(gw, A1) < 0);
  CHECK(hasEvent(gw, Gw::EV_UPGRADED, A2));
  CHECK(!io.dyn.count(A1) && io.dyn.count(A2));
  CHECK(io.dynList.size() == 2 && (io.dynList[0] == A2 || io.dynList[1] == A2) && io.dynList[0] != A1 && io.dynList[1] != A1);
  CHECK(io.guards.count(A1));  // Wächter v1 bleibt: alte Mitschnitte belegen keinen Platz
  // alte Firmware nochmal (v1): lernt neu (eigener Platz), bindet aber nicht mit derselben HA-Kennung
  put(a1, "sensor2", "9");
  CHECK(exchange(gw, a1) == Gw::RX_OK);  // dritter Lernplatz frei
  a1.hello("0.19.0", "1.0.0", now, "sensor2", "Boje", "");
  exchange(gw, a1);
  CHECK(slotOf(gw, A1) >= 1 && !gw.bound(slotOf(gw, A1)) && hasEvent(gw, Gw::EV_HELLO_BAD, A1));
  {  // alle Plätze belegt → RX_FULL, nichts gebunden
    static Core a3;
    devBegin2(a3, "sensor3", NET, 0x33330001u);
    a3.hello("0.20.0", "1.0.0", now, "sensor3", "", "");
    CHECK(exchange(gw, a3) == Gw::RX_FULL && slotOf(gw, a3.id()) < 0);
  }

  // ---------- 10. Neustart: Version der Liste, gelernte v2-Plätze ----------
  {
    Io& io2 = io;
    static Gw g2;
    g2.begin(DEVS, 1, "gateway", "sketchyard_gateway", "homeassistant", &io2, false, NETKEY);
    CHECK(g2.storeId(0) == T1);
    g2.restoreVer(0, io2.vers.count(T1) ? io2.vers[T1] : 0);
    CHECK(g2.version(0) == 2 && g2.storeId(0) == T2);
    restoreSlot(g2, io2, 0);
    for (uint32_t id : io2.dynList) {
      int s = g2.restoreDyn(id, io2.dyn[id].data(), io2.dyn[id].size());
      CHECK(s >= 1);
      if (s >= 1) restoreSlot(g2, io2, (size_t)s);
    }
    int k1 = slotOf(g2, S1);
    CHECK(k1 >= 1 && g2.version(k1) == 2 && g2.bound(k1) && !strcmp(g2.label(k1), "Stall"));
    CHECK(slotOf(g2, A2) >= 1 && g2.version(slotOf(g2, A2)) == 2);
    // v2-Satz mit fremder Netz-ID (Hauptschlüssel gewechselt) / v2-Satz zu v1-devId → nicht geladen
    uint32_t F = L::devId2((uint16_t)(NET ^ 1), "sensor5");
    CHECK(g2.restoreDyn(F, std::string("sensor5\0\0sketchyard_sensor5\0" "2", 29).data(), 29) < 0);
    CHECK(g2.restoreDyn(L::devId("sensor6"), std::string("sensor6\0\0sketchyard_sensor6\0" "2", 29).data(), 29) < 0);
    CHECK(g2.restoreDyn(L::devId2(NET, "gateway"), std::string("gateway\0\0\0" "2", 11).data(), 11) < 0);
    // Mitschnitte nach Neustart: v1 Wiederholung (festgelegt), v2 Wächter
    CHECK(g2.receive(recV1b.data(), recV1b.size(), -70, 8.0f, now) == Gw::RX_REPLAY);
    CHECK(g2.receive(recV2.data(), recV2.size(), -70, 8.0f, now) == Gw::RX_REPLAY);
    g2.skipReply();
    put(t2, "tracker", "6");
    CHECK(exchange(g2, t2) == Gw::RX_OK && lastDown == (int)Core::RX_OK);
    put(s1, "sensor1", "22");
    CHECK(exchange(g2, s1) == Gw::RX_OK && lastDown == (int)Core::RX_OK);
  }

  // ---------- 11. Sperren unter der devId v2 gilt für beide Versionen des Listengeräts ----------
  {
    Io io5;
    static Gw g5;
    g5.begin(DEVS, 1, "gateway", "sketchyard_gateway", "homeassistant", &io5, false, NETKEY);
    uint32_t b[1] = {T2};
    g5.restoreBlocks(b, 1);
    static Core v1;
    v1.begin("tracker", "homeassistant", kT);
    v1.setCounters(0xC1C10001u, 1, 0, saveTrue, saveTrue, nullptr);
    put(v1, "tracker", "1");
    CHECK(exchange(g5, v1) == Gw::RX_BLOCKED);
    static Core v2;
    v2.beginV2("tracker", "homeassistant", kT, NET);
    v2.setCounters(0xC2C20001u, 1, 0, saveTrue, saveTrue, nullptr);
    put(v2, "tracker", "1");
    CHECK(exchange(g5, v2) == Gw::RX_BLOCKED);
    // Sperre unter devId2(0, Name) gilt ebenso für v1 und v2 mit eigener Netz-ID
    static Gw g5b;
    g5b.begin(DEVS, 1, "gateway", "sketchyard_gateway", "homeassistant", &io5, false, NETKEY);
    uint32_t b0[1] = {T0};
    g5b.restoreBlocks(b0, 1);
    put(v1, "tracker", "2");
    CHECK(exchange(g5b, v1) == Gw::RX_BLOCKED);
    put(v2, "tracker", "2");
    CHECK(exchange(g5b, v2) == Gw::RX_BLOCKED);
  }

  // ---------- 12. Gateway ohne Hauptschlüssel: Netz-ID aus der App ----------
  {
    Io io6;
    static L::Gateway<1> g6;
    g6.begin(DEVS, 1, "gateway", "sketchyard_gateway", "homeassistant", &io6, false, nullptr, 0x1234);
    CHECK(g6.netId() == 0x1234 && !g6.netKeyOk());
    static Core d;
    d.beginV2("tracker", "homeassistant", kT, 0x1234);
    d.setCounters(0xD1D10001u, 1, 0, saveTrue, saveTrue, nullptr);
    put(d, "tracker", "1");
    CHECK(exchange(g6, d) == L::Gateway<1>::RX_NEW_EPOCH && lastDown == (int)Core::RX_OK);
    static Core e;
    e.beginV2("tracker", "homeassistant", kT, 0x1235);
    e.setCounters(0xD1D10002u, 1, 0, saveTrue, saveTrue, nullptr);
    put(e, "tracker", "1");
    CHECK(exchange(g6, e) == L::Gateway<1>::RX_FOREIGN && g6.foreignNet() == 1);
    static Core u;  // unbekannter Name im eigenen Netz, ohne Hauptschlüssel kein Lernen
    u.beginV2("other", "homeassistant", kT, 0x1234);
    u.setCounters(0xD1D10003u, 1, 0, saveTrue, saveTrue, nullptr);
    put(u, "other", "1");
    CHECK(exchange(g6, u) == L::Gateway<1>::RX_UNKNOWN && g6.ownUnknown() == 1);
  }

  printf("loranet2_test: %d Prüfungen, %d Fehler\n", checks, fails);
  return fails ? 1 : 0;
}
