// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
// Host-Test A26 LoRa-Bestätigung: ACK je Uplink, Wiederholung (Stop-and-wait, höchstens 3 Versuche, nur
// nach einer Bestätigung dieses Gateways), Duplikat am Gateway (nichts an den Broker, neue Downlink-Epoche,
// höchstens 3 Antworten je Zähler), Befehle bis zum ACK (genau einmal ausgeführt, nach 5 Sendungen
// verworfen), Abfrage-Rahmen, Sendezeit-Sperre, Gateway-Neustart mitten in der Wiederholung,
// Zähler-Reservierung, Mischbetrieb mit 0.14.0 in allen vier Richtungen (eingefrorener Stand unter
// compat/v0_14_0, im eigenen Namensraum „old“).
//   g++ -std=gnu++17 -Wall -Wextra -I../src loraack_test.cpp -o /tmp/loraack_test && /tmp/loraack_test
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <map>
#include <set>
#include <string>
#include <vector>
#include "sy/loracore.h"
#include "sy/loragw.h"
namespace old {
#include "compat/v0_14_0/sy/loracore.h"
#include "compat/v0_14_0/sy/loragw.h"
}  // namespace old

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
namespace O = old::sy::lora;
using Core = L::Core<4096>;
using Gw = L::Gateway<4>;
using OCore = O::Core<4096>;
using OGw = O::Gateway<4>;

static const char* KEY_N = "000102030405060708090a0b0c0d0e0f";
static const char* KEY_A = "f0e0d0c0b0a090807060504030201000";
static const char* KEY_D = "0f0e0d0c0b0a09080706050403020100";
static uint8_t kN[16], kA[16], kD[16];

struct Pub {
  std::string topic, payload;
  bool retain;
};
template <class Base, class State>
struct IoT : Base {
  std::vector<Pub> pubs;
  std::vector<std::string> subs;
  std::map<uint32_t, State> guards;
  struct Ctr {
    uint32_t epoch, ctr, down;
  };
  std::map<uint32_t, Ctr> ctrs;
  std::map<uint32_t, std::string> subStore;
  uint32_t rng = 0x2468ACE1u;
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
  bool saveGuard(uint32_t d, const State& s) override {
    guards[d] = s;
    return true;
  }
  bool saveCounter(uint32_t d, uint32_t e, uint32_t c, uint32_t down) override {
    ctrs[d] = {e, c, down};
    return true;
  }
  bool saveSubs(uint32_t d, const char* b, size_t l) override {
    subStore[d] = std::string(b, l);
    return true;
  }
  const Pub* find(const std::string& t) const {
    for (auto it = pubs.rbegin(); it != pubs.rend(); ++it)
      if (it->topic == t) return &*it;
    return nullptr;
  }
  /** Veröffentlichungen eines Geräts (sketchyard/<name>/…), ohne die Diagnose des Gateways. */
  size_t from(const std::string& dev) const {
    size_t c = 0;
    for (auto& p : pubs) c += p.topic.compare(0, 11 + dev.size() + 1, "sketchyard/" + dev + "/") == 0;
    return c;
  }
};
using Io = IoT<L::GwIo, L::UpGuard::State>;
using OIo = IoT<O::GwIo, O::UpGuard::State>;

static const L::GwDevice DEVS[] = {{"neu", KEY_N, "sketchyard_neu", "Neu"}, {"alt", KEY_A, "sketchyard_alt", "Alt"}, {"drei", KEY_D, "sketchyard_drei", "Drei"}};
static const O::GwDevice ODEVS[] = {{"neu", KEY_N, "sketchyard_neu", "Neu"}, {"alt", KEY_A, "sketchyard_alt", "Alt"}};

static bool saveTrue(uint32_t, void*) { return true; }
static uint32_t upSaved = 0, downSaved = 0;
static bool saveUp(uint32_t v, void*) { return upSaved = v, true; }
static bool saveDown(uint32_t v, void*) { return downSaved = v, true; }
static bool upOk = true;
static bool saveUpMaybe(uint32_t, void*) { return upOk; }

struct Msg {
  std::string topic, payload;
};
static std::vector<Msg> got;
static void onMsg(const char* t, const char* p, void*) { got.push_back({t, p}); }

