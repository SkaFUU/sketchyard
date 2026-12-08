// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
// Host-Test sy::Expander / SyPcf8574 mit Mock-TwoWire (fake/Wire.h).
//   g++ -std=gnu++17 -Wall -Wextra -Ifake -I../src pcf8574_test.cpp -o pcf8574_test && ./pcf8574_test
#include <Arduino.h>
#include <Wire.h>
#include <functional>
#include <string>
#include "SketchyardIO.h"
#include "SketchyardPCF8574.h"

static int fails = 0, checks = 0;
#define CHECK(cond)                                                                        \
  do {                                                                                     \
    ++checks;                                                                              \
    if (!(cond)) {                                                                         \
      ++fails;                                                                             \
      printf("  FEHLER Zeile %d: %s (t=%lu)\n", __LINE__, #cond, (unsigned long)fakeNow); \
    }                                                                                      \
  } while (0)

// PCF8574: ein Byte schreiben = Latches; Lesen = Latch UND äußere Beschaltung (quasi-bidirektional)
struct FakePcf : FakeI2cDev {
  uint8_t latch = 0xFF;  // Latches (nach Einschalten 0xFF)
  uint8_t ext = 0xFF;    // 0 = von außen nach GND gezogen (Taster gedrückt)
  int writes = 0, reads = 0;
  std::string ops;                       // Reihenfolge: W = Schreiben, R = Lesen
  std::function<void()> duringWrite;     // „anderer Kern“ mitten im Schreiben
  bool onRaw(const uint8_t* d, uint8_t n) override {
    if (n != 1) return true;
    if (duringWrite) duringWrite();
    latch = d[0];
    writes++;
    ops += 'W';
    return true;
  }
  void onRead(uint8_t) override {
    ptr = 0;
    reg[0] = latch & ext;
    reads++;
    ops += 'R';
  }
};

static void fresh(FakePcf& chip) {
  fakeReset();
  fakeNow = 1000;
  sy::IoItem::first() = nullptr;
  sy::Expander::first() = nullptr;
  sy::ioStarted() = false;
  sy::ioNote() = fakeNote;
  fakeI2c().clear();
  fakeI2c()[0x20] = &chip;
}
static void tick(uint32_t ms, uint32_t step = 1) {
  for (uint32_t t = 0; t < ms; t += step) {
    fakeNow += step;
    sy::ioLoopAll();
  }
}

// N2: nach dem Umflashen hält der Chip noch die alten Latches (P0 war Ausgang low). Jetzt ist P0 ein
// Taster-Eingang: zuerst 0xFF schreiben, dann lesen – kein falsches fell()/isOn().
static void testReflashLatch() {
  FakePcf chip;
  chip.latch = 0xFE;
  fresh(chip);
  SyPcf8574 exp{Wire, 4, 5, 0x20};
  SyInput taster{SyPin(&exp, 0)};
  SyOutput led{SyPin(&exp, 1)};  // aktiv low, Start aus
  sy::ioBeginAll();
  CHECK(chip.ops.size() >= 2 && chip.ops[0] == 'W' && chip.ops[1] == 'R');
  CHECK(exp.online());
  CHECK(chip.latch == 0xFF);  // P1 aus = high, P0 Eingang = high
  bool fell = false, rose = false;
  for (int i = 0; i < 200; i++) {
    tick(1);
    fell |= taster.fell();
    rose |= taster.rose();
  }
  CHECK(!fell && !rose && !taster.isOn());
  // echter Tastendruck wird erkannt
  chip.ext = 0xFE;
  for (int i = 0; i < 200; i++) {
    tick(1);
    fell |= taster.fell();
    rose |= taster.rose();
  }
  CHECK(taster.isOn() && (fell || rose));
  // Ausgang wird geschrieben, Eingang bleibt 1
  led.on();
  tick(1);
  CHECK(chip.latch == 0xFD);
}

// N1: set() von „außen“ während loop() gerade schreibt – das Dirty-Flag geht nicht verloren
static void testDirtyRace() {
  FakePcf chip;
  fresh(chip);
  SyPcf8574 exp{Wire, 4, 5, 0x20};
  SyOutput a{SyPin(&exp, 2)};
  SyOutput b{SyPin(&exp, 3)};
  sy::ioBeginAll();
  CHECK(chip.latch == 0xFF);
  bool once = true;
  chip.duringWrite = [&]() {
    if (once) {
      once = false;
      b.on();  // zwischen „dirty zurücksetzen“ und dem fertigen Schreiben
    }
  };
  a.on();
  tick(1);
  CHECK((chip.latch & 0x04) == 0);  // a geschrieben
  int w = chip.writes;
  tick(1);  // b hat dirty neu gesetzt → nächster Zyklus schreibt erneut
  CHECK(chip.writes == w + 1);
  CHECK(chip.latch == (uint8_t)~0x0C);
  tick(50);  // danach nichts mehr zu schreiben
  CHECK(chip.writes == w + 1);
}

// N1: Chip fällt weg – Meldung einmal, Eingänge behalten den Stand, neuer Versuch erst nach 5 s,
// dann das ganze Byte neu (Chip war stromlos: Latches 0xFF), danach lesen.
static void testRetry() {
  FakePcf chip;
  fresh(chip);
  SyPcf8574 exp{Wire, 4, 5, 0x20};
  SyOutput rel{SyPin(&exp, 0)};
  SyInput ein{SyPin(&exp, 5)};
  sy::ioBeginAll();
  chip.ext = 0xDF;  // P5 gedrückt
  tick(100);
  CHECK(ein.isOn());
  rel.on();
  tick(1);
  CHECK(chip.latch == 0xFE);
  chip.present = false;
  tick(30);  // nächstes Lesen schlägt fehl
  CHECK(!exp.online());
  CHECK(strstr(fakeLog, "no answer") != nullptr);
  CHECK(ein.isOn());  // Stand bleibt
  // Chip kommt stromlos zurück; vor Ablauf der 5 s kein Zugriff
  chip.present = true;
  chip.latch = 0xFF;
  chip.ext = 0xFF;
  int w = chip.writes, r = chip.reads;
  rel.off();
  rel.on();  // dirty, aber offline
  tick(4000, 10);
  CHECK(chip.writes == w && chip.reads == r);
  CHECK(!exp.online());
  size_t said = 0;
  for (const char* p = fakeLog; (p = strstr(p, "no answer")); p++) said++;
  CHECK(said == 1);  // nur einmal gemeldet
  chip.ops.clear();
  tick(1200, 10);
  CHECK(exp.online());
  CHECK(chip.ops.size() >= 2 && chip.ops[0] == 'W' && chip.ops[1] == 'R');
  CHECK(chip.latch == 0xFE);  // ganzes Byte inkl. Relais neu geschrieben
  CHECK(strstr(fakeLog, "answers again") != nullptr);
  tick(100);
  CHECK(!ein.isOn());  // neuer Stand gelesen
}

int main() {
  testReflashLatch();
  testDirtyRace();
  testRetry();
  printf("pcf8574_test: %d/%d ok\n", checks - fails, checks);
  return fails ? 1 : 0;
}
