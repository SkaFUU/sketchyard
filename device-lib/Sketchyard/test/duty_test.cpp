// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
// Host-Test EU868-Teilbänder und Sendezeit-Wächter (sy/duty.h): Dauersenden bleibt in JEDER Stunde ≤ 10 %.
//   g++ -std=gnu++17 -Wall -Wextra -I../src duty_test.cpp -o /tmp/duty_test && /tmp/duty_test
#include <stdio.h>
#include <vector>
#include "sy/duty.h"

static int fails = 0, checks = 0;
#define CHECK(c)                                            \
  do {                                                      \
    checks++;                                               \
    if (!(c)) {                                             \
      fails++;                                              \
      printf("FEHLER %s:%d: %s\n", __FILE__, __LINE__, #c); \
    }                                                       \
  } while (0)

struct Tx {
  uint64_t at;  // ms seit Teststart (ohne Überlauf)
  uint32_t air;
};

/** Höchste Sendezeit in irgendeinem Fenster von 3600 s (exakt, über alle Startpunkte). */
static uint64_t worstHour(const std::vector<Tx>& v) {
  uint64_t worst = 0;
  for (size_t i = 0; i < v.size(); i++) {
    uint64_t s = 0;
    for (size_t k = i; k < v.size() && v[k].at < v[i].at + 3600000ULL; k++) s += v[k].air;
    if (s > worst) worst = s;
  }
  return worst;
}

/** Dauersenden: so oft wie erlaubt Pakete mit air ms schicken, über hours Stunden ab start. */
static std::vector<Tx> blast(uint32_t air, uint32_t start, int hours, uint16_t permille = 100) {
  sy::DutyCycle d(permille);
  std::vector<Tx> v;
  for (uint32_t t = start; t - start < (uint32_t)hours * 3600000UL; t += 7) {
    if (d.allowed(air, t)) {
      d.add(air, t);
      v.push_back({(uint64_t)(uint32_t)(t - start), air});
      t += air;  // während des Sendens nichts anderes
    }
  }
  return v;
}

int main() {
  // Teilbänder: Anwender-Kanal 869,525 MHz / 125 kHz liegt ganz im 10-%-Band, 27 dBm erlaubt
  const sy::Eu868Band* b = sy::eu868Band(869525000, 125000);
  CHECK(b && b->dutyPermille == 100 && b->maxDbm == 27);
  CHECK(sy::eu868Band(869525000, 250000) && sy::eu868Band(869525000, 250000)->dutyPermille == 100);  // 869,4–869,65 genau
  CHECK(!sy::eu868Band(869525000, 500000));                                                         // ragt hinaus
  CHECK(!sy::eu868Band(869300000, 125000));                                                         // Lücke 869,2–869,4
  CHECK(sy::eu868Band(868100000, 125000)->dutyPermille == 10 && sy::eu868Band(868100000, 125000)->maxDbm == 14);
  CHECK(sy::eu868Band(869000000, 125000)->dutyPermille == 1);
  CHECK(sy::eu868Band(864100000, 125000)->dutyPermille == 1);   // 863–865 MHz: 0,1 %
  CHECK(sy::eu868Band(865100000, 125000)->dutyPermille == 10);  // 865–868 MHz: 1 %
  CHECK(!sy::eu868Band(864950000, 125000));                     // Kanal über 865 MHz hinweg
  CHECK(!sy::eu868Band(915000000, 125000) && !sy::eu868Band(433000000, 125000) && !sy::eu868Band(0, 125000));

  // Dauersenden mit 10 %: jede Stunde ≤ 360 s, und der Wächter nutzt das Budget weitgehend
  for (uint32_t air : {41u, 370u, 1500u}) {  // SF7 kurz, SF7 255 Byte, SF12
    auto v = blast(air, 1000, 3);
    uint64_t w = worstHour(v);
    CHECK(w <= 360000);
    uint64_t total = 0;
    for (auto& t : v) total += t.air;
    CHECK(total >= 3 * 360000ULL * 9 / 10);  // nicht übervorsichtig: ≥ 90 % des Erlaubten
    if (w > 360000) printf("  air %u: schlimmste Stunde %llu ms\n", air, (unsigned long long)w);
  }
  // 1 % und 0,1 %
  CHECK(worstHour(blast(100, 0, 2, 10)) <= 36000);
  CHECK(worstHour(blast(50, 0, 2, 1)) <= 3600);
  // millis()-Überlauf mitten im Test
  CHECK(worstHour(blast(370, 0xFFFFFFFFUL - 1800000UL, 2)) <= 360000);

  // Wartezeit: nach vollem Budget sagt waitMs, wann es wieder geht – und dann geht es wirklich
  {
    sy::DutyCycle d(100);
    uint32_t t = 5000;
    while (d.allowed(1000, t)) d.add(1000, t), t += 1000;
    CHECK(d.usedMs(t) == 360000 && d.usedPermilleOfBudget(t) == 1000);
    uint32_t w = d.waitMs(1000, t);
    CHECK(w > 0 && w <= 3600000UL);
    CHECK(!d.allowed(1000, t + w - 1));
    CHECK(d.allowed(1000, t + w));
    CHECK(d.waitMs(400000, t) == 0xFFFFFFFFUL);  // länger als das ganze Budget: nie
  }
  // Absturz-Schleife: alle 4 s Neustart (millis ab 0), Stand aus dem RTC-Speicher – auch über Neustarts
  // in JEDER Stunde ≤ 10 %; ohne Sichern wäre es ein Vielfaches
  for (bool keep : {true, false}) {
    sy::DutySnap snap{};
    std::vector<Tx> v;
    uint64_t real = 0;
    for (int boot = 0; boot < 2 * 900; boot++) {  // 2 Stunden
      sy::DutyCycle d(100);
      uint32_t t = 300;  // millis nach dem Start
      if (keep && boot) CHECK(d.load(snap, t));
      for (; t < 4000; t += 10)
        if (d.allowed(370, t)) {  // HELLO + Discovery: so viel wie erlaubt
          d.add(370, t);
          d.save(snap);
          v.push_back({real + t, 370});
          t += 370;
        }
      real += 4000;
    }
    uint64_t w = worstHour(v);
    if (keep)
      CHECK(w <= 360000);
    else
      CHECK(w > 360000);  // Gegenprobe: der Test erkennt das Problem
  }
  // Stand mit Zufallsinhalt (nach dem Einschalten) oder verändert → nicht übernommen
  {
    sy::DutyCycle d(100);
    d.add(1000, 0);
    sy::DutySnap s;
    d.save(s);
    CHECK(s.valid());
    sy::DutyCycle d2(100);
    CHECK(d2.load(s, 50) && d2.usedMs(50) == 1000);
    s.bins[3] ^= 1;
    CHECK(!s.valid() && !sy::DutyCycle(100).load(s, 0));
    sy::DutySnap z{};
    CHECK(!z.valid());
  }
  // Grenze 0 (kein Band) → nie senden
  {
    sy::DutyCycle d(0);
    CHECK(!d.allowed(1, 0));
  }
  printf("%d Prüfungen, %d Fehler\n", checks, fails);
  return fails ? 1 : 0;
}
