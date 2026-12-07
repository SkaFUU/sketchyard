// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
// Host-Test Modul modbus_tcp (SyModbusTcp + sy::ModbusConn) gegen einen Fake-Slave im Prozess:
// alle Funktionen (FC1/2/3/4), Datentypen und Wortfolgen, Faktor, Ausnahme (Verbindung bleibt),
// Zeitüberschreitung, falsche Transaktions-Nr./Unit/Byte-Zahl, Trennung, Pause 1 s → 30 s,
// mehrere Zeilen an einem Gerät nacheinander, höchstens ein Aufbau je Zyklus, nie 0 statt „kein Wert“.
//   cd device-lib/modules/modbus_tcp/test
//   g++ -std=gnu++17 -Wall -Wextra -DSY_MODBUS_HOST_TEST -I../../../Sketchyard/test/fake -Ifake -I../../../Sketchyard/src -I../src modbus_test.cpp -o /tmp/modbus_test && /tmp/modbus_test
#include <Arduino.h>
#define SY_PLC_MILLIS() millis()
#include "ModbusFakeNet.h"
#include "SketchyardModbusTcp.h"
#include <vector>

static int fails = 0, checks = 0;
#define CHECK(c)                                                                      \
  do {                                                                                \
    checks++;                                                                         \
    if (!(c)) {                                                                       \
      fails++;                                                                        \
      printf("  FEHLER Zeile %d: %s (t=%lu)\n", __LINE__, #c, (unsigned long)fakeNow); \
    }                                                                                 \
  } while (0)
#define NEAR(a, b) CHECK(fabsf((a) - (b)) < 1e-3f * (1 + fabsf(b)))

// Zeilen dieses Tests (eigene Liste: die IoItem-Liste behält Zeilen früherer Fälle)
static std::vector<SyModbusTcp*> rows;
static void reset() {
  for (SyModbusTcp* r : rows) (void)r;  // bleiben angelegt (IoItem-Liste), werden nicht mehr bewegt
  rows.clear();
  sy::ModbusConn::resetAll();
  fakeSlaves().clear();
  fakeNow = 1000;
}
static SyModbusTcp& add(SyModbusTcp* r) {
  rows.push_back(r);
  return *r;
}
/** Ein IO-Zyklus: alle Zeilen mit demselben now (wie ioLoopAll) */
static void cycle() {
  for (SyModbusTcp* r : rows) r->update(fakeNow);
}
static void run(uint32_t ms, uint32_t step = 10) {
  for (uint32_t t = 0; t < ms; t += step) {
    fakeNow += step;
    cycle();
  }
}
static uint16_t f32hi(float f) {
  uint32_t u;
  memcpy(&u, &f, 4);
  return u >> 16;
}
static uint16_t f32lo(float f) {
  uint32_t u;
  memcpy(&u, &f, 4);
  return u & 0xFFFF;
}

static void testRegister() {
  printf("Register: Datentypen, Wortfolge, Faktor, Anfrage-Bytes\n");
  reset();
  FakeSlave& s = fakeSlaves()[502];
  s.holding[100] = 1234;
  s.holding[101] = 0xFF9C;  // -100
  s.holding[200] = 0x0001;
  s.holding[201] = 0x86A0;  // 100000
  s.holding[300] = 0xFFFF;
  s.holding[301] = 0xFFFE;  // -2
  s.holding[400] = f32hi(-12.5f);
  s.holding[401] = f32lo(-12.5f);
  s.holding[500] = f32lo(3.25f);  // CDAB
  s.holding[501] = f32hi(3.25f);
  s.holding[600] = 0x86A0;  // u32 CDAB = 100000
  s.holding[601] = 0x0001;
  s.input[7] = 2300;
  auto& u16 = add(new SyModbusTcp("192.168.1.50", 502, 1, SyModbusTable::Holding, 100, SyModbusType::U16, false, 1, 1000));
  auto& s16 = add(new SyModbusTcp("192.168.1.50", 502, 1, SyModbusTable::Holding, 101, SyModbusType::S16, false, 0.1f, 1000));
  auto& u32 = add(new SyModbusTcp("192.168.1.50", 502, 1, SyModbusTable::Holding, 200, SyModbusType::U32, false, 1, 1000));
  auto& s32 = add(new SyModbusTcp("192.168.1.50", 502, 1, SyModbusTable::Holding, 300, SyModbusType::S32, false, 1, 1000));
  auto& f32 = add(new SyModbusTcp("192.168.1.50", 502, 1, SyModbusTable::Holding, 400, SyModbusType::F32, false, 1, 1000));
  auto& f32s = add(new SyModbusTcp("192.168.1.50", 502, 1, SyModbusTable::Holding, 500, SyModbusType::F32, true, 2, 1000));
  auto& u32s = add(new SyModbusTcp("192.168.1.50", 502, 1, SyModbusTable::Holding, 600, SyModbusType::U32, true, 1, 1000));
  auto& in = add(new SyModbusTcp("192.168.1.50", 502, 1, SyModbusTable::Input, 7, SyModbusType::U16, false, 0.1f, 1000));
  CHECK(isnan(u16.value()) && !u16.ok());  // vor der ersten Antwort: kein Wert, nicht 0
  run(200);
  CHECK(u16.ok());
  NEAR(u16.value(), 1234);
  NEAR(s16.value(), -10);
  NEAR(u32.value(), 100000);
  NEAR(s32.value(), -2);
  NEAR(f32.value(), -12.5f);
  NEAR(f32s.value(), 6.5f);
  NEAR(u32s.value(), 100000);
  NEAR(in.value(), 230);
  CHECK(s.connects == 1);  // alle Zeilen teilen eine Verbindung
  CHECK(s.requests == 8);
  CHECK(s.overlap == 0);  // nie zwei offene Anfragen
  // letzte Anfrage (Input 7, eine Länge): MBAP + FC4
  const uint8_t want[] = {0, 0, 0, 0, 0, 6, 1, 4, 0, 7, 0, 1};
  CHECK(memcmp(s.last + 2, want + 2, 10) == 0);
  // Abstand: in 1 s fragt jede Zeile einmal
  int before = s.requests;
  run(1000);
  CHECK(s.requests - before == 8);
  // Wert ändert sich am Gerät → nach dem nächsten Abstand neu
  s.holding[100] = 4321;
  run(1000);
  NEAR(u16.value(), 4321);
}

static void testBits() {
  printf("Coil/Discrete: FC1/FC2, isOn\n");
  reset();
  FakeSlave& s = fakeSlaves()[502];
  s.coils[5] = true;
  s.discrete[9] = false;
  auto& c = add(new SyModbusTcp("10.0.0.2", 502, 3, SyModbusTable::Coil, 5, SyModbusType::U32, false, 1, 500));
  auto& d = add(new SyModbusTcp("10.0.0.2", 502, 3, SyModbusTable::Discrete, 9, SyModbusType::U16, false, 1, 500));
  run(100);
  CHECK(c.ok() && c.isOn() && c.value() == 1);
  CHECK(d.ok() && !d.isOn() && d.value() == 0);
  // Bit-Tabellen fragen genau 1 Bit (letzte Anfrage = Discrete, FC2); Coil mit Datentyp u32 lieferte trotzdem 1 Bit
  CHECK(s.last[7] == 2 && s.last[11] == 1);
  s.discrete[9] = true;
  run(600);
  CHECK(d.isOn());
}

static void testException() {
  printf("Ausnahme: Gerät antwortet, Verbindung bleibt, nach 3 Fehlern nicht verfügbar\n");
  reset();
  FakeSlave& s = fakeSlaves()[502];
  s.holding[1] = 77;
  auto& r = add(new SyModbusTcp("192.168.1.9", 502, 1, SyModbusTable::Holding, 1, SyModbusType::U16, false, 1, 1000));
  run(50);
  CHECK(r.ok() && r.value() == 77);
  s.mode = FakeSlave::Exception;
  s.excCode = 2;
  run(1000);
  CHECK(r.errors() == 1 && r.exception() == 2);
  CHECK(r.ok() && r.value() == 77);  // ein Fehler: letzter Wert bleibt
  run(2500 * 2);
  CHECK(r.errors() >= 3);
  CHECK(!r.ok() && isnan(r.value()));  // nie 0
  CHECK(s.connects == 1);              // Ausnahme trennt nicht
  s.mode = FakeSlave::Normal;
  run(2600);
  CHECK(r.ok() && r.value() == 77 && r.errors() == 0 && r.exception() == 0);
}

static void testTimeoutAndBackoff() {
  printf("Zeitüberschreitung 1 s, neu verbinden, Pause 1 s → 2 s → … → 30 s\n");
  reset();
  FakeSlave& s = fakeSlaves()[502];
  s.holding[0] = 5;
  auto& r = add(new SyModbusTcp("192.168.1.9", 502, 1, SyModbusTable::Holding, 0, SyModbusType::U16, false, 1, 1000));
  run(20);
  CHECK(r.ok());
  s.mode = FakeSlave::Silent;
  int req = s.requests;
  for (int k = 0; k < 5000 && s.requests == req; k++) run(1, 1);  // bis die nächste Anfrage rausgeht
  CHECK(s.requests == req + 1);
  int conn = s.connects;
  run(999, 1);
  CHECK(r.errors() == 0);  // vor 1 s kein Fehler
  run(1, 1);
  CHECK(r.errors() == 1);  // nach 1 s: Fehler, Verbindung zu
  // Pause 1 s: vorher kein neuer Aufbau
  s.mode = FakeSlave::Normal;
  s.accept = false;
  run(900, 10);
  CHECK(s.connects == conn);
  // jetzt scheitert jeder Aufbau: Abstände verdoppeln sich bis 30 s
  std::vector<uint32_t> at;
  int last = s.connects;
  uint32_t start = fakeNow;
  while (fakeNow - start < 200000) {
    run(10, 10);
    if (s.connects != last) {
      at.push_back(fakeNow);
      last = s.connects;
    }
  }
  CHECK(at.size() >= 7);
  if (at.size() >= 7) {
    // Abstand zwischen Versuchen: Pause (2, 4, 8, 16, 30, 30 s), höchstens + Wiederholabstand der Zeile (2,5 s)
    const uint32_t pause[] = {2000, 4000, 8000, 16000, 30000, 30000};
    for (int i = 0; i < 6; i++) {
      uint32_t d = at[i + 1] - at[i];
      CHECK(d >= pause[i] && d <= pause[i] + 2600);
      if (!(d >= pause[i] && d <= pause[i] + 2600)) printf("    Abstand %d: %u ms\n", i, (unsigned)d);
    }
  }
  CHECK(!r.ok() && isnan(r.value()));
  // Gerät wieder da → Wert kommt, Pause zurück auf 1 s
  s.accept = true;
  run(32000 + 2600, 10);
  CHECK(r.ok() && r.value() == 5);
}

static void testBrokenAnswers() {
  printf("Falsche Antworten: Transaktions-Nr., Unit, Byte-Zahl, Trennung → Fehler + neu verbinden\n");
  const FakeSlave::Mode modes[] = {FakeSlave::WrongTid, FakeSlave::WrongUnit, FakeSlave::WrongCount, FakeSlave::CloseOnRequest};
  for (FakeSlave::Mode m : modes) {
    reset();
    FakeSlave& s = fakeSlaves()[502];
    s.holding[3] = 9;
    auto& r = add(new SyModbusTcp("192.168.1.9", 502, 1, SyModbusTable::Holding, 3, SyModbusType::U16, false, 1, 1000));
    run(20);
    CHECK(r.ok() && r.value() == 9);
    s.mode = m;
    s.holding[3] = 0;  // eine falsche Antwort darf nie als 0 durchgehen
    run(1000 + 20, 5);
    CHECK(r.errors() == 1);
    CHECK(r.value() == 9);
    s.mode = FakeSlave::Normal;
    s.holding[3] = 11;
    run(2500 + 1100, 10);  // Wiederholung nach 2,5 s (Pause 1 s ist dann vorbei)
    CHECK(r.ok() && r.value() == 11);
    CHECK(s.connects == 2);
  }
}

static void testPartial() {
  printf("Antwort in Stücken: wartet ohne zu blockieren\n");
  reset();
  FakeSlave& s = fakeSlaves()[502];
  s.holding[0] = 0x0102;
  s.holding[1] = 0x0304;
  s.release = 0;
  auto& r = add(new SyModbusTcp("192.168.1.9", 502, 1, SyModbusTable::Holding, 0, SyModbusType::U32, false, 1, 1000));
  run(10);
  CHECK(s.requests == 1 && isnan(r.value()));
  for (int k = 0; k < 12; k++) {  // Antwort = 13 Bytes (MBAP 7, FC, Byte-Zahl, 4 Daten)
    s.release = 1;
    run(10);
    CHECK(isnan(r.value()));
  }
  s.release = 1;
  run(10);
  NEAR(r.value(), (float)0x01020304);
}

static void testTwoDevicesOneConnectPerCycle() {
  printf("Zwei Geräte: höchstens ein Verbindungsaufbau je Zyklus\n");
  reset();
  fakeSlaves()[502].holding[0] = 1;
  fakeSlaves()[503].holding[0] = 2;
  auto& a = add(new SyModbusTcp("192.168.1.10", 502, 1, SyModbusTable::Holding, 0, SyModbusType::U16, false, 1, 1000));
  auto& b = add(new SyModbusTcp("192.168.1.11", 503, 1, SyModbusTable::Holding, 0, SyModbusType::U16, false, 1, 1000));
  fakeNow += 10;
  cycle();
  CHECK(fakeSlaves()[502].connects + fakeSlaves()[503].connects == 1);
  run(30);
  CHECK(fakeSlaves()[502].connects == 1 && fakeSlaves()[503].connects == 1);
  CHECK(a.value() == 1 && b.value() == 2);
}

static void testHostAndInterval() {
  printf("Hostname ohne DNS im Test: Fehler statt Absturz; Abstand mind. 100 ms\n");
  reset();
  auto& r = add(new SyModbusTcp("zaehler.local", 502, 1, SyModbusTable::Holding, 0, SyModbusType::U16, false, 1, 10));
  run(20000);
  CHECK(!r.ok() && isnan(r.value()));
  CHECK(fakeSlaves()[502].connects == 0);
  reset();
  fakeSlaves()[502].holding[0] = 1;
  add(new SyModbusTcp("192.168.1.9", 502, 1, SyModbusTable::Holding, 0, SyModbusType::U16, false, 1, 10));
  run(1000, 1);
  CHECK(fakeSlaves()[502].requests <= 11);
}

int main() {
  testRegister();
  testBits();
  testException();
  testTimeoutAndBackoff();
  testBrokenAnswers();
  testPartial();
  testTwoDevicesOneConnectPerCycle();
  testHostAndInterval();
  printf("%d Prüfungen, %d Fehler\n", checks, fails);
  return fails ? 1 : 0;
}
