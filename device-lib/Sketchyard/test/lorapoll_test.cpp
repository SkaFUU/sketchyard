// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
// Host-Test 1.3 LoRa-Befehle: zyklische Abfrage (kein Flash-Schreiben am Gateway, keine Wiederholung, nicht als
// verloren gezählt), Vorgabe des Gateways in der Bestätigung, altes Gateway ohne Vorgabe, Befehl bis zur
// Bestätigung mit einstellbarer Zeit, HELLO behält nie gesendete Befehle, Gateway-Neustart mit ungesicherten
// Abfragen (Mitschnitt bekommt keine Befehle und bestätigt keine, keine Downlink-Nonce doppelt), Diagnose gedrosselt.
//   g++ -std=gnu++17 -Wall -Wextra -I../src lorapoll_test.cpp -o /tmp/lorapoll_test && /tmp/lorapoll_test
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <map>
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
using Core = L::Core<4096>;
using Gw = L::Gateway<4>;

static const char* KEY = "000102030405060708090a0b0c0d0e0f";
static const L::GwDevice DEVS[] = {{"neu", KEY, "sketchyard_neu", "Neu"}};
static const char* SET = "sketchyard/neu/ha/licht/c/set";
static const char* ST = "sketchyard/neu/ha/t/state";

struct Io : L::GwIo {
  struct Ctr {
    uint32_t epoch, ctr, down;
  };
  std::map<uint32_t, L::UpGuard::State> guards;
  std::map<uint32_t, Ctr> ctrs;
  std::map<uint32_t, std::string> subStore;
  int saves = 0, stats = 0;
  uint32_t rng = 0x2468ACE1u;
  uint32_t random32() override {
    rng ^= rng << 13, rng ^= rng >> 17, rng ^= rng << 5;
    return rng;
  }
  bool publish(const char* t, const uint8_t*, size_t, bool) override {
    stats += !strcmp(t, "sketchyard/gateway/lora/neu");
    return true;
  }
  bool subscribe(const char*) override { return true; }
  bool saveGuard(uint32_t d, const L::UpGuard::State& s) override { return saves++, guards[d] = s, true; }
  bool saveCounter(uint32_t d, uint32_t e, uint32_t c, uint32_t down) override { return saves++, ctrs[d] = {e, c, down}, true; }
  bool saveSubs(uint32_t d, const char* b, size_t l) override { return saves++, subStore[d] = std::string(b, l), true; }
};
static Io io;
static uint8_t key[16];
static uint32_t now = 1000, upSaved = 0, downSaved = 0;
static bool saveUp(uint32_t v, void*) { return upSaved = v, true; }
static bool saveDown(uint32_t v, void*) { return downSaved = v, true; }
static std::vector<std::string> got;
static void onMsg(const char*, const char* p, void*) { got.push_back(p); }

static uint8_t f[L::MAX_FRAME], dn[L::MAX_FRAME];
static size_t n, dl;
static const size_t ACK_ONLY = L::HDR + L::ACK_DOWN + L::TAG;

/** Jede Nonce (Downlink-Epoche + Zähler) darf nur zu einem einzigen Rahmen gehören. */
static std::map<std::string, std::string> nonces;
static void noteNonce(const uint8_t* fr, size_t l) {
  std::string k((const char*)fr + 5, 8), v((const char*)fr, l);
  auto it = nonces.find(k);
  CHECK(it == nonces.end() || it->second == v);
  nonces[k] = v;
}
static size_t up(Core& c) {
  if (!c.stage()) return 0;
  return c.seal(f);
}
static size_t answer(Gw& g) {
  if (!g.stageReply()) return 0;
  size_t l = g.sealReply(dn);
  g.replyDone(true);
  noteNonce(dn, l);
  return l;
}
static void restore(Gw& g) {
  g.begin(DEVS, 1, "gateway", "sketchyard_gateway", "homeassistant", &io, false);
  uint32_t id = g.id(0);
  auto& c = io.ctrs[id];
  auto& s = io.subStore[id];
  g.restore(0, &io.guards[id], c.epoch, c.ctr, c.down, s.data(), s.size());
}
/** Ein Austausch; Rückgabe: Länge der Antwort. heard = die Antwort kommt beim Gerät an. */
static size_t trip(Core& d, Gw& g, bool heard = true) {
  n = up(d);
  if (!n || g.receive(f, n, -80, 7.0f, now) < 0) return 0;
  dl = answer(g);
  if (heard && dl) d.receive(dn, dl, onMsg, nullptr);
  d.windowClosed();
  return dl;
}
static size_t ask(Core& d, Gw& g, bool heard = true) { return d.pollCyclic(), trip(d, g, heard); }

