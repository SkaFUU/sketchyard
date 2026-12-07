// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
// Host-Test Modul hc_sr04 (SyHcSr04) mit Fake-Pins und Fake-Interrupt:
// Umrechnung µs → cm, Trigger-Puls, Echo per Interrupt (steigende + fallende Flanke, ohne pulseIn),
// nichts im Bereich → NAN ohne Fehler, kein Echo / Echo hängt → nach 3 Messungen NAN, Mindestabstand 60 ms.
//   cd device-lib/modules/hc_sr04/test
//   g++ -std=gnu++17 -Wall -Wextra -I../../../Sketchyard/test/fake -I../../../Sketchyard/src -I../src hc_sr04_test.cpp -o /tmp/hc_sr04_test && /tmp/hc_sr04_test
#include <Arduino.h>
#include "SketchyardHcSr04.h"

static int fails = 0, checks = 0;
#define CHECK(c)                                                                      \
  do {                                                                                \
    checks++;                                                                         \
    if (!(c)) {                                                                       \
      fails++;                                                                        \
      printf("  FEHLER Zeile %d: %s (t=%lu)\n", __LINE__, #c, (unsigned long)fakeNow); \
    }                                                                                 \
  } while (0)
#define NEAR(a, b, e) CHECK(fabsf((a) - (b)) <= (e))

static const uint8_t TRIG = 4, ECHO = 5;
static int triggers() {
  int n = 0;
  for (const char* p = fakeLog; (p = strstr(p, "W4=1;")); p++) n++;
  return n;
}
static void tick(SyHcSr04& s, uint32_t ms = 1) {
  for (uint32_t i = 0; i < ms; i++) {
    fakeNow++;
    fakeMicros += 1000;
    s.update(fakeNow);
  }
}
/** bis zum nächsten Trigger-Puls */
static void next(SyHcSr04& s) {
  int n = triggers();
  while (triggers() == n) tick(s);
}
/** Echo-Puls von us Mikrosekunden, kurz nach dem Trigger (wie das Modul: ~0,5 ms Verzögerung) */
static void echo(SyHcSr04& s, uint32_t us) {
  fakeMicros += 500;
  fakeEdge(ECHO, HIGH);
  fakeMicros += us;
  fakeEdge(ECHO, LOW);
  tick(s);
}

int main() {
  // 1) Umrechnung: 343 m/s hin und zurück, 2–400 cm
  NEAR(SyHcSr04::toCm(583), 10.0f, 0.01f);
  NEAR(SyHcSr04::toCm(5831), 100.0f, 0.02f);
  CHECK(isnan(SyHcSr04::toCm(100)));    // 1,7 cm: zu nah
  CHECK(isnan(SyHcSr04::toCm(38000)));  // nichts gefunden (Modul meldet ~38 ms)
  NEAR(SyHcSr04::toCm(23300), 399.6f, 0.1f);

  // 2) begin: TRIG Ausgang LOW, ECHO Eingang, Interrupt auf beide Flanken
  fakeReset();
  fakePins[ECHO].in = LOW;
  fakeMicros = 0;
  fakeNow = 1000;
  SyHcSr04 s{TRIG, ECHO, 200};
  s.begin();
  CHECK(fakePins[TRIG].mode == OUTPUT && fakePins[TRIG].out == LOW && fakePins[ECHO].mode == INPUT);
  CHECK(fakeIrqs[ECHO].fn != nullptr && fakeIrqs[ECHO].mode == CHANGE);
  CHECK(isnan(s.cm()) && !s.ok());

  // 3) Messung: Trigger-Puls HIGH → LOW, danach läuft loop weiter, Echo 1166 µs → 20 cm
  s.update(fakeNow);
  CHECK(triggers() == 1 && fakePins[TRIG].out == LOW && strstr(fakeLog, "W4=1;W4=0;"));
  tick(s, 3);
  CHECK(isnan(s.cm()));  // Schall noch unterwegs, nicht blockiert
  echo(s, 1166);
  CHECK(s.ok() && s.errors() == 0);
  NEAR(s.cm(), 20.0f, 0.05f);

  // 4) Takt 200 ms: kein neuer Trigger vorher
  tick(s, 190);
  CHECK(triggers() == 1);
  tick(s, 6);
  CHECK(triggers() == 2);
  echo(s, 5831);
  NEAR(s.cm(), 100.0f, 0.05f);

  // 5) nichts im Bereich (38 ms Puls): Wert NAN, aber Sensor ok, kein Fehler
  next(s);
  echo(s, 38000);
  CHECK(isnan(s.cm()) && s.ok() && s.errors() == 0);
  next(s);
  echo(s, 2000);
  NEAR(s.cm(), 34.3f, 0.05f);

  // 6) kein Echo (nicht angeschlossen, Echo ohne Teiler kaputt): nach 60 ms Fehler, Wert bleibt bis zum 3.
  for (int i = 1; i <= 3; i++) {
    next(s);
    tick(s, 59);
    CHECK(s.errors() == i - 1);
    tick(s, 1);
    CHECK(s.errors() == i);
    if (i < 3) NEAR(s.cm(), 34.3f, 0.05f);
  }
  CHECK(!s.ok() && isnan(s.cm()));
  // Echo bleibt HIGH (Kurzschluss nach 5 V): auch Fehler, nicht ewig warten
  next(s);
  fakeEdge(ECHO, HIGH);
  tick(s, 60);
  CHECK(s.errors() == 4 && !s.ok());
  fakeEdge(ECHO, LOW);
  // wieder da
  next(s);
  echo(s, 1166);
  CHECK(s.ok() && s.errors() == 0);
  NEAR(s.cm(), 20.0f, 0.05f);

  // 7) fallende Flanke ohne steigende (Rest eines alten Echos) zählt nicht
  next(s);
  sy::echoIsr(fakeIrqs[ECHO].arg);  // ECHO ist LOW: nur „fallend“
  tick(s);
  NEAR(s.cm(), 20.0f, 0.05f);  // alter Wert bleibt, bis das echte Echo kommt
  echo(s, 1749);
  NEAR(s.cm(), 30.0f, 0.05f);
  // 8) Intervall unter 60 ms → 60 ms (Datenblatt: sonst stören alte Echos)
  fakeReset();
  fakePins[ECHO].in = LOW;
  SyHcSr04 f{TRIG, ECHO, 10};
  f.begin();
  for (int i = 0; i < 600; i++) {
    fakeNow++;
    fakeMicros += 1000;
    f.update(fakeNow);
    if (fakePins[TRIG].out == LOW && i % 60 == 5) echo(f, 1166), i++;
  }
  CHECK(triggers() == 10);

  printf("hc_sr04: %d Prüfungen, %d Fehler\n", checks, fails);
  return fails ? 1 : 0;
}
