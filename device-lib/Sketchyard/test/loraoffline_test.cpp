// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
// Host-Test LoRa-Gateway ohne Broker (1.1.1): Discovery, die ein Funkgerät in dieser Zeit sendet, darf nicht
// verloren gehen. Teil 1 zeigt das Verhalten der Geräte (auch 1.1.0), ab Teil 2 fordert das Gateway sie neu an:
// nur gehörte Geräte, eines nach dem anderen, mit Mindestabstand, Befehle aus HA haben Vorrang; Merker überlebt
// den Neustart; Lücke bis zum bemerkten Abbruch; online/offline nach dem Verbinden.
//   g++ -std=gnu++17 -Wall -Wextra -I../src loraoffline_test.cpp -o /tmp/loraoffline_test && /tmp/loraoffline_test
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <functional>
#include <map>
#include <memory>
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
using Gw = L::Gateway<3, 4096, 2>;
static const uint32_t MIN = 60000;
static const char* NETKEY = "8f1e2d3c4b5a69788796a5b4c3d2e1f0";  // Testwert, kein echter Schlüssel
static const L::GwDevice DEVS[] = {{"neu", "000102030405060708090a0b0c0d0e0f", "sketchyard_neu", "Neu"},
                                   {"zwei", "101112131415161718191a1b1c1d1e1f", "sketchyard_zwei", "Zwei"},
                                   {"drei", "202122232425262728292a2b2c2d2e2f", "sketchyard_drei", "Drei"}};
static uint32_t now = 1000;

struct Io : L::GwIo {
  bool online = true;
  std::map<std::string, std::string> kept;  // retained am Broker
  std::map<std::string, int> count;
  std::map<uint32_t, uint8_t> miss;
  int missWrites = 0;
  uint32_t rng = 0x2468ACE1u;
  uint32_t random32() override { return rng ^= rng << 13, rng ^= rng >> 17, rng ^= rng << 5, rng; }
  bool publish(const char* t, const uint8_t* p, size_t l, bool) override {
    if (!online) return false;  // wie loragw_radio.h: beginPublish ohne Verbindung
    kept[t] = std::string((const char*)p, l), count[t]++;
    return true;
  }
  bool subscribe(const char*) override { return online; }
  bool saveGuard(uint32_t, const L::UpGuard::State&) override { return true; }
  bool saveCounter(uint32_t, uint32_t, uint32_t, uint32_t) override { return true; }
  bool saveSubs(uint32_t, const char*, size_t) override { return true; }
  bool saveDyn(uint32_t, const char*, size_t) override { return true; }
  bool saveDynList(const uint32_t*, size_t) override { return true; }
  bool saveVer(uint32_t, uint8_t) override { return true; }
  bool saveMiss(uint32_t d, uint8_t on) override {
    missWrites++;
    if (on)
      miss[d] = on;
    else
      miss.erase(d);
    return true;
  }
  std::string get(const std::string& t) const {
    auto i = kept.find(t);
    return i == kept.end() ? "" : i->second;
  }
};
static bool save(uint32_t, void*) { return true; }

/** Funkgerät mit echtem Protokollkern; antwortet auf „discovery“ wie Sketchyard.h (Test mit der echten Ha-Klasse:
 *  loraofflineha_test.cpp). */
