// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
// Host-Test Beispiel PresenceSwitch: Nachlauf, Betriebsart, Warten auf HA, Überlauf nach 49,7 Tagen, Entprellung.
//   g++ -std=gnu++17 -Wall -Wextra runon_test.cpp -o runon_test && ./runon_test
#include <stdio.h>
#include "../examples/PresenceSwitch/src/runon.h"

static int fails = 0, checks = 0;
#define CHECK(cond)                                       \
  do {                                                    \
    ++checks;                                             \
    if (!(cond)) {                                        \
      ++fails;                                            \
      printf("  FEHLER Zeile %d: %s\n", __LINE__, #cond); \
    }                                                     \
  } while (0)

static void testRunOn() {
  RunOn r;
  r.runOnS = 30;
  CHECK(!r.update(false, 0));            // nie jemand da → aus
  CHECK(r.update(true, 1000));           // jemand da → an
  CHECK(r.update(false, 2000));          // weg → Nachlauf
  CHECK(r.leftS(2000) == 29);
  CHECK(r.update(false, 30999));         // 29,999 s nach dem letzten Erkennen → noch an
  CHECK(!r.update(false, 31000));        // 30 s → aus
  CHECK(r.leftS(31000) == 0);
  CHECK(r.update(true, 40000));          // wieder da → an
  r.runOnS = 5;                          // kürzere Nachlaufzeit gilt sofort
  CHECK(!r.update(false, 45000));
}

static void testModes() {
  RunOn r;
  r.runOnS = 60;
  r.setMode(RunOn::ON);
  CHECK(r.update(false, 0));             // On: an ohne Anwesenheit
  r.setMode(RunOn::OFF);
  CHECK(!r.update(true, 1000));          // Off: aus trotz Anwesenheit
  r.setMode(RunOn::AUTO);
  CHECK(r.update(true, 2000));
  // N2: Wechsel auf Off löscht die letzte Anwesenheit – zurück auf Auto ohne jemanden bleibt aus
  r.setMode(RunOn::OFF);
  CHECK(!r.update(false, 3000));
  r.setMode(RunOn::AUTO);
  CHECK(!r.update(false, 4000));
  CHECK(r.leftS(4000) == 0);
}

static void testWaiting() {
  RunOn r;
  CHECK(!r.update(true, 0, true));       // N1: Auto wartet auf HA → aus, auch mit Anwesenheit
  CHECK(r.update(true, 500, false));     // Wert da (bzw. Frist um) → schaltet
  r.setMode(RunOn::ON);
  CHECK(r.update(false, 600, true));     // On braucht kein Warten
}

static void testWrap() {
  // M1: einmal da, dann 49,7 Tage niemand → bleibt aus (ohne Fix kam nowMs - lastMs_ wieder klein heraus)
  RunOn r;
  r.runOnS = 60;
  CHECK(r.update(true, 1000));
  uint32_t t = 1000;
  bool on = false;
  for (int i = 0; i < 60 * 24 * 50; i++) {  // 50 Tage in Minutenschritten, über den Überlauf von millis()
    t += 60000UL;
    if (r.update(false, t)) on = true;  // ab der ersten Minute ist der Nachlauf (60 s) vorbei
  }
  CHECK(!on);
  // genau ein Überlauf nach dem letzten Erkennen, nur selten aufgerufen (Ablauf in On/Off verpasst)
  RunOn s;
  s.runOnS = 60;
  CHECK(s.update(true, 0xFFFF0000UL));
  s.setMode(RunOn::ON);
  CHECK(s.update(false, (uint32_t)(0xFFFF0000UL + 120000UL)));  // in On läuft der Nachlauf trotzdem ab
  s.setMode(RunOn::AUTO);
  CHECK(!s.update(false, (uint32_t)(0xFFFF0000UL + 4294967295UL - 1000UL)));  // fast 49,7 Tage später: aus
  CHECK(!s.update(false, 0xFFFF0000UL + 30000UL));                 // gewrappt auf „30 s danach“: aus
}

static void testPresence() {
  Presence p;
  CHECK(!p.update(false, 0) && !p.changed());
  CHECK(p.update(true, 100) && p.changed());       // da → sofort an
  // 10-Hz-Flattern (50 ms da, 50 ms weg) über 5 s: bleibt an, genau 0 Wechsel
  int changes = 0;
  uint32_t t = 100;
  for (int i = 0; i < 100; i++) {
    t += 50;
    p.update(i % 2 == 0 ? false : true, t);
    if (p.changed()) ++changes;
    CHECK(p.state());
  }
  CHECK(changes == 0);
  // dann wirklich weg: erst nach 1 s stabil aus, genau ein Wechsel
  p.update(false, t += 50);
  uint32_t goneAt = t;
  CHECK(p.update(false, goneAt + 999) && !p.changed());
  CHECK(!p.update(false, goneAt + 1000) && p.changed());
  CHECK(!p.update(false, goneAt + 2000) && !p.changed());  // bleibt aus, keine weitere Meldung
  // kurz weg (< 1 s) und wieder da: kein Wechsel
  CHECK(p.update(true, 10000) && p.changed());
  CHECK(p.update(false, 10500) && !p.changed());
  CHECK(p.update(true, 10900) && !p.changed());
  CHECK(p.update(false, 11000) && !p.changed());     // Weg-Frist beginnt neu
  CHECK(p.update(false, 11999) && !p.changed());
  CHECK(!p.update(false, 12000) && p.changed());
  // Überlauf von millis(): Frist über 0xFFFFFFFF hinweg
  Presence q;
  q.update(true, 0xFFFFFE00UL);
  q.update(false, 0xFFFFFF00UL);
  CHECK(q.update(false, 0x000002E7UL));              // 999 ms nach dem Weggehen
  CHECK(!q.update(false, 0x000002E8UL));             // 1000 ms
}

int main() {
  testRunOn();
  testModes();
  testWaiting();
  testWrap();
  testPresence();
  printf("runon: %d Prüfungen, %d Fehler\n", checks, fails);
  return fails ? 1 : 0;
}
