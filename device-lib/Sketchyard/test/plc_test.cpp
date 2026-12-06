// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
// Unit-Tests der SPS-Bausteine (SketchyardPLC.h) auf dem PC – mit simulierter Uhr.
//   g++ -std=gnu++11 -Wall -Wextra -I../src plc_test.cpp -o plc_test && ./plc_test
// (gnu++11 wie Arduino-AVR, damit nichts Neueres durchrutscht)
#include <stdint.h>
#include <stdio.h>

static uint32_t fakeNow = 0;
#define SY_PLC_MILLIS() fakeNow
#include "SketchyardPLC.h"

static int fails = 0, checks = 0;
#define CHECK(cond)                                                     \
  do {                                                                  \
    ++checks;                                                           \
    if (!(cond)) {                                                      \
      ++fails;                                                          \
      printf("  FEHLER Zeile %d: %s (t=%lu)\n", __LINE__, #cond, (unsigned long)fakeNow); \
    }                                                                   \
  } while (0)

static void testTon(uint32_t t0) {
  fakeNow = t0;
  plc::TON t;
  CHECK(!t(false, 1000));
  CHECK(!t(true, 1000) && t.ET == 0);
  fakeNow += 999;
  CHECK(!t(true, 1000) && t.ET == 999);
  fakeNow += 1;
  CHECK(t(true, 1000) && t.ET == 1000);
  fakeNow += 5000;
  CHECK(t(true, 1000) && t.ET == 1000);  // ET bleibt bei PT
  CHECK(!t(false, 1000) && t.ET == 0);   // sofort aus
  // Unterbrechung setzt zurück
  CHECK(!t(true, 1000));
  fakeNow += 600;
  CHECK(!t(false, 1000));
  CHECK(!t(true, 1000));
  fakeNow += 600;
  CHECK(!t(true, 1000) && t.ET == 600);
  // PT = 0 → sofort
  plc::TON z;
  CHECK(z(true, 0));
  // Kurzform mit gespeicherter PT
  plc::TON k;
  k.PT = 50;
  CHECK(!k(true));
  fakeNow += 50;
  CHECK(k(true));
}

static void testTonLongHold() {
  // 60 Tage dauernd ein: Q darf durch den millis()-Überlauf nicht abfallen
  fakeNow = 0xF0000000u;
  plc::TON t;
  t(true, 1000);
  fakeNow += 1000;
  CHECK(t(true, 1000));
  for (int d = 0; d < 60; ++d) {
    fakeNow += 86400000u;
    CHECK(t(true, 1000) && t.ET == 1000);
  }
}

static void testTof(uint32_t t0) {
  fakeNow = t0;
  plc::TOF t;
  CHECK(!t(false, 500));  // nie ein gewesen → bleibt aus
  fakeNow += 1000;
  CHECK(!t(false, 500));
  CHECK(t(true, 500) && t.ET == 0);  // sofort ein
  fakeNow += 100;
  CHECK(t(false, 500) && t.ET == 0);  // Abfall-Zeit startet
  fakeNow += 499;
  CHECK(t(false, 500) && t.ET == 499);
  fakeNow += 1;
  CHECK(!t(false, 500) && t.ET == 500);
  // Wieder ein während des Nachlaufs → Zeit von vorn
  CHECK(t(true, 500));
  CHECK(t(false, 500));
  fakeNow += 300;
  CHECK(t(true, 500) && t.ET == 0);
  CHECK(t(false, 500));
  fakeNow += 300;
  CHECK(t(false, 500) && t.ET == 300);
}

static void testTp(uint32_t t0) {
  fakeNow = t0;
  plc::TP p;
  CHECK(!p(false, 200));
  CHECK(p(true, 200));  // Flanke → Impuls
  fakeNow += 100;
  CHECK(p(false, 200) && p.ET == 100);  // läuft weiter, auch wenn IN weg ist
  CHECK(p(true, 200));                  // nicht nachtriggerbar
  fakeNow += 100;
  CHECK(!p(true, 200) && p.ET == 200);  // Ende nach genau PT, ET bleibt solange IN
  fakeNow += 1000;
  CHECK(!p(true, 200) && p.ET == 200);  // IN noch an → kein neuer Impuls
  CHECK(!p(false, 200) && p.ET == 0);
  CHECK(p(true, 200));  // neue Flanke → neuer Impuls
  fakeNow += 200;
  CHECK(!p(false, 200) && p.ET == 0);
}

static void testTrig() {
  plc::R_TRIG r;
  plc::F_TRIG f;
  CHECK(!r(false) && !f(false));
  CHECK(r(true) && !f(true));
  CHECK(!r(true) && !f(true));  // nur ein Aufruf lang
  CHECK(!r(false) && f(false));
  CHECK(!r(false) && !f(false));
  plc::R_TRIG r2;
  CHECK(r2(true));  // erster Aufruf mit true = Flanke (wie IEC, CLK startet false)
}

static void testSrRs() {
  plc::SR sr;
  plc::RS rs;
  CHECK(!sr(false, false) && !rs(false, false));
  CHECK(sr(true, false) && rs(true, false));
  CHECK(sr(false, false) && rs(false, false));  // speichert
  CHECK(sr(true, true));                         // Setzen dominant
  CHECK(!rs(true, true));                        // Rücksetzen dominant
  CHECK(!sr(false, true) && !rs(false, true));
  CHECK(!sr(false, false) && !rs(false, false));
}

static void testCtu() {
  plc::CTU c;
  CHECK(!c(false, false, 3) && c.CV == 0);
  CHECK(!c(true, false, 3) && c.CV == 1);
  CHECK(!c(true, false, 3) && c.CV == 1);  // nur Flanke zählt
  c(false, false, 3);
  c(true, false, 3);
  c(false, false, 3);
  CHECK(c(true, false, 3) && c.CV == 3);  // Q bei CV >= PV
  c(false);
  CHECK(c(true) && c.CV == 4);  // Kurzform, zählt weiter
  CHECK(!c(true, true) && c.CV == 0);  // R
  CHECK(!c(false, true) && c.CV == 0);
  CHECK(c.CV == 0 && !c(true, true));  // R dominant über CU
  // Grenze
  plc::CTU g;
  g.CV = plc::CV_MAX;
  g(true, false, 1);
  CHECK(g.CV == plc::CV_MAX);
  // PV = 0 → sofort Q
  plc::CTU z;
  CHECK(z(false, false, 0));
  // Doku-Muster „Eingang beim Start schon ein“: erst zählen, wenn der Eingang einmal aus war
  plc::CTU a;
  a.CV = 7;  // z. B. von SyKeep zurückgeholt
  bool armed = false;
  const bool seq[] = {true, true, false, true, true, false, true};
  for (bool in : seq) {
    if (!in) armed = true;
    a(armed && in);
  }
  CHECK(a.CV == 9);  // Start-ein zählt nicht, danach 2 Flanken
  plc::CTU b;  // ohne Muster: Start-ein zählt
  b(true);
  CHECK(b.CV == 1);
  plc::R_TRIG e;  // R_TRIG: CLK in setup() vorbelegen
  e.CLK = true;
  CHECK(!e(true));
  e(false);
  CHECK(e(true));
}

static void testCtd() {
  plc::CTD d;
  CHECK(!d(false, true, 2) && d.CV == 2);  // laden
  CHECK(!d(true, false, 2) && d.CV == 1);
  d(false);
  CHECK(d(true) && d.CV == 0);
  d(false);
  CHECK(d(true) && d.CV == -1);  // zählt weiter ins Negative (wie IEC-Typ DINT)
  CHECK(!d(true, true, 5) && d.CV == 5);
  plc::CTD g;
  g.CV = plc::CV_MIN;
  g(true, false, 0);
  CHECK(g.CV == plc::CV_MIN);
}

static void testCtud() {
  plc::CTUD c;
  CHECK(!c(false, false, false, false, 2) && c.QD && c.CV == 0);
  c(true, false, false, false, 2);
  CHECK(c.CV == 1 && !c.QU && !c.QD);
  c(false, false);
  CHECK(c(true, false) && c.CV == 2 && c.QU);
  c(false, false);
  CHECK(!c(false, true) && c.CV == 1);
  c(false, false);
  CHECK(!c(true, true) && c.CV == 1);  // gleichzeitig → hebt sich auf
  CHECK(c(true, true, false, true, 7) && c.CV == 7 && !c.QD);  // LD (Flanken schon verbraucht)
  c(false, false, false, false, 7);
  CHECK(c(false, false, false, false, 7) && c.CV == 7);
  CHECK(!c(true, false, true, true, 7) && c.CV == 0 && c.QD);  // R dominant über LD
}

static void testHyst() {
  plc::HYST h;  // Lüfter: ein ab 30, aus ab 25
  CHECK(!h(20, 30, 25));
  CHECK(!h(29.9f, 30, 25));
  CHECK(h(30, 30, 25));
  CHECK(h(27, 30, 25));   // bleibt
  CHECK(!h(25, 30, 25));
  CHECK(!h(28));          // Kurzform, bleibt aus
  plc::HYST w;  // Heizung: ein bis 19, aus ab 21
  CHECK(!w(20, 19, 21));
  CHECK(w(19, 19, 21));
  CHECK(w(20.5f, 19, 21));
  CHECK(!w(21, 19, 21));
  CHECK(!w(20, 19, 21));
}

static void testDebounce(uint32_t t0) {
  fakeNow = t0;
  plc::DEBOUNCE d;
  CHECK(!d(true, 50));
  fakeNow += 49;
  CHECK(!d(true, 50));
  fakeNow += 1;
  CHECK(d(true, 50));
  // kurzer Einbruch wird ignoriert
  CHECK(d(false, 50));
  fakeNow += 30;
  CHECK(d(false, 50));
  CHECK(d(true, 50));
  fakeNow += 30;
  CHECK(d(false, 50));  // Zeit beginnt neu
  fakeNow += 49;
  CHECK(d(false, 50));
  fakeNow += 1;
  CHECK(!d(false, 50));
  // PT = 0 → folgt sofort
  plc::DEBOUNCE z;
  CHECK(z(true, 0));
  CHECK(!z(false, 0));
}

static void testBlink(uint32_t t0) {
  fakeNow = t0;
  plc::BLINK b;
  CHECK(!b(false, 100, 300));
  CHECK(b(true, 100, 300));
  fakeNow += 99;
  CHECK(b(true, 100, 300));
  fakeNow += 1;
  CHECK(!b(true, 100, 300));
  fakeNow += 299;
  CHECK(!b(true));
  fakeNow += 1;
  CHECK(b(true));
  // ohne Drift: Aufruf 30 ms zu spät, nächster Wechsel trotzdem im Raster
  fakeNow += 130;
  CHECK(!b(true));
  fakeNow += 269;
  CHECK(!b(true));
  fakeNow += 1;
  CHECK(b(true));
  CHECK(!b(false));  // sofort aus
  CHECK(b(true));    // beginnt wieder mit an
  // lange Lücke: kein Aufholen im Schnellgang
  fakeNow += 100000;
  bool q1 = b(true);
  bool q2 = b(true);
  CHECK(q1 == q2);
  plc::BLINK d;
  CHECK(d(true, 100, 0));  // Pause 0 → dauernd an
  fakeNow += 1000;
  CHECK(d(true, 100, 0));
  plc::BLINK n;
  CHECK(!n(true, 0, 100));  // Puls 0 → aus
}

int main() {
  // Jeder Zeittest einmal normal und einmal kurz vor dem millis()-Überlauf
  const uint32_t starts[] = {1000u, 0xFFFFFF00u};
  for (uint32_t s : starts) {
    testTon(s);
    testTof(s);
    testTp(s);
    testDebounce(s);
    testBlink(s);
  }
  testTonLongHold();
  testTrig();
  testSrRs();
  testCtu();
  testCtd();
  testCtud();
  testHyst();
  printf("%d Prüfungen, %d Fehler\n", checks, fails);
  return fails ? 1 : 0;
}