struct Node {
  Core c;
  std::string name, cfg, cmd, js;
  int asked = 0;
  bool deaf = false;              // hört das Gateway nicht
  std::vector<std::string> got;   // Befehle in der Reihenfolge des Eintreffens
  Node(const char* n, const uint8_t k[16], uint16_t net = 0) : name(n) {
    cfg = "homeassistant/sensor/sketchyard_" + name + "/temp/config", cmd = "sketchyard/" + name + "/dev/cmd";
    js = "{\"name\":\"T\",\"stat_t\":\"sketchyard/" + name + "/ha/temp/s/st\",\"dev\":{\"ids\":[\"sketchyard_" + name + "\"]}}";
    if (net)
      c.beginV2(n, "homeassistant", k, net);
    else
      c.begin(n, "homeassistant", k);
    c.setCounters(0x11110001u, 1, 0, save, save, nullptr);
  }
  void discovery() { c.publish(cfg.c_str(), (const uint8_t*)js.data(), js.size(), true, now); }
  static void msg(const char* t, const char* p, void* ctx) {
    Node& n = *(Node*)ctx;
    n.got.push_back(std::string(t + 12 + n.name.size()) + "=" + p);
    if (n.cmd == t && !strcmp(p, "discovery")) n.asked++, n.discovery();
  }
};
struct Bench {
  Io& io;
  std::unique_ptr<Gw> g{new Gw};
  Bench(Io& i, bool boot = true) : io(i) {
    g->begin(DEVS, 3, "gateway", "sketchyard_gateway", "homeassistant", &io, false, NETKEY);
    g->loop(now, 60 * MIN);  // Uhr des Tests läuft beim Neustart weiter
    for (size_t k = 0; k < g->count(); k++) g->restoreMiss(k, io.miss.count(g->storeId(k)) ? io.miss[g->storeId(k)] : 0);
    if (boot && io.online) g->connected();
  }
  /** Ein Rahmen und die Antwort darauf. */
  void air(Node& n, const uint8_t* f, size_t l) {
    uint8_t dn[L::MAX_FRAME];
    if (g->receive(f, l, -80, 7.0f, now) < 0) return;
    size_t a = g->stageReply() ? g->sealReply(dn) : 0;
    if (!a) return;
    g->replyDone(true);
    if (!n.deaf) n.c.receive(dn, a, &Node::msg, &n);
  }
  /** Alles Wartende des Geräts senden, mit Wiederholungen. */
  void drain(Node& n) {
    uint8_t f[L::MAX_FRAME];
    while (n.c.stage()) {
      size_t l = n.c.seal(f);
      air(n, f, l);
      for (n.c.windowClosed(); n.c.retryDue(); n.c.windowClosed()) {
        l = n.c.retryLen();
        memcpy(f, n.c.retryFrame(), l);
        n.c.retried();
        air(n, f, l);
      }
    }
  }
  void start(Node& n) {
    n.c.hello("1.1.0", "1", now, n.name.c_str(), n.name.c_str(), ("sketchyard_" + n.name).c_str());
    n.c.subscribe(n.cmd.c_str(), now);
    n.c.subscribe(("sketchyard/" + n.name + "/ha/+/c/#").c_str(), now);
    drain(n);
  }
  void poll(Node& n) { n.c.poll(), drain(n); }
  void wait(uint32_t ms) { now += ms, g->loop(now, 60 * MIN); }
  void broker(bool on) {
    io.online = on;
    if (on)
      g->connected();
    else
      g->disconnected();
  }
  /** Discovery ohne Broker senden. */
  void lose(Node& n) { n.discovery(), drain(n); }
};
static uint8_t K[3][16];

static void nodeBehaviour() {  // Teil 1
  Io io;
  Bench b(io);
  Node n("neu", K[0]);
  uint8_t f[L::MAX_FRAME];
  b.start(n);
  // Rahmen ohne Antwort: 3 Sendungen, dann ist der Inhalt weg, danach keine Wiederholung mehr
  n.discovery();
  int sends = 0;
  CHECK(n.c.stage());
  n.c.seal(f), sends++;
  for (n.c.windowClosed(); n.c.retryDue(); n.c.windowClosed()) n.c.retried(), sends++;
  CHECK(sends == 3 && n.c.lost() == 1 && !n.c.gwAck() && !n.c.stage());
  n.discovery();
  CHECK(n.c.stage());
  n.c.seal(f);
  n.c.windowClosed();
  CHECK(!n.c.retryDue() && !n.c.stage() && io.get(n.cfg).empty());
  // auf den Befehl „discovery“ (seit 0.10) sendet es alles neu
  CHECK(b.g->message(n.cmd.c_str(), "discovery"));
  b.poll(n);
  CHECK(n.asked == 1 && !io.get(n.cfg).empty() && !b.g->pending(0) && !io.missWrites);
}

