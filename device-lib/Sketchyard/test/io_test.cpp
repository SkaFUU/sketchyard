// Unit-Tests der Pin-Tabelle (SketchyardIO.h) auf dem PC – Fake-Arduino mit Pin-Protokoll.
//   g++ -std=gnu++17 -Wall -Wextra -Ifake -I../src io_test.cpp -o io_test && ./io_test
#include <Arduino.h>
#define SY_PLC_MILLIS() millis()
#include "SketchyardIO.h"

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

int main() {
  testStartLevel();
  testOnOff();
  testInterlock();
  testMaxOn();
  testInput();
  testButton();
  testPwm();
  testAnalog();
  testPulse();
  printf("%d Prüfungen, %d Fehler\n", checks, fails);
  return fails ? 1 : 0;
}
