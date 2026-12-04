// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
// Host-Test Versorgung (SyPower), Akku (SyBattery) und Textanzeige (SyDisplay ohne Chip).
//   g++ -std=gnu++17 -Wall -Wextra -I../src -Ifake power_test.cpp -o /tmp/power_test && /tmp/power_test
#include "SketchyardDisplay.h"

static int fails = 0, checks = 0;
#define CHECK(c)                                            \
  do {                                                      \
    checks++;                                               \
    if (!(c)) {                                             \
      fails++;                                              \
      printf("FEHLER %s:%d: %s\n", __FILE__, __LINE__, #c); \
    }                                                       \
  } while (0)

static void run(uint32_t ms) {
  for (uint32_t i = 0; i < ms; i += 5) {
    fakeNow += 5;
    sy::ioLoopAll();
  }
}

/** Anzeige ohne Chip: merkt sich, was gezeichnet wurde. */
class FakeDisplay : public SyDisplay {
public:
  FakeDisplay(SyPower* p, uint8_t lines, uint8_t cols) : SyDisplay(99, p) { setGrid(lines, cols); }
  char shown[MAX_LINES][MAX_COLS + 1] = {};
  int draws = 0, flushes = 0, begins = 0;
  bool powered = true;

protected:
  bool hwBegin() override {
    begins++;
    return true;
  }
  void hwLine(uint8_t i, const char* s) override {
    strcpy(shown[i], s);
    draws++;
  }
  void hwFlush() override { flushes++; }
  void hwPower(bool on) override { powered = on; }
};

// Objekte der Tabelle (statisch wie im erzeugten Kopf)
static SyPower vext{3, true, SyStart::Off, 500};
static SyBattery akku{1, 2, true, 4.9f, 60000};
static SyButton taste{0};
static FakeDisplay anz{&vext, 4, 10};

static void testPower() {
  // Start „aus“: Versorgung erst, wenn der Display-Baustein sie braucht, dann 500 ms Einschwingen
  CHECK(fakePins[3].out == LOW && fakePins[3].mode == OUTPUT);
  run(5);
  CHECK(vext.isOn() && vext.users() == 1 && fakePins[3].out == HIGH);
  CHECK(!anz.ready());
  run(400);
  CHECK(!anz.ready());
  run(200);
  CHECK(anz.ready());
  // weiterer Verbraucher und Freigabe
  vext.use();
  CHECK(vext.users() == 2);
  vext.release();
  CHECK(vext.isOn());
  // OTA/Safe-Mode: alles aus, Display gibt die Versorgung frei
  sy::ioIdleAll();
  CHECK(!vext.isOn() && fakePins[3].out == LOW && vext.users() == 0 && !anz.ready());
}

static void testBattery() {
  // Teiler per GPIO2 nur zum Messen ein; 0,8 V am Pin × 4,9 = 3,92 V
  fakePins[1].adc = 993;  // 993 × 3300 / 4095 = 800 mV
  akku.measureNow();
  fakeNote("|");
  run(5);
  CHECK(fakePins[2].out == HIGH);  // Teiler ein, wartet 20 ms
  run(30);
  CHECK(fakePins[2].out == LOW);  // gemessen, Teiler wieder aus
  CHECK(akku.pinMillivolts() == 800);
  CHECK(akku.volts() > 3.919f && akku.volts() < 3.921f);
  CHECK(akku.percent() > 68 && akku.percent() < 69);  // zwischen 3,86 V (60 %) und 3,93 V (70 %)
  // nächste Messung erst nach dem Intervall
  fakePins[1].adc = 0;
  run(1000);
  CHECK(akku.pinMillivolts() == 800);
  run(60000);
  CHECK(akku.pinMillivolts() == 0 && akku.percent() == 0);
}

static void testDisplay() {
  sy::ioBeginAll();  // schon gestartet – keine Wirkung
  run(600);
  CHECK(anz.ready());
  int d0 = anz.draws;
  anz.line(0, "Akku %.2f V", 3.712);
  anz.line(1, "1234567890ABC");  // länger als 10 Spalten
  run(150);
  CHECK(!strcmp(anz.shown[0], "Akku 3.71 "));
  CHECK(!strcmp(anz.shown[1], "1234567890"));
  CHECK(anz.draws == d0 + 2);
  // gleicher Text → nicht neu zeichnen
  anz.line(0, "Akku %.2f V", 3.712);
  run(150);
  CHECK(anz.draws == d0 + 2);
  // Zeile außerhalb → ignoriert
  anz.text(7, "x");
  // value(): NAN → "--"
  anz.value(2, "T", NAN, 1, "C");
  anz.value(3, "T", 21.46f, 1, "C");
  run(150);
  CHECK(!strcmp(anz.shown[2], "T -- C"));
  CHECK(!strcmp(anz.shown[3], "T 21.5 C"));
  // höchstens alle 100 ms zeichnen
  int d1 = anz.draws;
  anz.line(0, "a");
  run(5);
  anz.line(0, "b");
  run(5);
  CHECK(anz.draws <= d1 + 1);
  run(150);
  CHECK(!strcmp(anz.shown[0], "b"));
  // Seiten: Taster blättert sofort beim Drücken, auch wenn er lange gehalten wird
  anz.setPages(2);
  anz.attachButton(taste);
  CHECK(anz.page() == 0);
  fakePins[0].in = LOW;  // gedrückt (Pull-up, invertiert)
  run(100);
  CHECK(anz.page() == 1);
  run(2000);  // lang halten: kein weiteres Blättern
  CHECK(anz.page() == 1);
  fakePins[0].in = HIGH;
  run(600);
  CHECK(anz.page() == 1);
  // beim Blättern sind alle Zeilen leer
  run(150);
  CHECK(!anz.shown[0][0] && !anz.shown[1][0] && !anz.shown[3][0]);
  fakePins[0].in = LOW;
  run(100);
  fakePins[0].in = HIGH;
  run(100);
  CHECK(anz.page() == 0);
  // aus/ein
  anz.setOn(false);
  CHECK(!anz.powered && !anz.isOn());
  anz.setOn(true);
  CHECK(anz.powered);
  CHECK(anz.begins == 2);  // nach ioIdleAll (testPower) neu eingerichtet, seitdem nicht mehr
}

int main() {
  fakeReset();
  sy::ioBeginAll();
  testPower();
  // neu starten (nach ioIdleAll ist die Anzeige wieder „nicht bereit“)
  testBattery();
  testDisplay();
  printf("%d Prüfungen, %d Fehler\n", checks, fails);
  return fails ? 1 : 0;
}