static void basic() {
  Io io;
  Bench b(io);
  Node n("neu", K[0]);
  b.start(n);
  b.broker(false);
  uint32_t l0 = n.c.lost();
  b.lose(n);
  b.lose(n);
  CHECK(n.c.lost() == l0 && !n.c.unconfirmed());  // bestätigt, das Gerät hält sie für zugestellt
  CHECK(io.get(n.cfg).empty() && b.g->discoveryMissing(0) && io.missWrites == 1);  // Flash nur beim Wechsel
  b.wait(MIN), b.poll(n);
  CHECK(!b.g->pending(0));  // ohne Broker keine Anforderung
  b.broker(true);
  CHECK(!b.g->pending(0));  // erst wenn das Gerät wieder gehört wurde
  for (int i = 0; i < 12; i++) b.wait(10 * MIN), b.poll(n);
  CHECK(!io.get(n.cfg).empty() && n.asked == 1 && !b.g->discoveryMissing(0) && io.miss.empty() && io.missWrites == 3);  // fehlt, angefordert, erledigt
  CHECK(io.get("sketchyard/gateway/lora/neu").find("\"waiting\":0") != std::string::npos);
}

static void restart() {  // Merker überlebt den Neustart; ohne Kenntnis kein online/offline
  Io io;
  Node n("neu", K[0]);
  {
    Bench b(io);
    b.start(n);
    b.broker(false);
    b.lose(n);
  }
  io.kept.clear();
  io.online = false;
  Bench b(io);
  CHECK(b.g->discoveryMissing(0));
  b.broker(true);
  for (const char* d : {"neu", "zwei", "drei"}) CHECK(io.get(std::string("sketchyard/") + d + "/dev/avail").empty());
  b.start(n);  // (Test ohne gespeicherte Abos)
  CHECK(io.get("sketchyard/neu/dev/avail") == "online");
  b.poll(n);
  CHECK(n.asked == 1 && !io.get(n.cfg).empty());
  b.poll(n);
  CHECK(!b.g->discoveryMissing(0) && io.miss.empty());
}

static void restartAsked() {  // schon angefordert: Der Mindestabstand gilt auch nach dem Neustart des Gateways
  Io io;
  Node n("neu", K[0]);
  n.deaf = true;
  std::unique_ptr<Bench> b(new Bench(io));
  b->start(n);
  b->broker(false), b->lose(n);
  CHECK(io.miss[b->g->storeId(0)] == 1);  // nur gemerkt
  b->broker(true);
  b->wait(MIN), b->poll(n);
  CHECK(io.miss[b->g->storeId(0)] == 2 && b->g->discoveryMissing(0));
  b.reset(new Bench(io));
  CHECK(b->g->discoveryMissing(0));
  n.deaf = false;
  b->wait(1000);
  b->start(n);
  int w = io.missWrites;
  for (int i = 0; i < 27; i++) b->wait(MIN), b->poll(n);
  CHECK(!n.asked && b->g->discoveryMissing(0) && io.missWrites == w);
  for (int i = 0; i < 5; i++) b->wait(MIN), b->poll(n);
  CHECK(n.asked == 1 && !b->g->discoveryMissing(0) && io.miss.empty() && !io.get(n.cfg).empty());
}

