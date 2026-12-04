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

int main() {
  // Jeder Zeittest einmal normal und einmal kurz vor dem millis()-Überlauf
  const uint32_t starts[] = {1000u, 0xFFFFFF00u};
  for (uint32_t s : starts) {
    testTon(s);
    testTof(s);
    testTp(s);
  }
  testTonLongHold();
  testTrig();
  testSrRs();
  printf("%d Prüfungen, %d Fehler\n", checks, fails);
  return fails ? 1 : 0;
}