static uint32_t now = 1000;
template <class C>
static size_t up(C& c, uint8_t* f) {
  if (!c.stage()) return 0;
  return c.seal(f);
}
/** Gateway antwortet auf den letzten Uplink (falls es etwas gibt), Rahmen ging hinaus. Länge oder 0. */
template <class G>
static size_t answer(G& g, uint8_t* dn, bool ok = true) {
  if (!g.stageReply()) return 0;
  size_t l = g.sealReply(dn);
  g.replyDone(ok);
  return l;
}
template <class G, class I>
static void restoreAll(G& g, I& io) {
  for (size_t i = 0; i < g.count(); i++) {
    uint32_t id = g.id(i);
    auto gi = io.guards.find(id);
    auto ci = io.ctrs.find(id);
    auto si = io.subStore.find(id);
    bool c = ci != io.ctrs.end();
    g.restore(i, gi == io.guards.end() ? nullptr : &gi->second, c ? ci->second.epoch : 0, c ? ci->second.ctr : 0, c ? ci->second.down : 0,
              si == io.subStore.end() ? nullptr : si->second.data(), si == io.subStore.end() ? 0 : si->second.size());
  }
}
static void pub(Core& d, const char* t, const char* v) { d.publish(t, (const uint8_t*)v, strlen(v), false, now); }
static void opub(OCore& d, const char* t, const char* v) { d.publish(t, (const uint8_t*)v, strlen(v), false, now); }

static const size_t ACK_ONLY = L::HDR + L::ACK_DOWN + L::TAG;
static const char* ST = "sketchyard/neu/ha/t/state";