static void several() {  // eines nach dem anderen; totes Gerät hält die anderen nicht auf
  Io io;
  Bench b(io);
  Node n0("neu", K[0]), n1("zwei", K[1]), n2("drei", K[2]);
  for (Node* n : {&n0, &n1, &n2}) b.start(*n);
  b.broker(false);
  for (Node* n : {&n0, &n1, &n2}) b.lose(*n);
  b.broker(true);
  b.wait(MIN);
  b.poll(n0), b.poll(n1);  // beide im selben Augenblick gehört
  CHECK(n0.asked == 1 && n1.asked == 0 && !b.g->pending(1));
  b.wait(MIN / 2);
  b.poll(n1);
  CHECK(n1.asked == 0);  // das erste ist noch dran
  b.wait(2 * MIN);
  b.poll(n1);
  CHECK(n1.asked == 1);
  // n2 schweigt: nichts gesendet, nichts verfallen, kein Eintrag wartet
  for (int i = 0; i < 100; i++) b.wait(10 * MIN), b.poll(n0), b.poll(n1);
  CHECK(!b.g->pending(2) && !b.g->commandsLost(2) && b.g->discoveryMissing(2) && b.g->downlinks(2) > 0);
  CHECK(io.get("sketchyard/drei/dev/avail") == "offline");
  CHECK(n0.asked == 1 && n1.asked == 1);
  b.poll(n2);  // wieder da
  CHECK(n2.asked == 1 && !io.get(n2.cfg).empty());
  // gefragtes Gerät antwortet nicht: das nächste kommt trotzdem dran
  b.broker(false);
  b.lose(n0), b.lose(n1);
  b.broker(true);
  b.wait(40 * MIN);
  n0.deaf = true;
  uint8_t f[L::MAX_FRAME];
  n0.c.poll(), n0.c.stage();
  b.air(n0, f, n0.c.seal(f));
  CHECK(b.g->pending(0) == 1);
  b.wait(MIN + 1000);
  b.poll(n1);
  CHECK(n1.asked == 2);
}

static void userFirst() {
  Io io;
  Bench b(io);
  Node n("neu", K[0]);
  b.start(n);
  char t[64];
  auto user = [&](int i, const char* v) {
    snprintf(t, sizeof t, "sketchyard/neu/ha/e%d/c/st", i);
    CHECK(b.g->message(t, v));
  };
  auto lose = [&] { b.broker(false), b.lose(n), b.broker(true), b.wait(40 * MIN), n.got.clear(), n.asked = 0; };
  uint8_t f[L::MAX_FRAME];
  auto heardOnly = [&] { n.c.poll(), n.c.stage(); b.g->receive(f, n.c.seal(f), -80, 7, now), n.c.windowClosed(); };  // gehört, Antwort fällt aus
  // Warteschlange voll mit Befehlen: die Anforderung bekommt keinen Platz, nichts geht verloren
  lose();
  for (int i = 0; i < 6; i++) user(i, "ON");
  heardOnly();
  b.g->skipReply();
  CHECK(b.g->pending(0) == 6);
  while (n.c.retryDue()) n.c.retried(), n.c.windowClosed();
  b.poll(n);
  CHECK(n.got.size() == 6 && !n.asked);
  b.poll(n), b.poll(n);
  CHECK(n.asked == 1 && !b.g->dropped());
  // Anforderung wartet schon: der sechste Befehl verdrängt sie, sie kommt später ohne Mindestabstand wieder
  lose();
  heardOnly();
  b.g->skipReply();
  while (n.c.retryDue()) n.c.retried(), n.c.windowClosed();
  CHECK(b.g->pending(0) == 1);
  b.wait(1000);
  CHECK(io.get("sketchyard/gateway/lora/neu").find("\"waiting\":0") != std::string::npos);  // zählt nicht als Befehl aus HA
  user(0, "ON"), user(1, "ON");
  b.poll(n);
  CHECK(n.got.size() == 3 && n.got[0] == "ha/e0/c/st=ON" && n.got[1] == "ha/e1/c/st=ON" && n.got[2] == "dev/cmd=discovery");  // zuletzt im Rahmen
  lose();
  heardOnly();
  b.g->skipReply();
  while (n.c.retryDue()) n.c.retried(), n.c.windowClosed();
  for (int i = 0; i < 6; i++) user(i, "OFF");
  CHECK(b.g->pending(0) == 6 && !b.g->dropped());
  b.poll(n);
  CHECK(n.got.size() == 6 && !n.asked && b.g->discoveryMissing(0));
  b.poll(n), b.poll(n);
  CHECK(n.asked == 1 && !b.g->discoveryMissing(0));
  // gleiches Topic: „restart“ ersetzt die Anforderung, nie beide nebeneinander; der Merker bleibt
  lose();
  heardOnly();
  b.g->skipReply();
  while (n.c.retryDue()) n.c.retried(), n.c.windowClosed();
  CHECK(b.g->message(n.cmd.c_str(), "restart") && b.g->pending(0) == 1);
  b.poll(n);
  CHECK(n.got.size() == 1 && n.got[0] == "dev/cmd=restart" && b.g->discoveryMissing(0));
  b.poll(n), b.poll(n);
  CHECK(n.asked == 1 && !b.g->discoveryMissing(0));
  // … und umgekehrt: „restart“ wartet, die Anforderung kommt danach
  lose();
  CHECK(b.g->message(n.cmd.c_str(), "restart"));
  b.poll(n);
  CHECK(n.got.size() == 1 && n.got[0] == "dev/cmd=restart");
  b.poll(n), b.poll(n);
  CHECK(n.asked == 1);
  // Befehl auf demselben Topic, während der Rahmen mit der Anforderung gerade gesendet wird: Der Mindestabstand
  // zählt trotzdem ab diesem Rahmen
  lose();
  uint8_t dn[L::MAX_FRAME];
  heardOnly();
  size_t a = b.g->stageReply() ? b.g->sealReply(dn) : 0;
  CHECK(a && b.g->message(n.cmd.c_str(), "state"));
  b.g->replyDone(true);
  n.c.receive(dn, a, &Node::msg, &n), b.drain(n);
  CHECK(n.asked == 1);
  for (int i = 0; i < 25; i++) b.wait(MIN), b.poll(n);
  CHECK(n.asked == 1 && n.got.size() == 2 && n.got[1] == "dev/cmd=state");
  CHECK(!b.g->commandsLost(0) && !b.g->dropped());
}

