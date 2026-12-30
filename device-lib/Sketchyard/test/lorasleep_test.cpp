// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
// Host-Test LoRa + Tiefschlaf (A26): Stand im RTC-Speicher (sy/lorasleep.h, Core::sleepSnap/resume) gegen
// das Gateway. Nach dem Aufwachen: Zähler läuft weiter ohne Flash-Schreiben, kein HELLO nötig, Gateway zählt
// keine Lücke; Stand nur einmal und nur nach Tiefschlaf gültig (sonst Zähler doppelt = Nonce doppelt).
// Vor dem Schlaf: Wiederholung zu Ende = nichts verloren; wartende Werte zählen einmal als verloren.
//   g++ -std=gnu++17 -Wall -Wextra -I../src lorasleep_test.cpp -o /tmp/lorasleep_test && /tmp/lorasleep_test
#include <stdio.h>
#include <string.h>
#include <map>
#include <string>
#include <vector>
#include "sy/loragw.h"
#include "sy/lorasleep.h"
#include "sy/sleepcore.h"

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
using Gw = L::Gateway<2>;

static const char* KEY = "000102030405060708090a0b0c0d0e0f";
static uint8_t k[16];

struct Io : L::GwIo {
  std::vector<std::string> pubs;
  std::map<uint32_t, L::UpGuard::State> guards;
  uint32_t rng = 0x13579BDFu;
  uint32_t random32() override {
    rng ^= rng << 13, rng ^= rng >> 17, rng ^= rng << 5;
    return rng;
  }
  bool publish(const char* t, const uint8_t* p, size_t l, bool) override {
    pubs.push_back(std::string(t) + "=" + std::string((const char*)p, l));
    return true;
  }
  bool subscribe(const char*) override { return true; }
  bool saveGuard(uint32_t d, const L::UpGuard::State& s) override {
    guards[d] = s;
    return true;
  }
  bool saveCounter(uint32_t, uint32_t, uint32_t, uint32_t) override { return true; }
  bool saveSubs(uint32_t, const char*, size_t) override { return true; }
};
static const L::GwDevice DEVS[] = {{"neu", KEY, "sketchyard_neu", "Neu"}};

// „Flash“ des Geräts
static uint32_t flashUp = 0, flashDown = 0, upWrites = 0;
static bool saveUp(uint32_t v, void*) { return flashUp = v, upWrites++, true; }
static bool saveDown(uint32_t v, void*) { return flashDown = v, true; }

static std::vector<std::string> got;
static void onMsg(const char* t, const char* p, void*) { got.push_back(std::string(t) + "=" + p); }

static const uint32_t EP = 0x0BADCAFEu, TAG = 0x1234;
static const char* ST = "sketchyard/neu/ha/t/state";
static uint8_t f[L::MAX_FRAME], dn[L::MAX_FRAME];

static void pub(Core& d, const char* v) { d.publish(ST, (const uint8_t*)v, strlen(v), false, 1000); }
/** Uplink → Gateway → Antwort (wenn deliver) → Fenster zu. Ergebnis des Gateways. */
static int trip(Core& d, Gw& g, bool deliver = true) {
  if (!d.stage()) return 99;
  size_t n = d.seal(f);
  if (!n) return 98;
  int r = g.receive(f, n, -80, 7.0f, 1000);
  if (g.stageReply()) {
    size_t l = g.sealReply(dn);
    g.replyDone(true);
    if (deliver) d.receive(dn, l, onMsg, nullptr);
  }
  d.windowClosed();
  return r;
}
static void fresh(Core& d) { d.begin("neu", "homeassistant", k); }