int main() {
  L::hexKey(KEY_N, kN);
  L::hexKey(KEY_A, kA);
  L::hexKey(KEY_D, kD);
  uint8_t f[L::MAX_FRAME], dn[L::MAX_FRAME];
  size_t n, dl;

  static Io io;
  static Gw gw;
  gw.begin(DEVS, 3, "gateway", "sketchyard_gateway", "homeassistant", &io, false);
  static Core dev;
  dev.begin("neu", "homeassistant", kN);
  dev.setCounters(0x11110001u, 1, 0, saveUp, saveDown, nullptr);
  // ein ganzer Austausch: Uplink kommt an, Antwort kommt an, Fenster zu
  auto roundTrip = [&](Core& d, Gw& g) {
    size_t m = up(d, f);
    bool ok = m && g.receive(f, m, -80, 7.0f, now) >= 0;
    size_t a = answer(g, dn);
    ok = ok && a && d.receive(dn, a, onMsg, nullptr) == Core::RX_OK;
    d.windowClosed();
    return ok && !d.unconfirmed() && !d.retryDue();
  };

  // ---------- noch keine Bestätigung gesehen: Verlust ohne Wiederholung, nicht gezählt ----------
  dev.hello("0.15.0", "1", now);
  n = up(dev, f);
  CHECK(n && dev.unconfirmed() && !dev.gwAck());
  dev.windowClosed();
  CHECK(!dev.retryDue() && !dev.unconfirmed() && dev.lost() == 0 && dev.repeated() == 0);

  // ---------- erster Rahmen kommt an: neues Gateway bestätigt immer (leere Antwort) ----------
  dev.subscribe("sketchyard/neu/ha/+/c/#", now);
  pub(dev, ST, "1");
  n = up(dev, f);
  CHECK(gw.receive(f, n, -80, 7.0f, now) == Gw::RX_NEW_EPOCH);
  dl = answer(gw, dn);
  CHECK(dl == ACK_ONLY);
  CHECK(dev.receive(dn, dl, onMsg, nullptr) == Core::RX_OK && dev.gwAck() && !dev.unconfirmed());
  dev.windowClosed();
  CHECK(!dev.retryDue());
  // ACK für einen früheren Zähler (Mitschnitt/verspätet): Gerät verwirft, Uplink bleibt unbestätigt
  {
    pub(dev, ST, "1b");
    n = up(dev, f);
    uint8_t ack[4];
    L::put32(ack, 0);
    uint8_t pl[8];
    L::Writer w(pl, sizeof pl);
    w.rec(L::ACK, ack, 0);
    uint8_t dx[L::MAX_FRAME];
    size_t xl = L::sealDown(kN, dev.id(), gw.downEpoch(0), dev.epoch(), L::get32(f + 9) - 1, pl, w.len(), dx);
    CHECK(dev.receive(dx, xl, onMsg, nullptr) == Core::RX_REPLAY && dev.unconfirmed());
    CHECK(gw.receive(f, n, -80, 7.0f, now) == Gw::RX_OK);
    dl = answer(gw, dn);
    CHECK(dev.receive(dn, dl, onMsg, nullptr) == Core::RX_OK && !dev.unconfirmed());
    dev.windowClosed();
  }

  // ---------- Antwort verloren → Wiederholung, Gateway erkennt das Duplikat ----------
  pub(dev, ST, "2");
  n = up(dev, f);
  size_t st0 = io.from("neu");
  CHECK(gw.receive(f, n, -80, 7.0f, now) == Gw::RX_OK && io.from("neu") == st0 + 1);
  uint32_t e1 = gw.downEpoch(0);
  CHECK(answer(gw, dn) == ACK_ONLY);  // geht verloren
  dev.windowClosed();
  CHECK(dev.retryDue());
  pub(dev, ST, "3");
  CHECK(dev.stage() == 0);  // erst die Wiederholung, dann Neues
  CHECK(dev.retryLen() == n && !memcmp(dev.retryFrame(), f, n));  // dieselben Bytes, derselbe Zähler
  dev.retried();
  CHECK(gw.receive(dev.retryFrame(), dev.retryLen(), -82, 6.0f, now) == Gw::RX_REPEAT);
  CHECK(io.from("neu") == st0 + 1 && gw.repeated(0) == 1);  // nichts doppelt an den Broker
  uint32_t e2 = gw.downEpoch(0);
  CHECK(e2 && e2 != e1 && io.ctrs[gw.id(0)].down == e2);  // neue Downlink-Epoche, gespeichert vor der Antwort
  dl = answer(gw, dn);
  CHECK(dl == ACK_ONLY && L::get32(dn + 5) == e2 && L::get32(dn + 9) == L::get32(f + 9));
  CHECK(dev.receive(dn, dl, onMsg, nullptr) == Core::RX_OK && !dev.unconfirmed() && dev.repeated() == 1 && dev.lost() == 0);
  dev.windowClosed();
  CHECK(!dev.retryDue() && roundTrip(dev, gw));  // „3“ geht jetzt
  CHECK(io.find(ST) && io.find(ST)->payload == "3");

  // ---------- drei Versuche, dann verloren; ohne Bestätigung keine Wiederholung mehr ----------
  pub(dev, ST, "4");
  n = up(dev, f);
  for (int i = 0; i < 2; i++) {
    dev.windowClosed();
    CHECK(dev.retryDue());
    dev.retried();
  }
  dev.windowClosed();
  CHECK(!dev.retryDue() && !dev.unconfirmed() && dev.lost() == 1 && !dev.gwAck() && dev.repeated() == 3);
  pub(dev, ST, "5");
  n = up(dev, f);
  dev.windowClosed();
  CHECK(!dev.retryDue() && dev.lost() == 1 && dev.repeated() == 3);
  uint32_t gl = gw.lost(0);
  CHECK(roundTrip(dev, gw) == false);  // nichts mehr in der Warteschlange
  pub(dev, ST, "6");
  CHECK(roundTrip(dev, gw) && dev.gwAck() && gw.lost(0) == gl + 2);  // Gateway zählt die Lücke

  // ---------- Wiederholung passt nicht ins Sendezeit-Budget → verloren, nicht verschoben ----------
  pub(dev, ST, "7");
  n = up(dev, f);
  dev.windowClosed();
  CHECK(dev.retryDue());
  dev.retryBlocked();
  CHECK(!dev.retryDue() && !dev.unconfirmed() && dev.lost() == 2 && !dev.gwAck());
  pub(dev, ST, "8");
  CHECK(roundTrip(dev, gw) && dev.gwAck());

  // ---------- Abfrage-Rahmen: nur ACK, Gateway bestätigt, nichts an den Broker ----------
  CHECK(!dev.pending() && up(dev, f) == 0);
  dev.poll();
  CHECK(dev.pending() && dev.due(now, 60000));
  n = up(dev, f);
  CHECK(n == L::HDR + L::ACK_POLL + L::TAG && !dev.pending());  // 1.3: mit Gateway-Epoche
  st0 = io.from("neu");
  CHECK(gw.receive(f, n, -80, 7.0f, now) == Gw::RX_OK && io.from("neu") == st0);
  dl = answer(gw, dn);
  CHECK(dl == ACK_ONLY && dev.receive(dn, dl, onMsg, nullptr) == Core::RX_OK && !dev.unconfirmed());
  dev.windowClosed();

  // ---------- Befehl: Downlink verloren → in der Antwort auf die Wiederholung erneut, genau einmal ausgeführt ----------
  CHECK(gw.message("sketchyard/neu/ha/licht/c/set", "ON") && gw.pending(0) == 1);
  pub(dev, ST, "9");
  n = up(dev, f);
  CHECK(gw.receive(f, n, -80, 7.0f, now) == Gw::RX_OK);
  CHECK(answer(gw, dn) > ACK_ONLY && gw.pending(0) == 1);  // geht verloren
  dev.windowClosed();
  dev.retried();
  CHECK(gw.receive(dev.retryFrame(), dev.retryLen(), -80, 7.0f, now) == Gw::RX_REPEAT && gw.pending(0) == 1);
  dl = answer(gw, dn);
  got.clear();
  uint32_t ds0 = downSaved;
  CHECK(dev.receive(dn, dl, onMsg, nullptr) == Core::RX_OK && got.size() == 1 && got[0].payload == "ON");
  CHECK(downSaved == L::get32(dn + 9) && downSaved != ds0);  // Befehl → Downlink-Zähler vor dem Ausführen gesichert
  dev.windowClosed();
  CHECK(gw.pending(0) == 1);  // Gateway weiß es erst mit dem nächsten ACK
  // der ACK-tragende Uplink geht ganz verloren (alle Versuche) → Befehl bleibt beim Gateway
  pub(dev, ST, "10");
  n = up(dev, f);
  for (int i = 0; i < 2; i++) dev.windowClosed(), dev.retried();
  dev.windowClosed();
  CHECK(!dev.unconfirmed() && dev.lost() == 3 && gw.pending(0) == 1);
  // Gerät startet neu: Zähler aus dem Flash (Befehls-Downlink gesichert, ACK-Merker weg)
  static Core devR;
  devR.begin("neu", "homeassistant", kN);
  devR.setCounters(dev.epoch(), upSaved, downSaved, saveUp, saveDown, nullptr);
  pub(devR, ST, "11");
  n = up(devR, f);
  CHECK(gw.receive(f, n, -80, 7.0f, now) == Gw::RX_OK && gw.pending(0) == 0);  // ACK ≥ Zähler des Befehls → ausgetragen
  dl = answer(gw, dn);
  got.clear();
  CHECK(dl == ACK_ONLY && devR.receive(dn, dl, onMsg, nullptr) == Core::RX_OK && got.empty() && devR.gwAck());
  devR.windowClosed();

  // ---------- Befehl kommt nie an → nach 5 Sendungen nur noch alle 30 s, nach seiner Zeit verworfen (1.3) ----------
  CHECK(gw.message("sketchyard/neu/ha/licht/c/set", "OFF"));
  pub(devR, ST, "12");
  n = up(devR, f);
  CHECK(gw.receive(f, n, -80, 7.0f, now) == Gw::RX_OK && answer(gw, dn) > ACK_ONLY);  // Sendung 1
  for (int i = 0; i < 2; i++) {  // Wiederholungen: Sendung 2 und 3
    devR.windowClosed();
    devR.retried();
    CHECK(gw.receive(devR.retryFrame(), devR.retryLen(), -80, 7.0f, now) == Gw::RX_REPEAT && answer(gw, dn) > ACK_ONLY);
  }
  devR.windowClosed();
  CHECK(devR.lost() == 1 && !devR.gwAck() && gw.pending(0) == 1);
  for (int i = 0; i < 2; i++) {  // ohne Bestätigung keine Wiederholung: Sendung 4 und 5
    pub(devR, ST, "13");
    n = up(devR, f);
    CHECK(gw.receive(f, n, -80, 7.0f, now) == Gw::RX_OK && answer(gw, dn) > ACK_ONLY);
    devR.windowClosed();
  }
  CHECK(gw.pending(0) == 1 && gw.commandsLost(0) == 0);
  pub(devR, ST, "13b");
  n = up(devR, f);
  CHECK(gw.receive(f, n, -80, 7.0f, now) == Gw::RX_OK && answer(gw, dn) == ACK_ONLY && gw.pending(0) == 1);  // Pause
  devR.windowClosed();
  now += Gw::RESEND_MS;
  pub(devR, ST, "13c");
  n = up(devR, f);
  CHECK(gw.receive(f, n, -80, 7.0f, now) == Gw::RX_OK && answer(gw, dn) > ACK_ONLY && gw.pending(0) == 1);  // Sendung 6
  devR.windowClosed();
  now += 3600000;
  pub(devR, ST, "14");
  n = up(devR, f);
  CHECK(gw.receive(f, n, -80, 7.0f, now) == Gw::RX_OK && gw.pending(0) == 0 && gw.commandsLost(0) == 1);
  dl = answer(gw, dn);
  got.clear();
  CHECK(dl == ACK_ONLY && devR.receive(dn, dl, onMsg, nullptr) == Core::RX_OK && got.empty());
  devR.windowClosed();
  {
    const Pub* s = io.find("sketchyard/gateway/lora/neu");
    CHECK(s && s->payload.find("\"cmd_lost\":1") != std::string::npos && s->payload.find("\"repeated\":") != std::string::npos);
    io.pubs.clear();
    gw.connected();
    const Pub* r = io.find("homeassistant/sensor/sketchyard_neu/lgw_repeated/config");
    const Pub* c = io.find("homeassistant/sensor/sketchyard_neu/lgw_cmd_lost/config");
    CHECK(r && r->payload.find("value_json.repeated") != std::string::npos && r->payload.find("\"ent_cat\":\"diagnostic\"") != std::string::npos);
    CHECK(c && c->payload.find("value_json.cmd_lost") != std::string::npos);
  }

  // ---------- Mitschnitt des letzten Uplinks: höchstens 3 Antworten je Zähler ----------
  {
    pub(devR, ST, "15");
    n = up(devR, f);
    CHECK(gw.receive(f, n, -80, 7.0f, now) == Gw::RX_OK);
    answer(gw, dn);
    std::set<uint32_t> eps{gw.downEpoch(0)};
    size_t s0 = io.from("neu");
    for (int i = 0; i < 2; i++) {
      CHECK(gw.receive(f, n, -80, 7.0f, now) == Gw::RX_REPEAT);
      dl = answer(gw, dn);
      eps.insert(gw.downEpoch(0));
    }
    uint32_t rj = gw.rejected(0);
    CHECK(gw.receive(f, n, -80, 7.0f, now) == Gw::RX_REPLAY && gw.rejected(0) == rj + 1 && gw.stageReply() == 0);
    CHECK(eps.size() == 3 && io.from("neu") == s0);  // jede Antwort eigene Nonce, nichts an den Broker
    // nicht gesendete Antwort zählt nicht mit (Sendezeit) – aber der Zähler ist ausgeschöpft
    CHECK(devR.receive(dn, dl, onMsg, nullptr) == Core::RX_OK && !devR.unconfirmed());
    devR.windowClosed();
    // älterer Rahmen (nicht der letzte) → sofort Replay, kein Duplikat
    pub(devR, ST, "16");
    uint8_t f2[L::MAX_FRAME];
    size_t n2 = up(devR, f2);
    CHECK(gw.receive(f2, n2, -80, 7.0f, now) == Gw::RX_OK);
    answer(gw, dn);
    devR.receive(dn, ACK_ONLY, onMsg, nullptr);
    devR.windowClosed();
    uint32_t rp = gw.repeated(0);
    CHECK(gw.receive(f, n, -80, 7.0f, now) == Gw::RX_REPLAY && gw.repeated(0) == rp);
  }

  // ---------- Gateway startet mitten in der Wiederholung neu ----------
  {
    pub(devR, ST, "17");
    n = up(devR, f);
    CHECK(gw.receive(f, n, -80, 7.0f, now) == Gw::RX_OK);
    uint32_t eOld = gw.downEpoch(0);
    answer(gw, dn);  // geht verloren, dann fällt das Gateway aus
    static Gw gwB;
    gwB.begin(DEVS, 3, "gateway", "sketchyard_gateway", "homeassistant", &io, false);
    restoreAll(gwB, io);
    CHECK(gwB.guard(0).last() == L::get32(f + 9) && gwB.downEpoch(0) == eOld);
    devR.windowClosed();
    CHECK(devR.retryDue());
    devR.retried();
    size_t s0 = io.from("neu");
    CHECK(gwB.receive(devR.retryFrame(), devR.retryLen(), -80, 7.0f, now) == Gw::RX_REPEAT && io.from("neu") == s0);
    CHECK(gwB.downEpoch(0) != eOld && io.ctrs[gwB.id(0)].down == gwB.downEpoch(0));  // andere Nonce als vor dem Ausfall
    dl = answer(gwB, dn);
    CHECK(dl == ACK_ONLY && devR.receive(dn, dl, onMsg, nullptr) == Core::RX_OK && !devR.unconfirmed());
    devR.windowClosed();
    // nach dem Neustart wieder ein normaler Austausch
    pub(devR, ST, "18");
    CHECK(roundTrip(devR, gwB));
  }

  // ---------- Zähler-Reservierung: Wiederholung braucht keinen neuen Zähler ----------
  {
    static Core d3;
    d3.begin("drei", "homeassistant", kD);
    d3.setCounters(0x33330001u, 1, 0, saveUpMaybe, saveTrue, nullptr);
    upOk = true;
    d3.publish("sketchyard/drei/x", (const uint8_t*)"0", 1, false, now);
    CHECK(roundTrip(d3, gw) && d3.gwAck());  // Zähler 1, reserviert bis 65
    for (int i = 0; i < 62; i++) {  // Zähler 2..63 gehen verloren (vor der Bestätigung keine Wiederholung)
      d3.publish("sketchyard/drei/x", (const uint8_t*)"1", 1, false, now);
      up(d3, f);
      d3.windowClosed();
      if (d3.retryDue()) d3.retryBlocked();
    }
    d3.publish("sketchyard/drei/x", (const uint8_t*)"2", 1, false, now);
    CHECK(roundTrip(d3, gw) && d3.upCounter() == 65);  // Zähler 64
    upOk = false;  // Flash streikt ab jetzt
    d3.publish("sketchyard/drei/x", (const uint8_t*)"3", 1, false, now);
    CHECK(d3.stage() && d3.seal(f) == 0);  // Zähler 65 nicht gesichert → nicht senden
    upOk = true;
    n = d3.seal(f);  // jetzt
    CHECK(n && L::get32(f + 9) == 65);
    upOk = false;
    d3.windowClosed();
    CHECK(d3.retryDue());  // Wiederholung: dieselben Bytes, kein neuer Zähler, kein Flash
    d3.retried();
    CHECK(gw.receive(d3.retryFrame(), d3.retryLen(), -80, 7.0f, now) == Gw::RX_OK);  // erste Sendung ging verloren
    dl = answer(gw, dn);
    CHECK(d3.receive(dn, dl, onMsg, nullptr) == Core::RX_OK && !d3.unconfirmed() && d3.repeated() == 1);
    d3.windowClosed();
    upOk = true;
  }

  // ---------- Mischbetrieb 1+2: altes Gerät (0.14.0) ↔ neues Gateway ----------
  {
    static OCore od;
    od.begin("alt", "homeassistant", kA);
    od.setCounters(0x55550001u, 1, 0, saveTrue, saveTrue, nullptr);
    od.hello("0.14.0", "1", now);
    od.subscribe("sketchyard/alt/ha/+/c/#", now);
    std::string disc = "{\"name\":\"T\",\"dev\":{\"ids\":[\"sketchyard_alt\"]}";
    while (disc.size() < 600) disc += ",\"x\":\"0123456789\"";
    disc += "}";
    od.publish("homeassistant/sensor/sketchyard_alt/t/config", (const uint8_t*)disc.data(), disc.size(), true, now);
    int first = 1;
    while ((n = up(od, f))) {
      CHECK(gw.receive(f, n, -80, 7.0f, now) == (first ? Gw::RX_NEW_EPOCH : Gw::RX_OK));
      CHECK(gw.stageReply() == 0);  // altes Gerät: ohne Befehl keine Antwort
      first = 0;
    }
    const Pub* c = io.find("homeassistant/sensor/sketchyard_alt/t/config");
    CHECK(c && c->payload.size() > disc.size());  // Fragmente der alten Größe zusammengesetzt (+ via_device)
    CHECK(gw.message("sketchyard/alt/ha/licht/c/set", "ON") && gw.pending(1) == 1);
    opub(od, "sketchyard/alt/ha/t/state", "1");
    n = up(od, f);
    CHECK(gw.receive(f, n, -80, 7.0f, now) == Gw::RX_OK);
    CHECK(gw.stageReply() > 0);  // nur der Befehl, kein ACK-Satz
    dl = gw.sealReply(dn);
    gw.replyDone(true);
    CHECK(gw.pending(1) == 0);  // altes Gerät: gesendet = zugestellt (wie 0.14.0)
    got.clear();
    CHECK(od.receive(dn, dl, onMsg, nullptr) == OCore::RX_OK && got.size() == 1 && got[0].payload == "ON");
    CHECK(gw.receive(f, n, -80, 7.0f, now) == Gw::RX_REPLAY && gw.repeated(1) == 0);  // ohne ACK nie „Duplikat“
  }

  // ---------- Mischbetrieb 3+4: neues Gerät ↔ altes Gateway (0.14.0) ----------
  {
    static OIo oio;
    static OGw og;
    og.begin(ODEVS, 2, "gateway", "sketchyard_gateway", "homeassistant", &oio, false);
    static Core nd;
    nd.begin("neu", "homeassistant", kN);
    nd.setCounters(0x66660001u, 1, 0, saveTrue, saveTrue, nullptr);
    nd.hello("0.15.0", "1", now);
    nd.subscribe("sketchyard/neu/ha/+/c/#", now);
    std::string disc = "{\"name\":\"T\",\"dev\":{\"ids\":[\"sketchyard_neu\"]}";
    while (disc.size() < 600) disc += ",\"x\":\"0123456789\"";
    disc += "}";
    nd.publish("homeassistant/sensor/sketchyard_neu/t/config", (const uint8_t*)disc.data(), disc.size(), true, now);
    int first = 1, frames = 0;
    while ((n = up(nd, f))) {
      CHECK(og.receive(f, n, -80, 7.0f, now) == (first ? OGw::RX_NEW_EPOCH : OGw::RX_OK));  // ACK-Satz wird übersprungen
      CHECK(og.stageReply() == 0);  // altes Gateway: keine Bestätigung
      nd.windowClosed();
      CHECK(!nd.retryDue() && !nd.unconfirmed());  // nie bestätigt → keine Wiederholung, nicht verloren
      first = 0;
      frames++;
    }
    CHECK(frames >= 4 && nd.lost() == 0 && nd.repeated() == 0);
    const Pub* c = oio.find("homeassistant/sensor/sketchyard_neu/t/config");
    CHECK(c && c->payload.size() > disc.size());  // kleinere Fragmente vom alten Gateway zusammengesetzt
    CHECK(og.message("sketchyard/neu/ha/licht/c/set", "ON"));
    pub(nd, ST, "1");
    n = up(nd, f);
    CHECK(og.receive(f, n, -80, 7.0f, now) == OGw::RX_OK && oio.find(ST) && oio.find(ST)->payload == "1");
    dl = answer(og, dn);
    got.clear();
    CHECK(dl && nd.receive(dn, dl, onMsg, nullptr) == Core::RX_OK && got.size() == 1 && got[0].payload == "ON");
    CHECK(nd.unconfirmed() && !nd.gwAck());  // Downlink ohne ACK bestätigt nichts
    nd.windowClosed();
    CHECK(!nd.retryDue() && nd.lost() == 0);
    // Abfrage-Rahmen am alten Gateway: angenommen, ohne Befehl keine Antwort
    nd.poll();
    n = up(nd, f);
    CHECK(og.receive(f, n, -80, 7.0f, now) == OGw::RX_OK && og.stageReply() == 0);
    nd.windowClosed();
  }

  printf("%d Prüfungen, %d Fehler\n", checks, fails);
  return fails ? 1 : 0;
}