static void flapping() {  // Broker flattert: höchstens eine Runde je 30 min
  Io io;
  Bench b(io);
  Node n("neu", K[0]);
  b.start(n);
  b.broker(false);
  b.lose(n);
  for (int i = 0; i < 180; i++) {  // 3 h, jede Minute weg und wieder da
    b.broker(true);
    b.wait(MIN / 2);
    b.poll(n);
    b.wait(MIN / 2);
    b.broker(false);
  }
  CHECK(n.asked >= 5 && n.asked <= 7);
  CHECK(io.missWrites <= 2 * n.asked + 2);
  b.broker(true);
  for (int i = 0; i < 6; i++) b.wait(10 * MIN), b.poll(n);
  CHECK(!b.g->discoveryMissing(0) && !io.get(n.cfg).empty());
}

static void gap() {  // Abbruch wird erst nach 45 s bemerkt
  for (uint32_t age : {5000u, 46000u, 120000u}) {
    Io io;
    Bench b(io);
    Node n("neu", K[0]), m("zwei", K[1]);
    b.start(n), b.start(m);
    n.discovery(), b.drain(n);
    CHECK(!b.g->discoveryMissing(0));
    b.wait(age);
    b.broker(false);
    CHECK(b.g->discoveryMissing(0) == (age < 60000) && !b.g->discoveryMissing(1));
    b.broker(true);
    b.wait(MIN), b.poll(n), b.poll(n);
    CHECK(n.asked == (age < 60000 ? 1 : 0) && !b.g->discoveryMissing(0));
    // Abbruch und neue Verbindung zwischen zwei Durchläufen, disconnected() kam nie
    n.discovery(), b.drain(n);
    b.wait(1000), b.g->connected();
    CHECK(b.g->discoveryMissing(0) && !b.g->discoveryMissing(1));
  }
}

