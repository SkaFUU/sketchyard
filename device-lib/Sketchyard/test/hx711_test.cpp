// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
// Host-Test HX711: Kern (sy/hx711.h) und SyHx711 an einem simulierten Chip (fakeWriteHook).
//   g++ -std=gnu++17 -Wall -Wextra -Ifake -I../src hx711_test.cpp -o hx711_test && ./hx711_test
// Mit HA (erster Bericht erst nach dem Einschwingen):
//   g++ -std=gnu++17 -Wall -Wextra -Ifakeha -I../src -DSY_HA=1 hx711_test.cpp -o hx711_ha && ./hx711_ha
#include <Arduino.h>
#include <math.h>
#include <string>
#include "SketchyardIO.h"
#include "SketchyardHX711.h"

static int fails = 0, checks = 0;
#define CHECK(cond)                                                                        \
  do {                                                                                     \
    ++checks;                                                                              \
    if (!(cond)) {                                                                         \
      ++fails;                                                                             \
      printf("  FEHLER Zeile %d: %s (t=%lu)\n", __LINE__, #cond, (unsigned long)fakeNow); \
    }                                                                                      \
  } while (0)
static bool near(float a, float b, float eps = 0.01f) { return fabsf(a - b) <= eps; }

// ---- Kern ----
static void testCore() {
  CHECK(sy::hx711Signed(0x000001) == 1);
  CHECK(sy::hx711Signed(0x7FFFFF) == 8388607);
  CHECK(sy::hx711Signed(0xFFFFFF) == -1);
  CHECK(sy::hx711Signed(0x800000) == -8388608);
  CHECK(sy::hx711Signed(0x12FFFFFF) == -1);  // obere Bits egal
  CHECK(sy::hx711Extra(128) == 1 && sy::hx711Extra(32) == 2 && sy::hx711Extra(64) == 3 && sy::hx711Extra(7) == 1);
  CHECK(sy::hx711Saturated(0x7FFFFF) && sy::hx711Saturated(-0x800000) && !sy::hx711Saturated(0x7FFFFE));
  // 24 Bits MSB zuerst, Zusatztakte zählen mit, verändern den Wert nicht
  const uint32_t pat = 0xA5C3F1;
  int n = 0;
  uint32_t v = sy::hx711Shift(3, [&]() {
    bool b = n < 24 ? ((pat >> (23 - n)) & 1) : true;
    n++;
    return b;
  });
  CHECK(v == pat && n == 27);
  // gleitender Mittelwert
  sy::Hx711Avg a(4);
  CHECK(a.count() == 0 && a.mean() == 0.0f && !a.full());
  for (int i = 1; i <= 4; i++) a.add(i * 10);
  CHECK(a.full() && near(a.mean(), 25));
  a.add(90);  // 10 fällt heraus → 20,30,40,90
  CHECK(near(a.mean(), 45) && a.count() == 4);
  a.add(-8388608);
  a.add(-8388608);
  a.add(-8388608);
  a.add(-8388608);
  CHECK(near(a.mean(), -8388608.0f, 1));
  sy::Hx711Avg z(0), big(200);
  CHECK(z.size() == 1 && big.size() == sy::Hx711Avg::MAX);
  // Gewicht und Faktor
  CHECK(near(sy::hx711Weight(11000, 1000, 20), 500));
  CHECK(near(sy::hx711Weight(1500, 1000, 0), 500));  // Faktor 0 gilt als 1
  CHECK(near(sy::hx711Factor(11000, 1000, 500), 20));
  CHECK(sy::hx711Factor(11000, 1000, 0) == 0.0f);
  CHECK(sy::hx711Factor(1000, 1000, 500) == 0.0f);
  CHECK(near(sy::hx711Factor(-9000, 1000, 500), -20));  // Zelle andersherum verdrahtet
}

// ---- simulierter HX711 ----
static constexpr uint8_t DOUT = 16, SCK = 17;
struct Chip {
  int32_t value = 0;
  int clocks = 0, lastClocks = 0;
  uint32_t riseUs = 0, maxHighUs = 0;
  void load(int32_t v) {
    value = v;
    clocks = 0;
    fakePins[DOUT].in = LOW;  // Wandlung fertig
  }
} chip;
static void hook(uint8_t pin, int v) {
  if (pin != SCK) return;
  if (v == HIGH) {
    chip.riseUs = fakeMicros;
    if (chip.clocks < 24) fakePins[DOUT].in = ((uint32_t)chip.value >> (23 - chip.clocks)) & 1;
    else fakePins[DOUT].in = HIGH;  // ab dem 25. Takt: nicht bereit
    chip.clocks++;
    chip.lastClocks = chip.clocks;
  } else {
    uint32_t h = fakeMicros - chip.riseUs;
    if (h > chip.maxHighUs) chip.maxHighUs = h;
  }
}
static std::string notes;
static void note(const char* m) {
  notes += m;
  notes += ';';
}
static void fresh() {
  fakeReset();
  fakeNow = 1000;
  sy::IoItem::first() = nullptr;
  sy::ioStarted() = false;
  sy::ioNote() = note;
  fakeWriteHook = hook;
  chip = Chip();
  fakePins[DOUT].in = HIGH;
  notes.clear();
}
// ein Wert alle 100 ms (10 Hz)
static void feed(int32_t v, int count = 1) {
  for (int i = 0; i < count; i++) {
    chip.load(v);
    fakeNow += 100;
    fakeLog[0] = 0;  // Pin-Protokoll nicht volllaufen lassen
    sy::ioLoopAll();
  }
}
// die ersten 4 Werte nach Start/Aufwachen/Lücke werden verworfen
static void settle() { feed(0, 4); }

static void testRead() {
  fresh();
  SyHx711 w{DOUT, SCK, 128, 4, 0, "g", 1, 1000, "W1"};
  sy::ioBeginAll();
  CHECK(fakePins[SCK].mode == OUTPUT && fakePins[SCK].out == LOW);
  CHECK(isnan(w.weight()) && !w.ok());
  settle();
  feed(1234);
  CHECK(w.raw() == 1234 && w.ok() && near(w.weight(), 1234));
  CHECK(chip.lastClocks == 25);           // Verstärkung 128 = 1 Zusatztakt
  CHECK(chip.maxHighUs <= 60 && chip.maxHighUs >= 1);  // nie lange high (sonst Abschalten)
  CHECK(fakePins[SCK].out == LOW);
  feed(-5000);
  CHECK(w.raw() == -5000 && near(w.average(), (1234 - 5000) / 2.0f));
  // ohne fertige Wandlung kein Takt
  int c = chip.lastClocks;
  chip.clocks = 0;
  chip.lastClocks = 0;
  fakePins[DOUT].in = HIGH;
  fakeNow += 50;
  sy::ioLoopAll();
  CHECK(chip.lastClocks == 0);
  (void)c;
}

static void testGain() {
  fresh();
  SyHx711 a{DOUT, SCK, 64, 1, 0, "g", 1, 1000, "G64"};
  sy::ioBeginAll();
  feed(1);
  CHECK(chip.lastClocks == 27);
  fresh();
  SyHx711 b{DOUT, SCK, 32, 1, 0, "g", 1, 1000, "G32"};
  sy::ioBeginAll();
  feed(1);
  CHECK(chip.lastClocks == 26);
  fresh();
  SyHx711 c{DOUT, SCK, 99, 1, 0, "g", 1, 1000, "G99"};  // ungültig → 128
  sy::ioBeginAll();
  feed(1);
  CHECK(chip.lastClocks == 25);
}

static void testTareCalibrate() {
  fresh();
  SyHx711 w{DOUT, SCK, 128, 4, 1000, "g", 1, 1000, "W2"};
  sy::ioBeginAll();
  settle();
  feed(800, 4);
  w.tare();
  feed(1000, 3);  // erst 3 frische Werte: noch nicht
  CHECK(near(w.offset(), 0));
  feed(1000);
  CHECK(near(w.offset(), 1000));  // nur frische Werte (die 800 vor tare zählen nicht)
  CHECK(near(w.weight(), 0));
  CHECK(notes.find("tare done") != std::string::npos);
  w.calibrate(500);
  feed(11000, 4);
  CHECK(near(w.factor(), 20));
  CHECK(near(w.weight(), 500));
  CHECK(notes.find("calibrated") != std::string::npos);
  // Kalibrieren ohne Ausschlag scheitert, Faktor bleibt
  feed(1000, 4);
  w.calibrate(500);
  feed(1000, 4);
  CHECK(near(w.factor(), 20));
  CHECK(notes.find("calibration failed") != std::string::npos);
  // Faktor direkt: 0 und NAN werden ignoriert
  w.setFactor(0);
  w.setFactor(NAN);
  CHECK(near(w.factor(), 20));
  w.setFactor(-4);
  CHECK(near(w.factor(), -4));
}

static void testSaturationAndLoss() {
  fresh();
  SyHx711 w{DOUT, SCK, 128, 2, 0, "g", 1, 1000, "W3"};
  sy::ioBeginAll();
  settle();
  feed(100, 2);
  feed(0x7FFFFF, 3);
  CHECK(!w.ok());
  CHECK(near(w.weight(), 100));  // Randwerte nicht gemittelt
  size_t n = 0;
  for (size_t p = 0; (p = notes.find("at the limit", p)) != std::string::npos; p++) n++;
  CHECK(n == 1);
  feed(-0x800000);
  feed(200);
  CHECK(w.ok());
  // Leitung weg: DOUT bleibt high → nach > 1 s einmal gemeldet
  fakePins[DOUT].in = HIGH;
  for (int i = 0; i < 30; i++) {
    fakeNow += 100;
    sy::ioLoopAll();
  }
  CHECK(!w.ok());
  n = 0;
  for (size_t p = 0; (p = notes.find("no data", p)) != std::string::npos; p++) n++;
  CHECK(n == 1);
  feed(200, 4);  // nach der Lücke: 4 Werte verworfen
  CHECK(!w.ok());
  feed(200);
  CHECK(w.ok() && notes.find("data again") != std::string::npos);
}

// N1: erste 4 Werte nach Start, Aufwachen (idle → begin) und Lücke > 0,5 s verworfen; HA-Bericht erst danach
static void testSettle() {
  fresh();
  SyHx711 w{DOUT, SCK, 128, 2, 0, "g", 1, 1000, "S1"};
  sy::ioBeginAll();
  CHECK(w.settling() == 4);
  feed(9999, 3);  // Einschwingwerte (falsch) – zählen nicht
  CHECK(w.settling() == 1 && isnan(w.weight()) && !w.ok());
  CHECK(w.raw() == 9999);  // Rohwert ist trotzdem sichtbar
  feed(9999);
  CHECK(w.settling() == 0 && isnan(w.weight()) && !w.ok());  // HA-Bericht braucht Werte im Mittel und ok()
  feed(500, 2);
  CHECK(w.ok() && near(w.weight(), 500));
  // Lücke 0,4 s: kein Neustart des Einschwingens
  fakePins[DOUT].in = HIGH;
  fakeNow += 300;
  sy::ioLoopAll();
  feed(500);
  CHECK(w.settling() == 0 && w.ok());
  // Lücke 0,6 s: alte Werte gelten nicht mehr, 4 Werte verwerfen, ok() erst danach
  fakeNow += 600;
  sy::ioLoopAll();
  feed(7000, 4);
  CHECK(!w.ok() && isnan(w.weight()));
  feed(800, 2);
  CHECK(w.ok() && near(w.weight(), 800));
  // Aufwachen/OTA-Abbruch: idle() und begin() → wieder einschwingen
  sy::ioIdleAll();
  w.begin();
  CHECK(w.settling() == 4 && !w.ok());
  feed(800, 4);
  CHECK(!w.ok());
  feed(800);
  CHECK(w.ok());
}

// M2: DOUT mit Pull-up – abgezogene DT-Leitung liest high, kein Takt, "no data" nach 1 s
static void testPullup() {
  fresh();
  SyHx711 w{DOUT, SCK, 128, 2, 0, "g", 1, 1000, "P1"};
  sy::ioBeginAll();
  CHECK(fakePins[DOUT].mode == INPUT_PULLUP);
  fakePins[DOUT].open = true;  // ohne Pull-up läse die offene Leitung low = "fertig" → Zufallswerte
  for (int i = 0; i < 15; i++) {
    fakeNow += 100;
    sy::ioLoopAll();
  }
  CHECK(chip.lastClocks == 0 && !w.ok());
  CHECK(notes.find("no data") != std::string::npos);
}

#if SY_HA
// N1: erster HA-Bericht erst nach den verworfenen Werten (Build mit -Ifakeha -DSY_HA=1)
static void testHaFirstReport() {
  fresh();
  SyHx711 w{DOUT, SCK, 128, 2, 0, "g", 1, 100, "H1"};
  HaSensor s{"h1"};
  w.attachWeight(s);
  sy::ioBeginAll();
  feed(9999, 4);
  CHECK(!*s.getValue());  // Einschwingwerte nie an HA
  feed(500);
  CHECK(!strcmp(s.getValue(), "500.0"));
  // nach einer Lücke wieder erst nach 4 verworfenen Werten
  fakeNow += 600;
  sy::ioLoopAll();
  feed(7777, 4);
  CHECK(!strcmp(s.getValue(), "500.0"));
  feed(800);
  CHECK(!strcmp(s.getValue(), "800.0"));
}
#endif

// M1: Tiefschlaf hält SCK (HX711 aus), Ausgänge ihren Pin, Eingänge nichts
static void testHoldPins() {
  fresh();
  SyHx711 w{DOUT, SCK};
  SyOutput o{5};
  SyInput in{6};
  uint8_t p[4] = {0, 0, 0, 0};
  CHECK(w.holdPins(p) == 1 && p[0] == SCK);
  CHECK(o.holdPins(p) == 1 && p[0] == 5);
  CHECK(in.holdPins(p) == 0);
}

static void testIdle() {
  fresh();
  SyHx711 w{DOUT, SCK};
  sy::ioBeginAll();
  sy::ioIdleAll();
  CHECK(fakePins[SCK].out == HIGH);  // > 60 µs high = HX711 aus
  w.begin();
  CHECK(fakePins[SCK].out == LOW);
}

int main() {
  testCore();
  testRead();
  testGain();
  testTareCalibrate();
  testSaturationAndLoss();
  testIdle();
  testSettle();
  testPullup();
  testHoldPins();
#if SY_HA
  testHaFirstReport();
#endif
  printf("hx711_test: %d/%d ok\n", checks - fails, checks);
  return fails ? 1 : 0;
}
