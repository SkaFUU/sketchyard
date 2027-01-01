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
          d.save(snap, t);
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
  // Tiefschlaf (A26): alle 10 s 3 s wach, millis ab 0, RTC-Uhr läuft weiter. Mit RTC-Zeit füllt sich
  // das Budget wieder (jede Stunde wieder senden) und bleibt in JEDER Stunde ≤ 10 %; ohne RTC-Zeit
  // (vorsichtig, wie bis 0.14) wäre nach dem ersten vollen Budget Schluss.
  for (bool rtc : {true, false}) {
    sy::DutySnap snap{};
    std::vector<Tx> v;
    uint64_t real = 0;
    for (int wake = 0; wake < 5 * 360; wake++) {  // 5 Stunden
      sy::DutyCycle d(100);
      uint32_t t = 200;
      if (wake) CHECK(d.load(snap, t, rtc ? (real + t) * 1000 + 7 : 0));
      for (; t < 3000; t += 10)
        if (d.allowed(400, t)) {
          d.add(400, t);
          d.save(snap, t, rtc ? (real + t) * 1000 + 7 : 0);
          v.push_back({real + t, 400});
          t += 400;
        }
      real += 10000;
    }
    uint64_t w = worstHour(v), last = 0, total = 0;
    for (const Tx& x : v) total += x.air, last = x.at;
    CHECK(w <= 360000);
    if (rtc)
      CHECK(last > 4 * 3600000ULL && total > 4 * 300000ULL);  // sendet auch in der 5. Stunde noch
    else
      CHECK(total <= 360000);  // Gegenprobe: ohne Uhr nie wieder Budget
  }
  // Uhr lief rückwärts (RTC zurückgesetzt) oder springt sehr weit: vorsichtig bzw. alles vorbei
  {
    sy::DutyCycle d(100);
    d.add(300000, 1000);
    sy::DutySnap s;
    d.save(s, 2000, 5000000000ULL);
    sy::DutyCycle back(100), far(100), mid(100);
    CHECK(back.load(s, 10, 1000) && back.usedMs(10) == 300000);           // rückwärts: nichts abgezogen
    CHECK(far.load(s, 10, 5000000000ULL + 99ULL * 3600000000ULL) && far.usedMs(10) == 0);
    CHECK(mid.load(s, 10, 5000000000ULL + 30ULL * 60000000ULL) && mid.usedMs(10) == 300000);  // 30 min: zählt noch
    sy::DutyCycle end(100);
    CHECK(end.load(s, 10, 5000000000ULL + 61ULL * 60000000ULL) && end.usedMs(10) == 0);     // 61 min: herausgefallen
  }
  // Stand mit Zufallsinhalt (nach dem Einschalten) oder verändert → nicht übernommen
  {
    sy::DutyCycle d(100);
    d.add(1000, 0);
    sy::DutySnap s;
    d.save(s, 0);
    CHECK(s.valid());
    sy::DutyCycle d2(100);
    CHECK(d2.load(s, 50) && d2.usedMs(50) == 1000);
    s.bins[3] ^= 1;
    CHECK(!s.valid() && !sy::DutyCycle(100).load(s, 0));
    sy::DutySnap z{};
    CHECK(!z.valid());
  }
  // A33 Befehls-Reserve: Abfragen belegen in JEDER Stunde höchstens die halbe Reserve (SF12 im 10-%- und 1-%-Band),
  // mindestens 60 s Abstand; ohne Reserve oder wenn nicht einmal eine Abfrage hineinpasst: nie
  {
    struct C {
      uint16_t permille;
      uint8_t pct;
      uint32_t air;
    } cs[] = {{100, 20, 41}, {100, 20, 1319}, {10, 20, 1319}, {100, 50, 1319}, {10, 50, 41}, {1, 20, 41}};
    for (const C& c : cs) {
      uint32_t budget = 3600UL * c.permille, half = budget * c.pct / 200;
      uint32_t T = sy::reservePollMs(budget, c.pct, c.air, 60000);
      CHECK(T >= 60000);
      std::vector<Tx> v;
      for (uint64_t t = 0; T != 0xFFFFFFFFUL && t < 3 * 3600000ULL; t += T) v.push_back({t, c.air});
      uint64_t w = worstHour(v);
      CHECK(w <= half);
      if (w > half) printf("  %u‰ %u%% air %u: Abfragen %llu ms > %u ms\n", c.permille, c.pct, c.air, (unsigned long long)w, half);
    }
    CHECK(sy::reservePollMs(360000, 20, 41, 60000) == 60000);              // SF7, 10 %: Mindestabstand
    uint32_t t12 = sy::reservePollMs(360000, 20, 1319, 60000);             // SF12, 10 %: ~2,2 min
    CHECK(t12 > 120000 && t12 < 150000);
    uint32_t t12b = sy::reservePollMs(36000, 20, 1319, 60000);             // SF12, 1 %: ~35 min
    CHECK(t12b > 30 * 60000UL && t12b < 40 * 60000UL);
    CHECK(sy::reservePollMs(360000, 0, 41, 60000) == 0xFFFFFFFFUL);        // keine Reserve
    CHECK(sy::reservePollMs(3600, 20, 1319, 60000) == 0xFFFFFFFFUL);       // 0,1 %: passt nicht einmal eine
  }
  // 1.1.3: spätester Uplink vor „offline“ des Gateways (1800 s): Abstand + nächster Schlaf + Wachzeit bleiben darunter
  for (uint32_t sl : {0u, 60u, 300u, 600u, 900u, 1200u, 1500u, 1600u}) {
    uint32_t k = sy::keepAliveMs(1800, sl, 30) / 1000;
    CHECK(k >= 60 && k + sl * 21 / 20 + 30 < 1800);  // ein weiterer Schlaf passt immer noch hinein
  }
  CHECK(sy::keepAliveMs(1800, 7200, 30) == 60000);  // passt nie: kleinster Abstand
  // 1.3: zyklische Abfrage – höchstens ein Viertel der Sendezeit, Vorgabe des Gateways gilt, langsamer ohne Antwort
  for (uint32_t budget : {360000u, 36000u, 3600u})
    for (uint32_t air : {41u, 72u, 250u, 1319u}) {
      uint32_t m = sy::cyclicPollMin(budget, air);
      CHECK(m == 86400000u || 3600000ULL * air <= (uint64_t)m * (budget / 4));
    }
  CHECK(sy::cyclicPollMin(0, 41) == 86400000u);
  CHECK(sy::cyclicPollMs(5000, 1, 1700, 0, true) == 5000);
  CHECK(sy::cyclicPollMs(5000, 9, 1700, 0, true) == 9000);
  CHECK(sy::cyclicPollMs(1000, 1, 1700, 2, true) == 1700);
  CHECK(sy::cyclicPollMs(1000, 1, 1700, 3, true) == 30000);
  CHECK(sy::cyclicPollMs(10000, 1, 1700, 0, false) == 60000);
  for (uint32_t c = 1; c <= 16; c++)
    for (uint32_t air : {41u, 72u, 250u}) {
      uint8_t s = sy::gatewayPollS(360000, air, c);
      CHECK(s >= 1 && (s == 255 || (uint64_t)3600 * air * c <= (uint64_t)s * 144000));  // 40 % von 360 s
    }
  CHECK(sy::gatewayPollS(360000, 51, 0) == sy::gatewayPollS(360000, 51, 1) && sy::gatewayPollS(0, 51, 1) == 255);
  // Grenze 0 (kein Band) → nie senden
  {
    sy::DutyCycle d(0);
    CHECK(!d.allowed(1, 0));
  }
  printf("%d Prüfungen, %d Fehler\n", checks, fails);
  return fails ? 1 : 0;
}