static void avail() {
  Io io;
  Bench b(io);
  Node n("neu", K[0]), m("zwei", K[1]);
  b.start(n), b.start(m);
  CHECK(io.get("sketchyard/neu/dev/avail") == "online");
  b.broker(false);
  for (int i = 0; i < 7; i++) b.wait(10 * MIN), b.poll(m);
  io.count.clear();
  b.broker(true);
  CHECK(io.get("sketchyard/neu/dev/avail") == "offline" && io.get("sketchyard/zwei/dev/avail") == "online");
  CHECK(io.count["sketchyard/neu/dev/avail"] == 1 && !io.count.count("sketchyard/drei/dev/avail"));  // nie gehört
  b.poll(n);
  CHECK(io.get("sketchyard/neu/dev/avail") == "online");
  // ohne Broker wieder da
  b.wait(61 * MIN);
  CHECK(io.get("sketchyard/neu/dev/avail") == "offline");
  b.broker(false);
  b.poll(n);
  b.broker(true);
  CHECK(io.get("sketchyard/neu/dev/avail") == "online");
}

static void deafNode() {  // Anforderung kommt nie an: verfällt, zählt nicht als verlorener Befehl, später erneut
  Io io;
  Bench b(io);
  Node n("neu", K[0]);
  b.start(n);
  b.broker(false), b.lose(n), b.broker(true);
  n.deaf = true;
  uint32_t t0 = now, d0 = b.g->downlinks(0);
  int waiting = 0;
  for (int i = 0; i < 60; i++) b.wait(MIN), b.poll(n), waiting += (int)b.g->pending(0);
  CHECK(now - t0 == 60 * MIN && b.g->downlinks(0) > d0);
  CHECK(!b.g->commandsLost(0) && b.g->discoveryMissing(0) && waiting <= 15);  // zwei bis drei Runden zu je 5 Sendungen
  n.deaf = false;
  for (int i = 0; i < 40; i++) b.wait(MIN), b.poll(n);
  CHECK(n.asked == 1 && !b.g->discoveryMissing(0));
}

static void lostAgain() {  // Broker geht weg, während das Gerät antwortet
  Io io;
  Bench b(io);
  Node n("neu", K[0]);
  b.start(n);
  b.broker(false), b.lose(n), b.broker(true);
  b.wait(MIN);
  n.c.poll(), n.c.stage();
  uint8_t f[L::MAX_FRAME];
  b.air(n, f, n.c.seal(f));  // Anforderung angekommen, Discovery wartet im Gerät
  CHECK(n.asked == 1);
  io.online = false;  // weg, aber noch nicht bemerkt: Bestätigung und Discovery im selben Rahmen
  b.drain(n);
  CHECK(b.g->discoveryMissing(0) && io.miss.size() == 1);
  b.g->disconnected();
  b.broker(true);
  b.wait(31 * MIN), b.poll(n), b.poll(n);
  CHECK(n.asked == 2 && !b.g->discoveryMissing(0) && !io.get(n.cfg).empty());
}

static void oldNode() {  // 0.14: Rahmen ohne ACK, Gesendetes gilt als zugestellt
  Io io;
  Bench b(io);
  Node n("neu", K[0]);
  uint32_t ctr = 1;
  uint8_t p[L::MAX_PLAIN], f[L::MAX_FRAME], dn[L::MAX_FRAME];
  auto send = [&](std::function<void(L::Writer&)> fn) {
    L::Writer w(p, sizeof p);
    fn(w);
    b.g->receive(f, L::seal(K[0], L::devId("neu"), 7, ctr++, L::Up, p, w.len(), f), -80, 7, now);
    size_t a = b.g->stageReply() ? b.g->sealReply(dn) : 0;
    if (a) b.g->replyDone(true);
    return a;
  };
  send([&](L::Writer& w) { w.rec(L::HELLO, (const uint8_t*)"0.14\0001", 6), w.rec(L::SUB, (const uint8_t*)n.cmd.data(), n.cmd.size()); });
  b.broker(false);
  send([&](L::Writer& w) { w.pub(n.cfg.c_str(), n.js.c_str(), true); });
  CHECK(b.g->discoveryMissing(0));
  b.broker(true);
  b.wait(MIN);
  size_t a = send([&](L::Writer& w) { w.pub("sketchyard/neu/x", "1", false); });
  CHECK(a && !b.g->pending(0) && !b.g->discoveryMissing(0));
}