int main() {
  L::hexKey(KEY, k);
  static Io io;
  static Gw gw;
  gw.begin(DEVS, 1, "gateway", "sketchyard_gateway", "homeassistant", &io, false);

  // ---------- erster Start: HELLO, Abo, ein paar Werte ----------
  static Core dev;
  fresh(dev);
  dev.setCounters(EP, 1, 0, saveUp, saveDown, nullptr);
  dev.hello("0.15.0", "1", 1000);
  dev.subscribe("sketchyard/neu/ha/+/c/#", 1000);
  pub(dev, "1");
  CHECK(trip(dev, gw) == Gw::RX_NEW_EPOCH && dev.gwAck());
  pub(dev, "2");
  CHECK(trip(dev, gw) == Gw::RX_OK);
  // Befehl kommt an, der Uplink mit dem ACK dafür erst nach dem Schlaf
  CHECK(gw.message("sketchyard/neu/ha/licht/c/set", "ON"));
  pub(dev, "3");
  got.clear();
  CHECK(trip(dev, gw) == Gw::RX_OK && got.size() == 1 && gw.pending(0) == 1);
  uint32_t upBefore = dev.upCounter(), writes = upWrites, lostGw = gw.lost(0), hellos = gw.hellos(0);
  CHECK(flashUp == 1 + Core::RESERVE && writes == 1);

  // ---------- Schlafen: Stand in den RTC-Block ----------
  static L::SleepBlock rtc;
  rtc.clear();
  dev.sleepSnap(rtc.core);
  rtc.haLen = 3;
  memcpy(rtc.ha, "a\0b", 3);
  rtc.seal(TAG);
  CHECK(rtc.valid(TAG) && !rtc.valid(TAG + 1));

  // ---------- Aufwachen: Stand übernehmen, still weiter ----------
  static L::SleepBlock w;
  CHECK(L::sleepTake(rtc, true, TAG, w));
  CHECK(!rtc.valid(TAG));  // nur einmal benutzbar
  static L::SleepBlock w2;
  CHECK(!L::sleepTake(rtc, true, TAG, w2));
  static Core woke;
  fresh(woke);
  CHECK(woke.resume(w.core, EP, flashUp, flashDown, saveUp, saveDown, nullptr));
  CHECK(woke.upCounter() == upBefore && woke.gwAck() && w.haLen == 3 && !memcmp(w.ha, "a\0b", 3));
  pub(woke, "4");
  got.clear();
  CHECK(trip(woke, gw) == Gw::RX_OK);  // ohne HELLO, Zähler direkt anschließend
  CHECK(upWrites == writes);           // kein Flash-Schreiben beim Aufwachen
  CHECK(gw.lost(0) == lostGw && gw.hellos(0) == hellos);  // keine Lücke, kein Neustart gesehen
  CHECK(gw.pending(0) == 0 && got.empty());               // ACK aus dem RTC-Stand trägt den Befehl aus
  bool four = false;
  for (auto& p : io.pubs) four |= p == std::string(ST) + "=4";
  CHECK(four);

  // ---------- viele Wachzyklen: Flash wird nur je RESERVE Rahmen geschrieben ----------
  Core* cur = &woke;
  static Core cycles[2];
  for (int c = 0; c < 100; c++) {
    pub(*cur, "x");
    CHECK(trip(*cur, gw) == Gw::RX_OK);
    rtc.clear();
    cur->sleepSnap(rtc.core);
    rtc.seal(TAG);
    Core& nx = cycles[c & 1];
    fresh(nx);
    CHECK(L::sleepTake(rtc, true, TAG, w) && nx.resume(w.core, EP, flashUp, flashDown, saveUp, saveDown, nullptr));
    cur = &nx;
  }
  CHECK(upWrites <= writes + 2 && gw.lost(0) == lostGw);

  // ---------- unbestätigter Rahmen beim Schlafengehen: verloren, keine Wiederholung nach dem Schlaf ----------
  {
    pub(*cur, "y");
    CHECK(trip(*cur, gw, false) == Gw::RX_OK && cur->retryDue());
    uint32_t l0 = cur->lost();
    rtc.clear();
    cur->sleepSnap(rtc.core);
    rtc.seal(TAG);
    CHECK(cur->lost() == l0 + 1);
    static Core c2;
    fresh(c2);
    CHECK(L::sleepTake(rtc, true, TAG, w) && c2.resume(w.core, EP, flashUp, flashDown, saveUp, saveDown, nullptr));
    CHECK(!c2.retryDue() && !c2.unconfirmed() && c2.lost() == l0 + 1 && !c2.gwAck());
    pub(c2, "z");
    CHECK(trip(c2, gw) == Gw::RX_OK && c2.gwAck());
    cur = &c2;
  }

  // ---------- Wiederholung vor dem Schlaf (goSleep bringt den Stop-and-wait zu Ende): nichts verloren ----------
  {
    pub(*cur, "r");
    CHECK(trip(*cur, gw, false) == Gw::RX_OK && cur->retryDue());
    uint32_t l0 = cur->lost(), r0 = cur->repeated();
    cur->retried();
    memcpy(f, cur->retryFrame(), cur->retryLen());
    gw.receive(f, cur->retryLen(), -80, 7.0f, 1000);  // Gateway kennt den Zähler: bestätigt noch einmal
    CHECK(gw.stageReply());
    size_t l = gw.sealReply(dn);
    gw.replyDone(true);
    CHECK(cur->receive(dn, l, onMsg, nullptr) == Core::RX_OK);
    cur->windowClosed();
    CHECK(!cur->unconfirmed() && !cur->retryDue() && cur->repeated() == r0 + 1);
    rtc.clear();
    cur->sleepSnap(rtc.core);
    rtc.seal(TAG);
    CHECK(cur->lost() == l0 && rtc.core.lost == l0);
  }

  // ---------- Werte warten noch auf Sendezeit: einmal „verloren“; reine Abfrage zählt nicht ----------
  {
    uint32_t l0 = cur->lost();
    pub(*cur, "a");
    pub(*cur, "b");
    CHECK(cur->stage());  // vorbereitet, aber nicht gesendet (Budget)
    pub(*cur, "c");       // und noch etwas in der Warteschlange
    rtc.clear();
    cur->sleepSnap(rtc.core);
    CHECK(cur->lost() == l0 + 1 && rtc.core.lost == l0 + 1 && !cur->pending());
    cur->poll();
    CHECK(cur->stage());  // nur Abfrage
    rtc.clear();
    cur->sleepSnap(rtc.core);
    CHECK(cur->lost() == l0 + 1 && !cur->pending());
    rtc.seal(TAG);
    static Core c4;
    fresh(c4);
    CHECK(L::sleepTake(rtc, true, TAG, w) && c4.resume(w.core, EP, flashUp, flashDown, saveUp, saveDown, nullptr));
    CHECK(c4.lost() == l0 + 1 && !c4.pending());
    pub(c4, "d");
    CHECK(trip(c4, gw) == Gw::RX_OK && c4.gwAck());
    cur = &c4;
  }

  // ---------- nicht übernehmen: Neustart statt Tiefschlaf, andere Firmware, verändert, Flash passt nicht ----------
  {
    rtc.clear();
    cur->sleepSnap(rtc.core);
    rtc.seal(TAG);
    L::SleepBlock save = rtc;
    CHECK(!L::sleepTake(rtc, false, TAG, w) && !rtc.valid(TAG));  // Absturz/Reset: Block weg
    rtc = save;
    CHECK(!L::sleepTake(rtc, true, TAG + 1, w));  // andere Firmware
    rtc = save;
    rtc.core.up ^= 1;  // verändert
    CHECK(!L::sleepTake(rtc, true, TAG, w));
    rtc = save;
    rtc.haLen = sizeof rtc.ha + 1, rtc.seal(TAG);
    CHECK(!L::sleepTake(rtc, true, TAG, w));
    L::SleepBlock z{};
    CHECK(!z.valid(0));
    // gültiger Block, aber Flash passt nicht → resume false (Aufrufer nimmt setCounters)
    static Core c3;
    fresh(c3);
    CHECK(!c3.resume(save.core, EP + 1, flashUp, flashDown, saveUp, saveDown, nullptr));  // Flash gelöscht: neue Epoche
    CHECK(!c3.resume(save.core, EP, flashUp + Core::RESERVE, flashDown, saveUp, saveDown, nullptr));  // andere Reservierung
    CHECK(!c3.resume(save.core, 0, flashUp, flashDown, saveUp, saveDown, nullptr));
    L::CoreSnap bad = save.core;
    bad.up = bad.upReserved + 1;
    CHECK(!c3.resume(bad, EP, flashUp, flashDown, saveUp, saveDown, nullptr));
    // Fallback nach Absturz: Reservierung aus dem Flash → Zähler nie doppelt, Gateway nimmt an
    c3.setCounters(EP, flashUp, flashDown, saveUp, saveDown, nullptr);
    CHECK(c3.upCounter() >= cur->upCounter());
    c3.hello("0.15.0", "1", 1000);
    pub(c3, "nach-absturz");
    CHECK(trip(c3, gw) == Gw::RX_OK);
  }

  // ---------- 1.1.3: Discovery passt nicht in eine Wachzeit → jedes Aufwachen setzt fort, nichts fehlt ----------
  for (int frames : {3, 7, 24}) {  // so viele Rahmen je Wachzeit (ein Eintrag braucht drei)
    static Core c;
    fresh(c);
    c.setCounters(EP, flashUp, flashDown, saveUp, saveDown, nullptr);
    const uint16_t N = 13;  // mehr, als in die Warteschlange passt
    const uint32_t FW = 0x77770000u;
    const std::string cfg = "{\"name\":\"" + std::string(350, 'c') + "\",\"dev\":{\"ids\":[\"sketchyard_neu\"]}}", list(200, 'e');
    uint32_t tag = 0, done = 0;
    io.pubs.clear();
    int wakes = 0;
    while (sy::needDiscovery(sy::Wake::Timer, tag, FW) && wakes < 60) {
      wakes++;
      uint16_t sent = (uint16_t)done, safe = 0;
      bool ents = false, all = false;
      for (int fr = 0; fr < frames && !all; fr++) {
        while (sent < N) {  // wie Ha::loop: abgeben, bis die Warteschlange voll ist
          std::string t = "homeassistant/sensor/sketchyard_neu/e" + std::to_string(sent) + "/config";
          if (!c.publish(t.c_str(), (const uint8_t*)cfg.data(), cfg.size(), true, 1000)) break;
          sent++;
        }
        if (sent == N && !ents) ents = c.publish("sketchyard/neu/dev/ents", (const uint8_t*)list.data(), list.size(), false, 1000);
        L::discProgress(c, sent, sent == N && ents, safe, all);
        CHECK(!all);  // abgegeben ist noch nicht gesendet
        CHECK(trip(c, gw) == Gw::RX_OK || fr == 0);
        L::discProgress(c, sent, sent == N && ents, safe, all);
      }
      sy::discCommit(tag, done, true, all, safe, FW);
      rtc.clear();
      c.sleepSnap(rtc.core);  // Rest der Warteschlange ist weg
      CHECK(c.resume(rtc.core, EP, flashUp, flashDown, saveUp, saveDown, nullptr));
    }
    CHECK(tag == FW && done == 0);
    size_t cfgs = 0;
    for (int i = 0; i < N; i++) {
      std::string t = "homeassistant/sensor/sketchyard_neu/e" + std::to_string(i) + "/config=";
      size_t n = 0;
      for (auto& p : io.pubs) n += !p.compare(0, t.size(), t);
      CHECK(n == 1);  // angekommen und nicht doppelt
      cfgs += n;
    }
    size_t lists = 0;
    for (auto& p : io.pubs) lists += !p.compare(0, 24, "sketchyard/neu/dev/ents=");
    CHECK(cfgs == N && lists == 1);
    CHECK(frames != 24 || wakes == 2);
  }

  // ---------- 1.1.3: angefangene lange Nachricht (drei Stücke) über den Schlaf ----------
  {
    const char* CT = "homeassistant/sensor/sketchyard_neu/teil/config";
    auto entry = [](char ch) { return "{\"name\":\"" + std::string(450, ch) + "\",\"dev\":{\"ids\":[\"sketchyard_neu\"]}}"; };
    const std::string A = entry('a'), B = entry('b');
    static Core c;
    fresh(c);
    c.setCounters(EP, flashUp, flashDown, saveUp, saveDown, nullptr);
    auto put = [&](const std::string& v) { CHECK(c.publish(CT, (const uint8_t*)v.data(), v.size(), true, 1000)); };
    auto sleep = [&] {
      rtc.clear();
      c.sleepSnap(rtc.core);
      CHECK(c.resume(rtc.core, EP, flashUp, flashDown, saveUp, saveDown, nullptr));
    };
    auto rest = [&] {  // alles hinaus; wie viele Rahmen?
      int n = 0;
      for (; c.pending() && n < 20; n++) CHECK(trip(c, gw) == Gw::RX_OK);
      return n;
    };
    auto count = [&](const std::string& v) {
      size_t n = 0;
      const std::string head = std::string(CT) + "=" + v.substr(0, 460);  // ganzer Name; das Gateway ergänzt dahinter
      for (auto& p : io.pubs) n += !p.compare(0, head.size(), head);
      return n;
    };
    io.pubs.clear();
    pub(c, "1");
    trip(c, gw);
    CHECK(c.gwAck());
    // dieselbe Nachricht: nur der Rest, gleiche Nummer
    put(A);
    trip(c, gw);
    sleep();
    CHECK(rtc.core.partLen && rtc.core.partOff && !rtc.core.stateOpen);
    put(A);
    CHECK(rest() == 2 && count(A) == 1);
    // andere Nachricht (Eintrag geändert): von vorn, kein Gemisch
    put(A);
    trip(c, gw);
    sleep();
    put(B);
    CHECK(rest() == 3 && count(B) == 1 && count(A) == 1);
    // Stück verloren gegeben: von vorn
    put(A);
    trip(c, gw);
    trip(c, gw, false);
    sleep();
    CHECK(!rtc.core.partOff);
    put(A);
    CHECK(rest() == 3 && count(A) == 2);
    // Gateway bestätigt nie: Stücke gelten als angekommen, es geht trotzdem weiter
    static Core q;
    fresh(q);
    q.setCounters(EP, flashUp, flashDown, saveUp, saveDown, nullptr);
    int n = 0;
    for (; n < 3; n++) {
      CHECK(q.publish(CT, (const uint8_t*)B.data(), B.size(), true, 1000));
      trip(q, gw, false);
      CHECK(!q.gwAck());
      rtc.clear();
      q.sleepSnap(rtc.core);
      CHECK((rtc.core.partOff != 0) == (n < 2));
      CHECK(q.resume(rtc.core, EP, flashUp, flashDown, saveUp, saveDown, nullptr));
    }
    CHECK(count(B) == 2);
    // stateOpen: wartet ein Wert vor dem nächsten Eintrag?
    pub(q, "w");
    CHECK(q.publish(CT, (const uint8_t*)A.data(), A.size(), true, 1000));
    q.sleepSnap(rtc.core);
    CHECK(rtc.core.stateOpen);
    CHECK(q.publish(CT, (const uint8_t*)A.data(), A.size(), true, 1000));
    pub(q, "w");
    q.sleepSnap(rtc.core);
    CHECK(!rtc.core.stateOpen);
  }

  printf("%d Prüfungen, %d Fehler\n", checks, fails);
  return fails ? 1 : 0;
}
