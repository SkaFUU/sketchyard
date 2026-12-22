// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
// Host-Test A34 Stufe c: Zeilen der Pin-Tabelle (SyRelay, SyButton, SyPwm, SyAnalog, SyServo, SyDs18,
// SyStepper, SyStrip) an sy::ExtBoard gegen den echten Board-Kern (firmware/sy-ext/ext_board.h) über
// eine simulierte Leitung: Startpegel + sicherer Pegel (aktiv LOW), kein falscher Tastendruck vor der
// ersten Meldung, Werte, Verbindungsverlust → Watchdog → neu online mit nachgeschicktem Servo-Winkel und
// Streifen-Farbe, Schreiben offline läuft auf, Log-Meldungen.
//   g++ -std=gnu++17 -Wall -Wextra -Ifake -I../src extboard_test.cpp -o extboard_test && ./extboard_test
#include <Arduino.h>
#include <deque>
#include <string>
#define SY_PLC_MILLIS() millis()
#include "SketchyardIO.h"
#include "sy/extboard.h"
#include "../../../firmware/sy-ext/ext_board.h"

static int fails = 0, checks = 0;
#define CHECK(cond)                                                                        \
  do {                                                                                     \
    ++checks;                                                                              \
    if (!(cond)) {                                                                         \
      ++fails;                                                                             \
      printf("  FEHLER Zeile %d: %s (t=%lu)\n", __LINE__, #cond, (unsigned long)fakeNow); \
    }                                                                                      \
  } while (0)

using namespace sy::ext;

static const uint8_t PWM_P[3] = {0x68, 0x0E, 0x00};       // 3 5 6 | 9 10 11
static const uint8_t ADC_P[3] = {0x00, 0xC0, 0x3F};       // 14..21
static const uint8_t ADC_ONLY[3] = {0x00, 0x00, 0x30};    // 20 21
static const uint8_t LINK_P[3] = {0x03, 0x00, 0x00};      // 0 1
static const uint8_t SERVO_KILL[3] = {0x00, 0x06, 0x00};  // 9 10
static const syext::Profile NANO = {B_328P, 22, PWM_P, ADC_P, ADC_ONLY, LINK_P, SERVO_KILL, 100};
static const uint32_t ALL = F_DIO | F_ADC | F_PWM | F_EVT | F_SERVO | F_DS18B20 | F_STEPPER | F_LEDSTRIP;

struct Line {
  std::deque<uint8_t> toBoard, toMain;
  bool cut = false;
};

struct SimHal : syext::Hal {
  Line& w;
  uint8_t mode_[72] = {}, out_[72] = {}, in_[72] = {}, pwm_[72] = {}, servo_[72] = {};
  bool pull_[72] = {}, servoOn_[72] = {}, dsOk_[72] = {};
  uint16_t adc_[72] = {};
  int16_t temp_[72] = {};
  uint8_t strip_[72][3] = {};
  int steps = 0;
  explicit SimHal(Line& w) : w(w) {
    for (int i = 0; i < 72; i++) in_[i] = 1;
  }
  uint32_t ms() override { return fakeNow; }
  uint32_t us() override { return fakeNow * 1000u; }
  void write(const uint8_t* d, uint8_t n) override {
    if (!w.cut) w.toMain.insert(w.toMain.end(), d, d + n);
  }
  void mode(uint8_t p, uint8_t m) override { mode_[p] = m; }
  void pullup(uint8_t p, bool on) override { pull_[p] = on; }
  void out(uint8_t p, bool h) override {
    if (h && !out_[p] && p == 4) steps++;  // Pin 4 = STEP
    out_[p] = h;
  }
  bool in(uint8_t p) override { return in_[p]; }
  uint16_t adc(uint8_t p) override { return adc_[p]; }
  void pwm(uint8_t p, uint8_t v) override { pwm_[p] = v; }
  bool servoAttach(uint8_t p) override { return servoOn_[p] = true; }
  void servoWrite(uint8_t p, uint8_t d) override { servo_[p] = d; }
  void servoDetach(uint8_t p) override { servoOn_[p] = false; }
  void dsStart(uint8_t) override {}
  bool dsRead(uint8_t p, int16_t& c) override {
    c = temp_[p];
    return dsOk_[p];
  }
  bool stripBegin(uint8_t, uint8_t n) override { return n <= 100; }
  void stripEnd(uint8_t p) override { strip_[p][0] = strip_[p][1] = strip_[p][2] = 0; }
  void stripSet(uint8_t p, uint8_t i, uint8_t r, uint8_t g, uint8_t b) override {
    if (i == 0) {
      strip_[p][0] = r;
      strip_[p][1] = g;
      strip_[p][2] = b;
    }
  }
  void stripShow(uint8_t) override {}
};

struct SimPort : Port {
  Line& w;
  explicit SimPort(Line& w) : w(w) {}
  int read() override {
    if (w.toMain.empty()) return -1;
    uint8_t b = w.toMain.front();
    w.toMain.pop_front();
    return b;
  }
  void write(const uint8_t* d, uint8_t n) override {
    if (!w.cut) w.toBoard.insert(w.toBoard.end(), d, d + n);
  }
  uint32_t ms() override { return fakeNow; }
};

static void fresh() {
  fakeReset();
  fakeNow = 1000;
  sy::IoItem::first() = nullptr;
  sy::Expander::first() = nullptr;
  sy::ioStarted() = false;
  sy::ioNote() = fakeNote;
}

struct Rig {
  Line w;
  SimHal hal{w};
  SimPort port{w};
  const uint8_t fw[3] = {0, 22, 0};
  syext::Core board{hal, NANO, fw, ALL, 0x12345678u};
  bool boardOn = true;
  void run(uint32_t ms) {
    for (uint32_t i = 0; i < ms; i++) {
      fakeNow++;
      if (boardOn) {
        while (!w.toBoard.empty()) {
          board.rx(w.toBoard.front());
          w.toBoard.pop_front();
        }
        board.loop();
      } else {
        w.toBoard.clear();
      }
      sy::ioLoopAll();
    }
  }
};

static bool logHas(const char* s) { return strstr(fakeLog, s) != nullptr; }

static void testAll() {
  printf("Zeilen am Erweiterungsboard\n");
  fresh();
  Rig r;
  sy::ExtBoard ext{r.port, "ext1"};
  SyRelay relais{SyPin(&ext, 12)};                     // aktiv LOW, Start aus
  SyOutput led{SyPin(&ext, 13), true, SyStart::On};    // aktiv HIGH, Start an
  SyButton taster{SyPin(&ext, 2)};
  SyPwm luefter{SyPin(&ext, 5), true};
  SyAnalog poti{SyPin(&ext, 14), 0, 1023, 0, 100};
  SyServo klappe{SyPin(&ext, 9), 90};
  SyDs18 wasser{SyPin(&ext, 7), 2000};
  SyStepper achse{SyPin(&ext, 4), SyPin(&ext, 3), SyPin(&ext, 8)};
  SyStrip streifen{SyPin(&ext, 6), 10};
  r.hal.adc_[14] = 512;
  r.hal.dsOk_[7] = true;
  r.hal.temp_[7] = 2150;

  sy::ioBeginAll();
  CHECK(!ext.online());
  CHECK(ext.chRead(2));  // vor der ersten Meldung: offen
  // Handshake: kein falscher Tastendruck dabei
  for (int i = 0; i < 100; i++) {
    r.run(1);
    if (taster.pressed()) break;
  }
  CHECK(!taster.pressed());
  r.run(600);
  CHECK(ext.online());
  CHECK(!taster.pressed());
  CHECK(logHas("ext1: online (firmware 0.22.0, 22 pins)"));
  // Startpegel
  CHECK(r.hal.mode_[12] == M_OUT && r.hal.out_[12] == 1);  // Relais aus = HIGH
  CHECK(r.hal.mode_[13] == M_OUT && r.hal.out_[13] == 1);  // LED an
  CHECK(r.hal.mode_[2] == M_IN && r.hal.pull_[2]);
  CHECK(r.hal.servoOn_[9] && r.hal.servo_[9] == 90);

  // Ausgänge
  relais.on();
  led.off();
  luefter.set(50);
  klappe.write(30);
  r.run(50);
  CHECK(r.hal.out_[12] == 0);
  CHECK(r.hal.out_[13] == 0);
  CHECK(r.hal.pwm_[5] == 128);
  CHECK(r.hal.servo_[9] == 30);
  CHECK(klappe.value() == 30);

  // Eingang
  r.hal.in_[2] = 0;
  r.run(100);
  CHECK(taster.pressed());
  r.hal.in_[2] = 1;
  r.run(100);
  CHECK(!taster.pressed());

  // Analog + Temperatur
  r.run(6000);
  CHECK(poti.raw() == 512);
  CHECK(poti.value() > 50.0f && poti.value() < 50.1f);
  CHECK(wasser.ok());
  CHECK(wasser.temperature() > 21.49f && wasser.temperature() < 21.51f);

  // Stepper
  CHECK(achse.position() == 0 && !achse.busy());
  achse.moveTo(100);
  CHECK(achse.busy());
  r.run(3000);
  CHECK(!achse.busy());
  CHECK(achse.position() == 100);
  CHECK(r.hal.steps == 100);

  // Streifen
  streifen.fill(10, 20, 30);
  CHECK(streifen.isOn());
  r.run(50);
  CHECK(r.hal.strip_[6][0] == 10 && r.hal.strip_[6][1] == 20 && r.hal.strip_[6][2] == 30);

  // Verbindung weg: Board nach 2 s sicher, Main offline; set() offline läuft auf
  printf("Verbindungsverlust\n");
  r.w.cut = true;
  r.run(2500);
  CHECK(!ext.online());
  CHECK(r.hal.out_[12] == 1);   // Relais sicher = aus (HIGH, aktiv LOW)
  CHECK(r.hal.out_[13] == 0);   // LED sicher = aus (LOW)
  CHECK(r.hal.pwm_[5] == 0);
  CHECK(!r.hal.servoOn_[9]);
  CHECK(r.hal.strip_[6][0] == 0);
  CHECK(logHas("ext1: no answer"));
  relais.on();  // offline gesetzt
  luefter.set(100);
  klappe.write(45);
  CHECK(taster.pressed() == false);  // Eingang behält den letzten Stand
  r.w.cut = false;
  r.run(3000);
  CHECK(ext.online());
  CHECK(r.hal.out_[12] == 0);    // offline gesetztes „an“ gilt
  CHECK(r.hal.pwm_[5] == 255);
  CHECK(r.hal.servoOn_[9] && r.hal.servo_[9] == 45);  // aktueller Winkel nachgeschickt
  CHECK(r.hal.strip_[6][0] == 10 && r.hal.strip_[6][2] == 30);  // Farbe nachgeschickt
  CHECK(ext.link().sessions == 2);
  // zweiter Ausfall ohne Schreiben: Board startet mit dem Startwinkel 90 → aktueller Winkel muss nachkommen
  r.w.cut = true;
  r.run(2500);
  CHECK(!r.hal.servoOn_[9]);
  r.w.cut = false;
  r.run(3000);
  CHECK(ext.link().sessions == 3);
  CHECK(r.hal.servoOn_[9] && r.hal.servo_[9] == 45);
  CHECK(r.hal.out_[12] == 0 && r.hal.pwm_[5] == 255);

  // Board ganz weg: Temperatur wird nach den Fehlversuchen ungültig
  printf("Board weg\n");
  r.boardOn = false;
  r.run(20000);
  CHECK(!ext.online());
  CHECK(!wasser.ok());

  // idle (OTA/Safe-Mode): Ausgänge in den Ruhepegel, PWM 0 – wird mit dem nächsten Handshake gesendet
  r.boardOn = true;
  sy::ioIdleAll();
  r.run(3000);
  CHECK(ext.online());
  CHECK(r.hal.out_[12] == 1);
  CHECK(r.hal.pwm_[5] == 0);
}

static void testNoBoard() {
  printf("Ohne Board / Firmware ohne Funktion\n");
  fresh();
  {
    Rig r;
    r.boardOn = false;
    sy::ExtBoard ext{r.port, "ext2"};
    SyButton t{SyPin(&ext, 2)};
    sy::ioBeginAll();
    r.run(5000);
    CHECK(!ext.online());
    CHECK(!t.pressed());
    CHECK(logHas("ext2: no answer - wiring TX/RX/GND, baud, sy-ext firmware flashed?"));
    // nur einmal
    const char* a = strstr(fakeLog, "ext2: no answer");
    CHECK(a && !strstr(a + 1, "ext2: no answer"));
  }
  fresh();
  {
    Line w;
    SimHal hal{w};
    SimPort port{w};
    const uint8_t fw[3] = {0, 22, 0};
    syext::Core board{hal, NANO, fw, F_DIO | F_EVT, 1u};  // ohne Servo
    sy::ExtBoard ext{port, "ext3"};
    SyServo s{SyPin(&ext, 9)};
    sy::ioBeginAll();
    for (int i = 0; i < 3000; i++) {
      fakeNow++;
      while (!w.toBoard.empty()) {
        board.rx(w.toBoard.front());
        w.toBoard.pop_front();
      }
      board.loop();
      sy::ioLoopAll();
    }
    CHECK(!ext.online());
    CHECK(logHas("ext3: firmware lacks SERVO - no pins set"));
  }
  fresh();
  {
    Rig r;
    sy::ExtBoard ext{r.port, "ext4"};
    SyOutput o{SyPin(&ext, 30)};  // Nano hat 22 Pins → Pin nicht aktiv, aber kein Absturz
    SyRelay ok{SyPin(&ext, 12)};
    sy::ioBeginAll();
    r.run(1000);
    o.on();
    r.run(100);
    CHECK(ext.online());
  }
}

static void testPcfUnchanged() {
  printf("Basisklasse ohne Erweiterungsfunktionen\n");
  struct Dummy : sy::Expander {
    Dummy() : Expander(8) {}
    void start() override {}
    void poll(uint32_t) override {}
    bool writePort() override { return true; }
  };
  fresh();
  Dummy d;
  CHECK(!d.chMode(0, sy::Expander::EXT_PWM, 0, 0));
  CHECK(d.chValue(0) == 0);
  CHECK(d.asExt() == nullptr);
  d.chPut(0, 1);
}

int main() {
  testAll();
  testNoBoard();
  testPcfUnchanged();
  printf("%d Prüfungen, %d Fehler\n", checks, fails);
  return fails ? 1 : 0;
}