static void moves() {  // Umstieg auf v2 nimmt den Merker mit; vergessen löscht ihn; Sketch ohne cmd-Abo
  Io io;
  Bench b(io);
  uint16_t net = b.g->netId();
  {
    Node n("neu", K[0]);
    b.start(n);
    b.broker(false), b.lose(n), b.broker(true);
    CHECK(io.miss.count(L::devId("neu")));
    Node v2("neu", K[0], net);
    uint8_t f[L::MAX_FRAME];
    v2.c.poll(), v2.c.stage();
    b.air(v2, f, v2.c.seal(f));  // erster v2-Rahmen: Gerät wechselt den Platz, Anforderung geht raus
    CHECK(b.g->version(0) == 2 && b.g->discoveryMissing(0) && io.miss.size() == 1 && io.miss.count(b.g->storeId(0)));
    b.drain(v2);
    CHECK(v2.asked == 1 && !b.g->discoveryMissing(0) && io.miss.empty());
  }
  uint8_t master[16], k[16];
  L::hexKey(NETKEY, master);
  uint32_t id = L::devId2(net, "gelernt");
  L::kdf2(master, id, k);
  Node g("gelernt", k, net);
  b.start(g);
  CHECK(b.g->learned(3) && b.g->bound(3));
  b.broker(false), b.lose(g), b.broker(true);
  CHECK(b.g->discoveryMissing(3) && io.miss.count(id));
  char h[9];
  snprintf(h, sizeof h, "%08lx", (unsigned long)id);
  b.g->message("sketchyard/gateway/lora/forget/set", h);
  CHECK(!b.g->used(3) && !b.g->discoveryMissing(3) && !io.miss.count(id));
  Node s("zwei", K[1]);  // meldet dev/cmd nicht an: nie gefragt
  s.c.hello("x", "1", now), b.drain(s);
  b.broker(false), b.lose(s), b.broker(true);
  for (int i = 0; i < 3; i++) b.wait(40 * MIN), b.poll(s);
  CHECK(!b.g->pending(1) && b.g->discoveryMissing(1));
  CHECK(!b.g->saveErrors());
}

static void beforeGateway() {  // Gerät lief schon, bevor es das Gateway gab: Discovery nach dem Lernen nachfordern
  uint8_t master[16], k[16];
  L::hexKey(NETKEY, master);
  for (bool early : {true, false}) {
    Io io;
    Bench b(io);
    uint16_t net = b.g->netId();
    uint32_t id = L::devId2(net, "gelernt");
    L::kdf2(master, id, k);
    Node n("gelernt", k, net);
    if (early) {
      b.poll(n);  // läuft längst: das erste gehörte Paket ist kein HELLO
      CHECK(b.g->learned(3) && !b.g->bound(3) && n.c.takeHelloReq() && !b.g->discoveryMissing(3));
    }
    b.start(n);
    CHECK(b.g->bound(3));
    if (!early) n.discovery();
    for (int i = 0; i < 40; i++) b.wait(MIN), b.poll(n);
    CHECK(n.asked == (early ? 1 : 0) && !io.get(n.cfg).empty());  // normaler Start: keine Nachforderung
    CHECK(!b.g->discoveryMissing(3) && io.miss.empty() && !b.g->saveErrors());
  }
}

int main() {
  for (int i = 0; i < 3; i++) L::hexKey(DEVS[i].key, K[i]);
  nodeBehaviour();
  basic();
  restart();
  restartAsked();
  several();
  userFirst();
  flapping();
  gap();
  avail();
  deafNode();
  lostAgain();
  oldNode();
  moves();
  beforeGateway();
  printf("loraoffline: %d Prüfungen, %d Fehler\n", checks, fails);
  return fails ? 1 : 0;
}