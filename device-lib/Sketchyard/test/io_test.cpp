// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
// Unit-Tests der Pin-Tabelle (SketchyardIO.h) auf dem PC – Fake-Arduino mit Pin-Protokoll.
//   g++ -std=gnu++17 -Wall -Wextra -Ifake -I../src io_test.cpp -o io_test && ./io_test
#include <Arduino.h>
#include <thread>
#define SY_PLC_MILLIS() millis()
#define SY_ADC_MV 1  // wie ESP32: Millivolt-Pfad mitübersetzen (ohne setMillivolts() muss alles wie vorher laufen)
#include "SketchyardIO.h"
#include "sy/sensor.h"
#include "sy/i2c.h"

static int fails = 0, checks = 0;
#define CHECK(cond)                                                                        \
  do {                                                                                     \
    ++checks;                                                                              \
    if (!(cond)) {                                                                         \
      ++fails;                                                                             \
      printf("  FEHLER Zeile %d: %s (t=%lu)\n", __LINE__, #cond, (unsigned long)fakeNow); \
    }                                                                                      \
  } while (0)

static void tick(uint32_t ms, uint32_t step = 1) {
  for (uint32_t t = 0; t < ms; t += step) {
    fakeNow += step;
    sy::ioLoopAll();
  }
}
// Pegel des Pins bei jedem Wechsel auf OUTPUT (aus dem Protokoll)
static int levelWhenOutput(uint8_t pin) {
  char key[12];
  snprintf(key, sizeof(key), "M%u=1@", pin);
  const char* p = strstr(fakeLog, key);
  return p ? p[strlen(key)] - '0' : -1;
}

// Jeder Test baut seine Objekte selbst; die Liste wird dafür geleert
static void fresh() {
  fakeReset();
  sy::IoItem::first() = nullptr;
  sy::ioStarted() = false;
}

static void testStartLevel() {
  fresh();
  SyRelay low(5);                               // aktiv LOW, Start aus → Ruhepegel HIGH
  SyOutput high(6, true);                       // aktiv HIGH, Start aus → LOW
  SyOutput startOn(7, true, SyStart::On);       // aktiv HIGH, Start an → HIGH
  SyOutput restore(8, false, SyStart::Restore); // Wiederherstellen startet AUS
  sy::ioBeginAll();
  CHECK(levelWhenOutput(5) == HIGH);
  CHECK(levelWhenOutput(6) == LOW);
  CHECK(levelWhenOutput(7) == HIGH);
  CHECK(levelWhenOutput(8) == HIGH);
  CHECK(!low.isOn() && !high.isOn() && startOn.isOn() && !restore.isOn());
  // zweimal begin() schadet nicht (node.begin + io.begin)
  size_t n = strlen(fakeLog);
  sy::ioBeginAll();
  CHECK(strlen(fakeLog) == n);
}

static void testOnOff() {
  fresh();
  SyRelay r(5);
  sy::ioBeginAll();
  r.on();
  CHECK(r.isOn() && fakePins[5].out == LOW);
  r.toggle();
  CHECK(!r.isOn() && fakePins[5].out == HIGH);
  r.set(true);
  CHECK(r && fakePins[5].out == LOW);
  sy::ioIdleAll();
  CHECK(!r.isOn() && fakePins[5].out == HIGH);
}

static void testInterlock() {
  fresh();
  SyRelay auf(10), ab(11);
  auf.interlock(ab, 500);
  sy::ioBeginAll();
  auf.on();
  CHECK(auf.isOn() && !ab.isOn());
  // Richtungswechsel: auf geht sofort aus, ab erst nach 500 ms
  ab.on();
  CHECK(!auf.isOn() && !ab.isOn() && ab.isPending());
  int both = 0;
  for (int i = 0; i < 499; i++) {
    tick(1);
    if (auf.isOn() && ab.isOn()) both++;
  }
  CHECK(!ab.isOn());
  tick(1);
  CHECK(ab.isOn() && !auf.isOn());
  // schnelle Befehlsfolge (wie aus HA): nie beide an
  for (int i = 0; i < 200; i++) {
    if (i % 3 == 0) auf.on();
    if (i % 5 == 0) ab.on();
    if (i % 7 == 0) auf.off();
    tick(37);
    if (fakePins[10].out == LOW && fakePins[11].out == LOW) both++;
    if (auf.isOn() && ab.isOn()) both++;
  }
  CHECK(both == 0);
  // aus während der Pause bricht den Wunsch ab
  auf.off();
  ab.off();
  tick(1000);
  auf.on();
  ab.on();
  ab.off();
  tick(1000);
  CHECK(!ab.isOn() && !auf.isOn());
}

// A32: verriegelter Ausgang aus loop1 – nur vormerken, node.loop() (ioLoopAll) schaltet; aus sofort
template <class F>
static void onLoop1(F f) {
  std::thread t([&] {
    sy::core1::hostInLoop1 = true;
    f();
  });
  t.join();
}
static void testInterlockLoop1() {
  fresh();
  SyRelay auf(10), ab(11), frei(12);
  auf.interlock(ab, 500);
  sy::ioBeginAll();
  // vor dem Ende von node.begin() / Safe-Mode: Wünsche aus loop1 verworfen
  onLoop1([&] {
    auf.on();
    frei.on();
  });
  tick(600);
  CHECK(!auf.isOn() && !frei.isOn() && fakePins[12].out == HIGH);
  sy::core1::store(sy::core1::runningRef(), 1);
  onLoop1([&] { auf.on(); });
  CHECK(!auf.isOn() && !auf.isPending());  // loop1 schaltet nicht selbst
  tick(1);
  CHECK(auf.isOn());
  onLoop1([&] { ab.on(); });
  CHECK(auf.isOn() && !ab.isOn());
  tick(1);
  CHECK(!auf.isOn() && ab.isPending());  // wie aus loop: Partner aus, Pause
  tick(500);
  CHECK(ab.isOn() && !auf.isOn());
  onLoop1([&] { ab.off(); });
  CHECK(!ab.isOn() && fakePins[11].out == HIGH);  // aus: sofort am Pin
  tick(1);
  CHECK(!ab.isOn() && !ab.isPending());
  // an, dann aus vor dem nächsten loop: der letzte Wunsch gilt
  onLoop1([&] {
    auf.on();
    auf.off();
  });
  tick(600);
  CHECK(!auf.isOn() && !ab.isOn());
  // ohne Verriegelung: direkt aus loop1
  onLoop1([&] { frei.on(); });
  CHECK(frei.isOn());
}

// Laufzeitgrenze: Einschalten aus loop1 läuft über loop (Einschaltzeit/Grenze nur dort)
static void testMaxOnLoop1() {
  fresh();
  SyOutput pumpe(12, true);
  pumpe.setMaxOn(2000);
  sy::ioBeginAll();
  sy::core1::store(sy::core1::runningRef(), 1);
  onLoop1([&] { pumpe.on(); });
  CHECK(!pumpe.isOn());  // vorgemerkt
  tick(1);
  CHECK(pumpe.isOn() && fakePins[12].out == HIGH);
  tick(1999);
  CHECK(pumpe.isOn() && !pumpe.timedOut());
  tick(1);
  CHECK(!pumpe.isOn() && pumpe.timedOut());  // Grenze ab dem Einschalten in loop
  onLoop1([&] { pumpe.on(); });
  tick(1);
  CHECK(pumpe.isOn() && !pumpe.timedOut());
  onLoop1([&] { pumpe.off(); });
  CHECK(!pumpe.isOn() && fakePins[12].out == LOW);  // aus: sofort am Pin
  tick(1);
  CHECK(!pumpe.isOn());
}

static void testMaxOn() {
  fresh();
  SyOutput pumpe(12, true);
  pumpe.setMaxOn(2000);
  sy::ioBeginAll();
  pumpe.on();
  tick(1999);
  CHECK(pumpe.isOn() && !pumpe.timedOut());
  tick(1);
  CHECK(!pumpe.isOn() && pumpe.timedOut() && fakePins[12].out == LOW);
  pumpe.on();
  CHECK(pumpe.isOn() && !pumpe.timedOut());
}

static void testInput() {
  fresh();
  SyInput tuer(14);  // Pull-up, ein = LOW, 30 ms
  sy::ioBeginAll();
  CHECK(fakePins[14].mode == INPUT_PULLUP);
  CHECK(!tuer.isOn());
  fakePins[14].in = LOW;
  tick(30);  // erst gesehen im Zyklus bei 1 ms, 30 ms ab dort
  CHECK(!tuer.isOn());
  tick(1);
  CHECK(tuer.isOn() && tuer.rose());
  tick(1);
  CHECK(tuer.isOn() && !tuer.rose());  // Flanke nur einen Zyklus
  // Prellen (kürzer als 30 ms) wird ignoriert
  fakePins[14].in = HIGH;
  tick(10);
  fakePins[14].in = LOW;
  tick(50);
  CHECK(tuer.isOn());
  fakePins[14].in = HIGH;
  int fell = 0;
  for (int i = 0; i < 40; i++) {
    tick(1);
    if (tuer.fell()) fell++;
  }
  CHECK(!tuer.isOn() && fell == 1);
  // nicht invertiert, Pull-down
  fresh();
  SyInput sens(15, SyPull::Down, false, 0);
  sy::ioBeginAll();
  CHECK(fakePins[15].mode == INPUT_PULLDOWN);
  fakePins[15].in = HIGH;
  tick(1);
  CHECK(sens.isOn());
}

static void testButton() {
  fresh();
  SyButton t(16);  // 30 ms, lang 500, Mehrfach 400
  sy::ioBeginAll();
  int clicks = 0, dbl = 0, lng = 0;
  auto run = [&](uint32_t ms) {
    for (uint32_t i = 0; i < ms; i++) {
      tick(1);
      clicks += t.clicked();
      dbl += t.doubleClicked();
      lng += t.longPressed();
    }
  };
  // Einfachklick: nach Loslassen + 400 ms
  fakePins[16].in = LOW;
  run(100);
  fakePins[16].in = HIGH;
  run(100);
  CHECK(clicks == 0);
  run(400);
  CHECK(clicks == 1 && dbl == 0 && lng == 0);
  // Doppelklick
  clicks = 0;
  fakePins[16].in = LOW;
  run(80);
  fakePins[16].in = HIGH;
  run(150);
  fakePins[16].in = LOW;
  run(80);
  fakePins[16].in = HIGH;
  run(600);
  CHECK(clicks == 0 && dbl == 1 && t.presses() == 2);
  // Lang: einmal Ereignis, kein Klick danach
  dbl = 0;
  fakePins[16].in = LOW;
  run(1500);
  CHECK(lng == 1 && t.isLong());
  fakePins[16].in = HIGH;
  run(600);
  CHECK(clicks == 0 && dbl == 0 && lng == 1 && !t.isLong());
}

static void testPwm() {
  fresh();
  SyPwm hi(18, true, 1000);  // aktiv HIGH
  SyPwm lo(19, false, 1000); // aktiv LOW
  sy::ioBeginAll();
  CHECK(levelWhenOutput(18) == LOW && levelWhenOutput(19) == HIGH);
  hi.set(25);
  lo.set(25);
  CHECK(fakePins[18].pwm == 250 && fakePins[19].pwm == 750);
  hi.off();
  CHECK(fakePins[18].pwm == 0 && !hi.isOn());
  hi.on();  // letzter Wert
  CHECK(fakePins[18].pwm == 250 && hi.value() == 25);
  hi.set(150);
  CHECK(hi.value() == 100 && fakePins[18].pwm == 1000);
  sy::ioIdleAll();
  CHECK(fakePins[18].pwm == 0 && fakePins[19].pwm == 1000);
}

static void testAnalog() {
  fresh();
  SyAnalog druck(26, 0, 4095, 0, 10, 0, 100);  // 0–4095 → 0–10 bar
  fakePins[26].adc = 2048;
  sy::ioBeginAll();
  CHECK(druck.value() > 5.0f && druck.value() < 5.01f);
  fakePins[26].adc = 4095;
  tick(100);
  CHECK(druck.value() == 10.0f && druck.raw() == 4095);
  // Filter: nähert sich an
  fresh();
  SyAnalog f(27, 0, 100, 0, 100, 0.5f, 10);
  fakePins[27].adc = 0;
  sy::ioBeginAll();
  fakePins[27].adc = 100;
  tick(10);
  CHECK(f.value() == 50.0f);
  tick(10);
  CHECK(f.value() == 75.0f);
  // Kalibrierung zur Laufzeit: leer = 1000, voll = 3000 → 0–100 %
  fresh();
  SyAnalog k(28, 0, 4095, 0, 4095, 0, 10);
  fakePins[28].adc = 2000;
  sy::ioBeginAll();
  k.setScale(1000, 3000, 0, 100);
  CHECK(k.value() == 50.0f);  // sofort umgerechnet, nicht erst nach dem nächsten Messen
  fakePins[28].adc = 3000;
  tick(10);
  CHECK(k.value() == 100.0f);
  // ohne setMillivolts(): Rohwert, auch wenn mV anliegen (Verhalten wie vor 0.16.0)
  fresh();
  SyAnalog r(29, 0, 4095, 0, 4095, 0, 10);
  fakePins[29].adc = 1234;
  fakePins[29].mv = 999;
  sy::ioBeginAll();
  CHECK(r.raw() == 1234 && r.value() == 1234.0f);
  // mit setMillivolts(): Skalierung ab mV – ACS712 5 A hinter 10k/20k: 0…3300 mV → −13,51…+13,24 A
  fresh();
  SyAnalog a(30, 0, 3300, -13.5135f, 13.2432f, 0, 10);
  a.setMillivolts();
  fakePins[30].adc = 4095;
  fakePins[30].mv = 1667;  // 2,5 V am ACS712 × 2/3 = 0 A
  sy::ioBeginAll();
  CHECK(a.raw() == 1667);
  CHECK(a.value() > -0.01f && a.value() < 0.01f);
  fakePins[30].mv = 3300;
  tick(10);
  CHECK(a.value() > 13.24f && a.value() < 13.25f);
}

// BME280-Zeile, am Bus sitzt aber ein BMP280 (Chip-ID 0x58): einmal eine Meldung, sonst nichts
static char noted[200];
static int notes = 0;
static void testBoschNote() {
  sy::ioNote() = [](const char* m) {
    snprintf(noted, sizeof(noted), "%s", m);
    notes++;
  };
  FakeI2cDev chip;
  chip.reg[0xD0] = 0x58;
  fakeI2c()[0x76] = &chip;
  bool said = false;
  sy::boschChipNote(Wire, 0x76, 0x60, said);
  CHECK(notes == 1 && said);
  CHECK(strstr(noted, "BMP280") && strstr(noted, "expects a BME280") && strstr(noted, "0x76"));
  sy::boschChipNote(Wire, 0x76, 0x60, said);  // nur einmal
  CHECK(notes == 1);
  // richtiger Chip → keine Meldung
  bool s2 = false;
  chip.reg[0xD0] = 0x60;
  sy::boschChipNote(Wire, 0x76, 0x60, s2);
  CHECK(notes == 1 && !s2);
  // BMP280-Vorserie 0x56 an einer bmp280-Zeile (erwartet 0x58): dieselbe Art, keine Meldung
  chip.reg[0xD0] = 0x56;
  sy::boschChipNote(Wire, 0x76, 0x58, s2);
  CHECK(notes == 1);
  // BMP180 (0x55) an 0x77 statt BME280
  fakeI2c()[0x77] = &chip;
  chip.reg[0xD0] = 0x55;
  sy::boschChipNote(Wire, 0x77, 0x60, s2);
  CHECK(notes == 2 && strstr(noted, "BMP180"));
  // Gerät fehlt → nichts (das meldet schon „nicht verfügbar“)
  bool s3 = false;
  sy::boschChipNote(Wire, 0x40, 0x60, s3);
  CHECK(notes == 2 && !s3);
  fakeI2c().clear();
  sy::ioNote() = nullptr;
}

static void testPulse() {
  fresh();
  SyPulse s0(20, SyPull::Up, true, 30, 1000);  // 1000 imp/kWh
  sy::ioBeginAll();
  s0.pulse();
  fakeNow += 10;
  s0.pulse();  // innerhalb der Sperrzeit → nicht gezählt
  CHECK(s0.count() == 1);
  fakeNow += 3600;  // 1 Impuls pro 3,6 s = 1 kW
  s0.pulse();
  CHECK(s0.count() == 2);
  float kw = s0.perHour();
  CHECK(kw > 0.99f && kw < 1.01f);
  s0.setTotal(12345.678f);
  CHECK(s0.count() == 12345678u);
  s0.pulse();
  CHECK(s0.count() == 12345678u);  // Sperrzeit seit dem letzten Impuls (0 ms) → nicht gezählt
  fakeNow += 100;
  s0.pulse();
  CHECK(s0.count() == 12345679u);
}

// SyKeep ohne Reset-festen Speicher (Fake = kein ESP/RP2040): ohne Wirkung, Wert bleibt, Zähler läuft
static void testKeepCounter() {
  fresh();
  plc::CTU c;
  c.CV = 7;
  SyKeep k(c.CV, "stueck", 1);
  sy::ioBeginAll();
  CHECK(k.restoredFrom() == 0 && c.CV == 7);
  c(true, false, 10);
  tick(70000, 1000);
  sy::ioSaveAll();
  CHECK(c.CV == 8);
}

// Sensor-Basis: Ablauf (Start → läuft → Werte), Fehlergrenze, schnellere Wiederholung, Korrektur
class FakeSensor : public SySensor {
public:
  explicit FakeSensor(uint32_t every) : SySensor(20, every) {}
  int script = 1;  // 1 = Wert, -1 = Fehler
  float temp = 21.5f;
  int starts = 0;
  uint32_t busyMs = 0;
  void begin() override {}

protected:
  uint32_t t0 = 0;
  int8_t measure(uint32_t now, bool first) override {
    if (first) {
      starts++;
      t0 = now;
    }
    if (now - t0 < busyMs) return 0;
    if (script < 0) return -1;
    return got(temp, 55.0f);
  }
};

static void testSensor() {
  fresh();
  FakeSensor s(10000);
  s.busyMs = 750;
  sy::ioBeginAll();
  CHECK(isnan(s.temperature()) && !s.ok());
  tick(1);
  CHECK(s.starts == 1 && !s.ok());  // läuft noch
  tick(800);
  CHECK(s.ok() && s.temperature() == 21.5f && s.humidity() == 55.0f && isnan(s.pressure()));
  CHECK(s.t() == 21.5f && s.h() == 55.0f && isnan(s.p()));  // 0.23: kurze Namen wie die Sensor-Module
  tick(5000);
  CHECK(s.starts == 1);  // Intervall 10 s
  tick(5000);
  CHECK(s.starts == 2);
  // Fehler: Werte bleiben bis zur 3. Fehlmessung, Wiederholung nach 2,5 s statt 10 s
  s.script = -1;
  tick(10000);
  CHECK(s.errors() == 1 && s.ok() && s.temperature() == 21.5f);
  int st = s.starts;
  tick(3300);
  CHECK(s.starts == st + 1 && s.errors() == 2);
  tick(3300);
  CHECK(s.errors() == 3 && !s.ok() && isnan(s.temperature()));
  s.script = 1;
  s.setOffset(-0.5f);
  tick(3300);
  CHECK(s.ok() && s.temperature() == 21.0f && s.errors() == 0);
  // unplausibel (DS18B20 -127 = getrennt) zählt als Fehler
  s.temp = -127;
  tick(10000);
  CHECK(s.errors() == 1);
}

int main() {
  testStartLevel();
  testOnOff();
  testInterlock();
  testInterlockLoop1();
  testMaxOnLoop1();
  testMaxOn();
  testInput();
  testButton();
  testPwm();
  testAnalog();
  testBoschNote();
  testPulse();
  testKeepCounter();
  testSensor();
  printf("%d Prüfungen, %d Fehler\n", checks, fails);
  return fails ? 1 : 0;
}