int main() {
  L::hexKey(KEY, key);
  static Gw gw;
  gw.begin(DEVS, 1, "gateway", "sketchyard_gateway", "homeassistant", &io, false);
  gw.setPollS(7);
  static Core dev;
  dev.begin("neu", "homeassistant", key);
  dev.setCounters(0x11110001u, 1, 0, saveUp, saveDown, nullptr);
  CHECK(dev.gwPollS() == 0);
  dev.hello("1.3.0", "1", now);
  dev.subscribe("sketchyard/neu/ha/+/c/#", now);
  CHECK(trip(dev, gw) == ACK_ONLY);
  CHECK(dev.gwPollS() == 7 && dev.gwAck());  // Vorgabe steht in der Bestätigung
  gw.setPollS(1);

  // ---------- Abfrage: klein, ohne Flash am Gateway, Diagnose höchstens alle 30 s ----------
  CHECK(ask(dev, gw) == ACK_ONLY && n == L::HDR + L::ACK_POLL + L::TAG && dev.gwPollS() == 1);
  now += Gw::STATS_MS;
  ask(dev, gw);
  int sv = io.saves, stt = io.stats;
  for (int i = 0; i < 5; i++) {
    now += 5000;
    CHECK(ask(dev, gw) == ACK_ONLY);
  }
  CHECK(io.saves == sv && io.stats == stt && gw.lost(0) == 0);
  now += 5000;
  ask(dev, gw);
  CHECK(io.stats == stt + 1 && io.saves == sv);  // nach 30 s wieder einmal
  dev.publish(ST, (const uint8_t*)"1", 1, false, now);
  trip(dev, gw);
  CHECK(io.saves == sv + 1);  // ein Messwert wird gesichert
  // wartet schon ein Messwert, geht die Abfrage darin auf
  dev.publish(ST, (const uint8_t*)"2", 1, false, now);
  dev.pollCyclic();
  trip(dev, gw);
  CHECK(n > L::HDR + L::ACK_POLL + L::TAG && !dev.pending());

  // ---------- Befehl kommt mit der Abfrage, die nächste bestätigt ihn ----------
  got.clear();
  CHECK(gw.message(SET, "ON", now) && ask(dev, gw) > ACK_ONLY);
  CHECK(got.size() == 1 && got[0] == "ON" && gw.pending(0) == 1);
  stt = io.stats;
  CHECK(ask(dev, gw) == ACK_ONLY && gw.pending(0) == 0 && got.size() == 1);
  CHECK(io.stats == stt + 1);  // Befehl erledigt: gleich gemeldet

  // ---------- Abfrage ohne Antwort: keine Wiederholung, nicht verloren, nur gezählt ----------
  uint32_t lost = dev.lost(), rep = dev.repeated();
  for (int i = 1; i <= 4; i++) {
    dev.pollCyclic();
    CHECK(up(dev) && dev.unconfirmed());
    dev.windowClosed();
    CHECK(!dev.retryDue() && !dev.unconfirmed() && dev.pollMissed() == i);
  }
  CHECK(dev.lost() == lost && dev.repeated() == rep && dev.gwAck());
  CHECK(ask(dev, gw) == ACK_ONLY && dev.pollMissed() == 0);
  // die gewöhnliche Abfrage (Tiefschlaf, Reserve) wird weiter wiederholt – auch wenn eine zyklische schon wartet
  dev.pollCyclic(), dev.poll();
  CHECK(up(dev));
  dev.windowClosed();
  CHECK(dev.retryDue());
  dev.retried();
  CHECK(gw.receive(dev.retryFrame(), dev.retryLen(), -80, 7.0f, now) == Gw::RX_OK);  // erste Sendung ging verloren
  dl = answer(gw);
  CHECK(dev.receive(dn, dl, onMsg, nullptr) == Core::RX_OK && !dev.unconfirmed());
  dev.windowClosed();

  // ---------- Antworten gehen verloren: Befehl bleibt, wird genau einmal ausgeführt ----------
  got.clear();
  gw.message(SET, "OFF", now);
  for (int i = 0; i < 3; i++) CHECK(ask(dev, gw, false) > ACK_ONLY && gw.pending(0) == 1);
  CHECK(ask(dev, gw) > ACK_ONLY && got.size() == 1 && got[0] == "OFF");
  CHECK(ask(dev, gw) == ACK_ONLY && gw.pending(0) == 0 && got.size() == 1);

  // ---------- neuester Wunsch gilt, auch während der alte unterwegs ist ----------
  got.clear();
  gw.message(SET, "A", now);
  ask(dev, gw, false);
  gw.message(SET, "B", now);
  CHECK(gw.pending(0) == 1);
  ask(dev, gw), ask(dev, gw);
  CHECK(got.size() == 1 && got[0] == "B" && gw.pending(0) == 0);

  // ---------- 5 schnelle Sendungen, dann alle 30 s; 0 = bis er ankommt ----------
  gw.setCommandTtl(0);
  got.clear();
  gw.message(SET, "ON", now);
  for (int i = 0; i < Gw::SENDS; i++) CHECK(ask(dev, gw, false) > ACK_ONLY);
  CHECK(ask(dev, gw, false) == ACK_ONLY);
  for (int i = 0; i < 400; i++) {  // > 3 h
    now += Gw::RESEND_MS;
    CHECK(ask(dev, gw, false) > ACK_ONLY);
  }
  CHECK(gw.pending(0) == 1 && gw.commandsLost(0) == 0 && got.empty());
  now += Gw::RESEND_MS;
  ask(dev, gw), ask(dev, gw);
  CHECK(got.size() == 1 && gw.pending(0) == 0);
  // mit Zeit: danach verworfen und gezählt
  gw.setCommandTtl(120000);
  gw.message(SET, "OFF", now);
  for (int i = 0; i < Gw::SENDS; i++) ask(dev, gw, false);
  now += Gw::RESEND_MS;
  ask(dev, gw, false);
  CHECK(gw.pending(0) == 1);
  now += 120000;
  ask(dev, gw);
  CHECK(gw.pending(0) == 0 && gw.commandsLost(0) == 1);

  // Zeit um = nie mehr senden, egal wie oft er schon hinausging (Gerät 3 h außer Reichweite, kein Neustart)
  for (int sends : {0, 2, 5, 7}) {
    uint32_t cl = gw.commandsLost(0);
    got.clear();
    gw.setCommandTtl(3600000);
    gw.loop(now, 600000);
    gw.message(SET, "SPAET", now);
    for (int i = 0; i < sends; i++) now += 1000, ask(dev, gw, false);
    now += 3 * 3600000u;
    CHECK(ask(dev, gw) == ACK_ONLY && ask(dev, gw) == ACK_ONLY);
    CHECK(got.empty() && gw.pending(0) == 0 && gw.commandsLost(0) == cl + 1);
  }
  // … auch wenn das Gerät gar nicht mehr sendet; ein gerade gesendeter wartet noch auf seine Bestätigung
  {
    uint32_t cl = gw.commandsLost(0);
    gw.setCommandTtl(60000);
    gw.loop(now, 600000);
    gw.message(SET, "X", now);
    now += 59000;
    gw.loop(now, 600000);
    CHECK(gw.pending(0) == 1);
    ask(dev, gw);
    now += 5000;
    gw.loop(now, 600000);
    CHECK(gw.pending(0) == 1);
    CHECK(ask(dev, gw) == ACK_ONLY && gw.pending(0) == 0 && gw.commandsLost(0) == cl);  // bestätigt
    gw.message(SET, "Y", now);
    now += 60000;
    gw.loop(now, 600000);
    CHECK(gw.pending(0) == 0 && gw.commandsLost(0) == cl + 1);
  }
  // … auch wenn das Gateway die Antwort ausgelassen hat (Sendezeit, Fenster zu kurz): beim nächsten Paket und in loop()
  for (int viaLoop = 0; viaLoop < 2; viaLoop++) {
    uint32_t cl = gw.commandsLost(0);
    got.clear();
    gw.message(SET, "AUSGELASSEN", now);
    dev.pollCyclic();
    n = up(dev);
    CHECK(gw.receive(f, n, -80, 7.0f, now) >= 0 && gw.stageReply() > ACK_ONLY);
    gw.skipReply();
    dev.windowClosed();
    if (dev.retryDue()) dev.retryBlocked();
    CHECK(gw.pending(0) == 1 && gw.commandsLost(0) == cl);
    now += 3 * 3600000u;
    if (viaLoop) {
      gw.loop(now, 600000);
      CHECK(gw.pending(0) == 0 && gw.commandsLost(0) == cl + 1);
    }
    for (int i = 0; i < 3; i++) CHECK(ask(dev, gw) == ACK_ONLY);
    CHECK(got.empty() && gw.pending(0) == 0 && gw.commandsLost(0) == cl + 1);
  }
  // … ausgelassen, aber noch gültig: er geht mit der nächsten Abfrage
  {
    got.clear();
    gw.message(SET, "NACHGEHOLT", now);
    dev.pollCyclic();
    n = up(dev);
    CHECK(gw.receive(f, n, -80, 7.0f, now) >= 0 && gw.stageReply() > ACK_ONLY);
    gw.skipReply();
    dev.windowClosed();
    if (dev.retryDue()) dev.retryBlocked();
    ask(dev, gw), ask(dev, gw);
    CHECK(got.size() == 1 && got[0] == "NACHGEHOLT" && gw.pending(0) == 0);
  }
  // … und wenn das Gerät denselben Rahmen nach Ablauf wiederholt
  {
    uint32_t cl = gw.commandsLost(0);
    got.clear();
    gw.message(SET, "WIEDERHOLT", now);
    dev.publish(ST, (const uint8_t*)"3", 1, false, now);
    CHECK(trip(dev, gw, false) > ACK_ONLY && dev.retryDue());
    std::string r((const char*)dev.retryFrame(), dev.retryLen());
    dev.retried();
    now += 3 * 3600000u;
    CHECK(gw.receive((const uint8_t*)r.data(), r.size(), -80, 7.0f, now) == Gw::RX_REPEAT);
    CHECK((dl = answer(gw)) == ACK_ONLY && gw.pending(0) == 0 && gw.commandsLost(0) == cl + 1);
    dev.receive(dn, dl, onMsg, nullptr);
    dev.windowClosed();
    CHECK(got.empty());
  }
  gw.setCommandTtl(120000);

  // ---------- Gerät startet neu: nie gesendeter Befehl bleibt, gesendeter nicht, veralteter nicht ----------
  auto reboot = [&]() {
    dev.setCounters(0x11110001u, upSaved, downSaved, saveUp, saveDown, nullptr);
    dev.hello("1.3.0", "1", now);
    dev.subscribe("sketchyard/neu/ha/+/c/#", now);
  };
  got.clear();
  gw.message(SET, "ON", now);
  reboot();
  trip(dev, gw);
  for (int i = 0; i < 3; i++) ask(dev, gw);
  CHECK(got.size() == 1 && got[0] == "ON" && gw.pending(0) == 0);
  got.clear();
  uint32_t clost = gw.commandsLost(0);
  gw.message(SET, "PRESS", now);
  ask(dev, gw);  // ausgeführt (z. B. „Neustart“), die Bestätigung kommt nicht mehr
  CHECK(got.size() == 1);
  reboot();
  trip(dev, gw);
  for (int i = 0; i < 3; i++) ask(dev, gw);
  CHECK(got.size() == 1 && gw.pending(0) == 0 && gw.commandsLost(0) == clost);  // das HELLO bestätigt ihn
  gw.message(SET, "UNGEHOERT", now);
  ask(dev, gw, false);
  reboot();
  trip(dev, gw);
  CHECK(ask(dev, gw) == ACK_ONLY && got.size() == 1 && gw.pending(0) == 0 && gw.commandsLost(0) == clost + 1);
  gw.message(SET, "ALT", now);
  now += 120000;
  reboot();
  trip(dev, gw);
  CHECK(gw.pending(0) == 0 && got.size() == 1);

  // ---------- Gateway-Neustart: Abfragen waren nicht gesichert ----------
  std::vector<std::string> rec;  // Mitschnitt aller Abfragen seit dem letzten gesicherten Zähler
  for (int i = 0; i < 4; i++) ask(dev, gw), rec.emplace_back((const char*)f, n);
  static Gw g2;
  restore(g2);
  CHECK(g2.downEpoch(0) == gw.downEpoch(0));  // aus dem Flash: dieselbe Epoche …
  uint32_t before = g2.downEpoch(0);
  g2.message(SET, "GEHEIM", now);
  // ein Angreifer spielt die Mitschnitte ab: höchstens Bestätigungen mit neuer Epoche, keine Befehle
  for (auto& r : rec) {
    int rc = g2.receive((const uint8_t*)r.data(), r.size(), -80, 7.0f, now);
    if (rc >= 0) CHECK(answer(g2) == ACK_ONLY);
  }
  // derselbe Mitschnitt noch einmal: wieder nur leer, dann gar nicht mehr
  for (int i = 0; i < 4; i++) {
    int rc = g2.receive((const uint8_t*)rec.back().data(), rec.back().size(), -80, 7.0f, now);
    CHECK(rc == (i < Gw::REPLIES - 1 ? (int)Gw::RX_REPEAT : (int)Gw::RX_REPLAY));
    if (rc >= 0) CHECK(answer(g2) == ACK_ONLY);
  }
  CHECK(g2.downEpoch(0) != before && io.ctrs[g2.id(0)].down == g2.downEpoch(0));  // … bis zum ersten Paket
  CHECK(g2.pending(0) == 1);
  // das echte Gerät: erste Abfrage holt die neue Epoche, die zweite den Befehl
  got.clear();
  CHECK(ask(dev, g2) == ACK_ONLY && got.empty());
  CHECK(ask(dev, g2) > ACK_ONLY && got.size() == 1 && got[0] == "GEHEIM");
  CHECK(ask(dev, g2) == ACK_ONLY && g2.pending(0) == 0);
  CHECK(g2.lost(0) == 0);  // die ungesicherten Abfragen sind keine verlorenen Pakete

  // letzter gesicherter Messwert nach einem Neustart abgespielt, danach sendet das Gerät zuerst einen Messwert
  {
    dev.publish(ST, (const uint8_t*)"5", 1, false, now);
    trip(dev, g2);
    std::string m((const char*)f, n);
    static Gw g4;
    restore(g4);
    g4.message(SET, "NEU", now);
    got.clear();
    for (int i = 0; i < 3; i++) {
      CHECK(g4.receive((const uint8_t*)m.data(), m.size(), -80, 7.0f, now) == Gw::RX_REPEAT);
      CHECK(answer(g4) == ACK_ONLY);
    }
    dev.publish(ST, (const uint8_t*)"6", 1, false, now);
    trip(dev, g4);
    ask(dev, g4), ask(dev, g4);
    CHECK(got.size() == 1 && got[0] == "NEU" && g4.pending(0) == 0 && g4.commandsLost(0) == 0);
    // ohne Neustart: erste Antwort gehört, dann neuer Befehl, dann Mitschnitt → nicht ungesehen bestätigt
    got.clear();
    std::string a((const char*)f, n);
    g4.message(SET, "NOCH", now);
    CHECK(g4.receive((const uint8_t*)a.data(), a.size(), -80, 7.0f, now) == Gw::RX_REPEAT && answer(g4) == ACK_ONLY);
    dev.publish(ST, (const uint8_t*)"7", 1, false, now);
    trip(dev, g4);
    ask(dev, g4), ask(dev, g4);
    CHECK(got.size() == 1 && got[0] == "NOCH" && g4.pending(0) == 0);
    // echte Wiederholung (erste Antwort verloren): der Befehl ist wieder dabei
    got.clear();
    g4.message(SET, "WDH", now);
    dev.publish(ST, (const uint8_t*)"8", 1, false, now);
    CHECK(trip(dev, g4, false) > ACK_ONLY && dev.retryDue());
    dev.retried();
    CHECK(g4.receive(dev.retryFrame(), dev.retryLen(), -80, 7.0f, now) == Gw::RX_REPEAT && (dl = answer(g4)) > ACK_ONLY);
    dev.receive(dn, dl, onMsg, nullptr);
    dev.windowClosed();
    CHECK(got.size() == 1 && got[0] == "WDH");
    restore(g2);
  }

  // Neustart nach jedem Paket, auch mit Messwerten und verlorenen Antworten: nie dieselbe Nonce, kein Befehl doppelt
  got.clear();
  int want = 0;
  for (int r = 0; r < 60; r++) {
    static Gw g3;
    g3.~Gw();
    new (&g3) Gw();
    restore(g3);
    char v[8];
    snprintf(v, sizeof v, "%d", r);
    g3.message(SET, v, now);
    for (int i = 0; i < 6; i++) {
      now += 5000;
      if (i % 4 == 3) dev.publish(ST, (const uint8_t*)v, strlen(v), false, now);
      ask(dev, g3, (i * 7 + r) % 3 != 0);
      if (dev.retryDue()) {
        dev.retried();
        if (g3.receive(dev.retryFrame(), dev.retryLen(), -80, 7.0f, now) >= 0 && (dl = answer(g3))) dev.receive(dn, dl, onMsg, nullptr);
        dev.windowClosed();
        if (dev.retryDue()) dev.retryBlocked();
      }
    }
    want++;
  }
  CHECK((int)got.size() == want);
  for (size_t i = 0; i < got.size(); i++) CHECK(got[i] == std::to_string(i));

  // ---------- altes Gateway: keine Vorgabe → das Gerät fragt nicht zyklisch ----------
  {
    namespace O = old::sy::lora;
    struct OIo : O::GwIo {
      uint32_t random32() override { return 0x1234567; }
      bool publish(const char*, const uint8_t*, size_t, bool) override { return true; }
      bool subscribe(const char*) override { return true; }
      bool saveGuard(uint32_t, const O::UpGuard::State&) override { return true; }
      bool saveCounter(uint32_t, uint32_t, uint32_t, uint32_t) override { return true; }
      bool saveSubs(uint32_t, const char*, size_t) override { return true; }
    };
    static OIo oio;
    static O::Gateway<4> og;
    const O::GwDevice od[] = {{"neu", KEY, "sketchyard_neu", "Neu"}};
    og.begin(od, 1, "gateway", "sketchyard_gateway", "homeassistant", &oio, false);
    static Core d;
    d.begin("neu", "homeassistant", key);
    d.setCounters(0x22220001u, 1, 0, saveUp, saveDown, nullptr);
    d.hello("1.3.0", "1", now);
    d.subscribe("sketchyard/neu/ha/+/c/#", now);
    n = up(d);
    CHECK(og.receive(f, n, -80, 7.0f, now) >= 0);
    og.message(SET, "ON");
    d.windowClosed();
    d.publish(ST, (const uint8_t*)"1", 1, false, now);
    n = up(d);
    og.receive(f, n, -80, 7.0f, now);
    CHECK(og.stageReply());
    dl = og.sealReply(dn);
    og.replyDone(true);
    got.clear();
    CHECK(d.receive(dn, dl, onMsg, nullptr) == Core::RX_OK && got.size() == 1 && d.gwPollS() == 0);
  }
  // Gateway 0.15 … 1.2 bestätigt ohne Vorgabe (leeres ACK) → ebenfalls 0, auch nach einem neueren
  {
    dev.publish(ST, (const uint8_t*)"9", 1, false, now);
    n = up(dev);
    CHECK(n && dev.gwPollS() > 0);
    uint8_t pl[4];
    L::Writer w(pl, sizeof pl);
    w.rec(L::ACK, pl, 0);
    size_t l = L::sealDown(key, dev.id(), 0x0BADF00Du, dev.epoch(), L::get32(f + 9), pl, w.len(), dn);
    CHECK(dev.receive(dn, l, onMsg, nullptr) == Core::RX_OK && !dev.unconfirmed() && dev.gwPollS() == 0);
    dev.windowClosed();
    dev.poll();
    n = up(dev);
    CHECK(n == L::HDR + 6 + L::TAG);  // Abfrage im alten Format
  }

  printf("%d Prüfungen, %d Fehler\n", checks, fails);
  return fails ? 1 : 0;
}
