// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
// Host-Test Modbus RTU Master (sy/modbus_rtu.h, sy/modbus_pdu.h) mit Fake-Port und Fake-Zeit:
// CRC, Anfrage-Bytes, Antwort in Stücken, Ausnahme, CRC falsch (verwerfen bis Ruhe), Zeitgrenze,
// Müll vor der Antwort, fremde Unit, zwei Zeilen reihum, Abstand t3,5/5 ms, Werte (PDU) und 3-Fehler-Regel.
//   g++ -std=gnu++17 -Wall -Wextra -I../src modbus_rtu_test.cpp -o modbus_rtu_test && ./modbus_rtu_test
#include <math.h>
#include <stdio.h>
#include <string.h>
#include <deque>
#include <vector>
#include "sy/modbus_rtu.h"

static int fails = 0, checks = 0;
#define CHECK(cond)                                       \
  do {                                                    \
    ++checks;                                             \
    if (!(cond)) {                                        \
      ++fails;                                            \
      printf("  FEHLER Zeile %d: %s\n", __LINE__, #cond); \
    }                                                     \
  } while (0)
#define NEAR(a, b) CHECK(fabsf((a) - (b)) < 1e-3f * (1 + fabsf(b)))

using namespace sy;

struct FakePort {
  std::deque<uint8_t> rx;
  std::vector<std::vector<uint8_t>> sent;
  int available() { return (int)rx.size(); }
  int read() {
    if (rx.empty()) return -1;
    uint8_t b = rx.front();
    rx.pop_front();
    return b;
  }
  void send(const uint8_t* d, size_t n) { sent.emplace_back(d, d + n); }
  /** Antwort mit CRC (oder kaputter CRC) in den Empfang legen – nur bis count Bytes, Rest später */
  static std::vector<uint8_t> frame(std::vector<uint8_t> f, bool badCrc = false) {
    uint16_t c = mbCrc(f.data(), f.size());
    if (badCrc) c ^= 0x0101;
    f.push_back(c & 0xFF);
    f.push_back(c >> 8);
    return f;
  }
  void push(const std::vector<uint8_t>& f) {
    for (uint8_t b : f) rx.push_back(b);
  }
};

struct Row : RtuNode {
  int done = 0, failed = 0;
  RtuErr lastErr = RTU_OK;
  uint8_t lastExc = 0;
  std::vector<uint8_t> data;
  Row(uint8_t u, uint8_t f, uint16_t a, uint16_t q, uint32_t every, uint32_t to = 200) {
    unit = u;
    fc = f;
    addr = a;
    qty = q;
    everyMs = every;
    timeoutMs = to;
  }
  void rtuDone(const uint8_t* d) override {
    done++;
    data.assign(d, d + mb::dataBytes(fc, qty));
  }
  void rtuFail(RtuErr why, uint8_t exc) override {
    failed++;
    lastErr = why;
    lastExc = exc;
  }
};

static uint32_t nowMs = 1000;
static uint32_t nowUs() { return nowMs * 1000u; }
template <class B>
static void step(B& bus, uint32_t ms = 1) {
  nowMs += ms;
  bus.poll(nowMs, nowUs());
}

static void testCrcAndFrame() {
  printf("CRC und Anfrage-Rahmen\n");
  uint8_t f[8];
  rtuReadFrame(f, 1, 3, 0, 1);
  const uint8_t want[8] = {0x01, 0x03, 0x00, 0x00, 0x00, 0x01, 0x84, 0x0A};  // bekanntes Beispiel
  CHECK(!memcmp(f, want, 8));
  rtuReadFrame(f, 0x11, 4, 0x0008, 1);
  const uint8_t want2[8] = {0x11, 0x04, 0x00, 0x08, 0x00, 0x01, 0xB2, 0x98};
  CHECK(!memcmp(f, want2, 8));
  CHECK(mbCrc(f, 8) == 0);  // Rahmen mit CRC ergibt 0
}

static void testPieces() {
  printf("Antwort stückweise über mehrere poll()\n");
  FakePort p;
  RtuBusCore<FakePort> bus(p);
  Row r(1, 3, 100, 2, 1000);
  bus.add(&r);
  bus.add(&r);  // doppelt anmelden schadet nicht
  step(bus);
  CHECK(p.sent.size() == 1 && bus.busy());
  CHECK(p.sent[0][1] == 3 && p.sent[0][2] == 0 && p.sent[0][3] == 100 && p.sent[0][5] == 2);
  auto f = FakePort::frame({1, 3, 4, 0x01, 0x02, 0x03, 0x04});
  for (size_t i = 0; i < f.size(); i++) {
    CHECK(r.done == 0);
    p.rx.push_back(f[i]);
    step(bus);
  }
  CHECK(r.done == 1 && r.failed == 0 && !bus.busy());
  CHECK(r.data.size() == 4 && r.data[0] == 1 && r.data[3] == 4);
  NEAR(mb::decode(r.data.data(), SyModbusTable::Holding, SyModbusType::U32, false, 1), (float)0x01020304);
  CHECK(bus.junk() == 0);
}

static void testException() {
  printf("Ausnahme (Funktion | 0x80): Fehler mit Code, Bus frei\n");
  FakePort p;
  RtuBusCore<FakePort> bus(p);
  Row r(7, 4, 5, 1, 1000);
  bus.add(&r);
  step(bus);
  p.push(FakePort::frame({7, 0x84, 2}));
  step(bus);
  CHECK(r.failed == 1 && r.lastErr == RTU_EXCEPTION && r.lastExc == 2 && !bus.busy());
}

static void testBadCrc() {
  printf("CRC falsch: weiter suchen bis zur Zeitgrenze, dann RTU_CRC, Rest bis t3,5 Ruhe weg, dann nächste Anfrage\n");
  FakePort p;
  RtuBusCore<FakePort> bus(p);
  Row r(1, 3, 0, 1, 10);
  bus.add(&r);
  step(bus);
  p.push(FakePort::frame({1, 3, 2, 0, 42}, true));
  step(bus);
  CHECK(r.failed == 0 && bus.busy());  // Resync: wartet noch auf eine gültige Antwort
  // weiterer Müll bis über die Zeitgrenze: dann CRC-Fehler, solange keine Ruhe keine neue Anfrage
  for (int i = 0; i < 199; i++) {
    p.rx.push_back(0x55);
    step(bus);
  }
  CHECK(r.failed == 1 && r.lastErr == RTU_CRC && r.done == 0);
  CHECK(bus.busy());  // verwirft noch
  for (int i = 0; i < 10; i++) {
    p.rx.push_back(0x55);
    step(bus);
  }
  CHECK(p.sent.size() == 1);
  // Ruhe: nach t3,5 (9600: 4010 µs) frei, nach 5 ms Abstand die nächste Anfrage
  step(bus, 4);
  CHECK(p.sent.size() == 1);
  step(bus, 1);
  CHECK(p.sent.size() == 2);
  p.push(FakePort::frame({1, 3, 2, 0, 42}));
  step(bus);
  CHECK(r.done == 1 && r.data[1] == 42);
}

static void testResync() {
  printf("Resync nach CRC-Fehler: Müll-Byte == Unit, Echo der eigenen Anfrage (RE an GND)\n");
  {
    // FC1, 1 Coil: Antwort 01 01 01 xx – ein Müll-Byte 0x01 davor ergibt einen passenden Anfang 01 01 01
    FakePort p;
    RtuBusCore<FakePort> bus(p);
    Row r(1, 1, 0, 1, 1000);
    bus.add(&r);
    step(bus);
    p.rx.push_back(0x01);
    p.push(FakePort::frame({1, 1, 1, 0x01}));
    step(bus);
    CHECK(r.done == 1 && r.failed == 0 && r.data[0] == 1);
    CHECK(bus.junk() == 1 && !bus.busy());
  }
  {
    // Register 0x0200: das Echo 01 03 02 00 00 01 … sieht aus wie eine Antwort mit Byte-Zahl 2
    FakePort p;
    RtuBusCore<FakePort> bus(p);
    Row r(1, 3, 0x0200, 1, 1000);
    bus.add(&r);
    step(bus);
    CHECK(p.sent.size() == 1);
    p.push(p.sent[0]);  // Echo
    p.push(FakePort::frame({1, 3, 2, 0, 42}));
    step(bus);
    CHECK(r.done == 1 && r.failed == 0 && r.data[1] == 42);
    CHECK(bus.junk() == 8 && !bus.busy());
  }
}
static void testTimeout() {
  printf("Zeitgrenze: 200 ms ohne vollständige Antwort → Fehler, nicht früher\n");
  FakePort p;
  RtuBusCore<FakePort> bus(p);
  Row r(1, 3, 0, 1, 1000);
  bus.add(&r);
  step(bus);
  p.push({1, 3, 2});  // angefangen, nie fertig
  step(bus, 199);
  CHECK(r.failed == 0 && bus.busy());
  step(bus, 1);
  CHECK(r.failed == 1 && r.lastErr == RTU_TIMEOUT && !bus.busy());
  // eigene Zeitgrenze je Zeile
  Row q(2, 3, 0, 1, 1000, 50);
  FakePort p2;
  RtuBusCore<FakePort> b2(p2);
  b2.add(&q);
  step(b2);
  step(b2, 49);
  CHECK(q.failed == 0);
  step(b2, 1);
  CHECK(q.failed == 1 && q.lastErr == RTU_TIMEOUT);
}

static void testGarbageBefore() {
  printf("Müll vor der Antwort (0x00 beim Umschalten, Echo-Reste): einzeln verworfen, Antwort gilt\n");
  FakePort p;
  RtuBusCore<FakePort> bus(p);
  Row r(1, 3, 0, 1, 1000);
  bus.add(&r);
  step(bus);
  p.push({0x00, 0xFF, 0x01, 0x10});  // 0x01 passt als Unit, 0x10 nicht als Funktion
  p.push(FakePort::frame({1, 3, 2, 0x12, 0x34}));
  step(bus);
  CHECK(r.done == 1 && r.failed == 0);
  CHECK(r.data[0] == 0x12 && r.data[1] == 0x34);
  CHECK(bus.junk() == 4);
  // falsche Byte-Zahl am Anfang wird ebenso übersprungen
  step(bus, 1000);
  CHECK(p.sent.size() == 2);
  p.push({1, 3, 9});
  p.push(FakePort::frame({1, 3, 2, 0, 7}));
  step(bus);
  CHECK(r.done == 2 && r.data[1] == 7);
}

static void testForeignUnit() {
  printf("Antwort einer fremden Unit: verworfen, Zeitgrenze\n");
  FakePort p;
  RtuBusCore<FakePort> bus(p);
  Row r(1, 3, 0, 1, 1000);
  bus.add(&r);
  step(bus);
  p.push(FakePort::frame({2, 3, 2, 0, 1}));
  step(bus);
  CHECK(r.done == 0 && bus.busy());
  step(bus, 200);
  CHECK(r.failed == 1 && r.lastErr == RTU_TIMEOUT);
}

static void testRoundRobin() {
  printf("Zwei Zeilen auf einem Bus: reihum, nie zwei offene Anfragen, keine verhungert\n");
  FakePort p;
  RtuBusCore<FakePort> bus(p);
  Row a(1, 3, 10, 1, 10);   // will dauernd
  Row b(2, 4, 20, 1, 10);   // ebenso
  Row c(3, 3, 30, 1, 5000); // selten
  bus.add(&a);
  bus.add(&b);
  bus.add(&c);
  std::vector<uint8_t> order;
  for (int k = 0; k < 600; k++) {
    size_t before = p.sent.size();
    step(bus);
    if (p.sent.size() != before) {
      const auto& q = p.sent.back();
      order.push_back(q[0]);
      CHECK(bus.busy());
      // Slave antwortet sofort
      p.push(FakePort::frame({q[0], q[1], 2, 0, q[0]}));
    }
  }
  CHECK(order.size() >= 30);
  CHECK(order.size() >= 3 && order[0] == 1 && order[1] == 2 && order[2] == 3);
  int na = 0, nb = 0, nc = 0;
  for (uint8_t u : order) (u == 1 ? na : u == 2 ? nb : nc)++;
  CHECK(nc == 1);  // 5 s noch nicht um
  CHECK(na - nb <= 1 && nb - na <= 1);
  for (size_t i = 3; i < order.size(); i++) CHECK(order[i] != order[i - 1]);
  CHECK(a.done == na && b.done == nb && a.failed == 0 && b.failed == 0);
}

static void testGap() {
  printf("Abstand vor der nächsten Anfrage: ≥ t3,5, mindestens 5 ms\n");
  FakePort p;
  RtuBusCore<FakePort> bus(p);
  bus.setBaud(4800);
  CHECK(bus.t35Us() == 8020 && bus.gapUs() == 8020);
  bus.setBaud(9600);
  CHECK(bus.t35Us() == 4010 && bus.gapUs() == 5000);
  bus.setBaud(115200);
  CHECK(bus.t35Us() == 1750 && bus.gapUs() == 5000);
  Row r(1, 3, 0, 1, 1);
  bus.add(&r);
  step(bus);
  p.push(FakePort::frame({1, 3, 2, 0, 1}));
  step(bus);
  CHECK(r.done == 1 && p.sent.size() == 1);
  step(bus, 4);
  CHECK(p.sent.size() == 1);
  step(bus, 1);
  CHECK(p.sent.size() == 2);
}

static void testBitsAndValues() {
  printf("FC1/FC2 (1 Bit), Datentypen, 3-Fehler-Regel\n");
  FakePort p;
  RtuBusCore<FakePort> bus(p);
  Row r(5, mb::fcOf(SyModbusTable::Coil), 9, mb::qtyOf(SyModbusTable::Coil, SyModbusType::F32), 1000);
  CHECK(r.fc == 1 && r.qty == 1);
  bus.add(&r);
  step(bus);
  p.push(FakePort::frame({5, 1, 1, 0x01}));
  step(bus);
  CHECK(r.done == 1);
  CHECK(mb::decode(r.data.data(), SyModbusTable::Coil, SyModbusType::U16, false, 1) == 1.0f);
  CHECK(mb::fcOf(SyModbusTable::Discrete) == 2 && mb::fcOf(SyModbusTable::Input) == 4 && mb::fcOf(SyModbusTable::Holding) == 3);
  CHECK(mb::qtyOf(SyModbusTable::Holding, SyModbusType::S32) == 2 && mb::qtyOf(SyModbusTable::Input, SyModbusType::S16) == 1);
  const uint8_t s16[2] = {0xFF, 0x9C};
  NEAR(mb::decode(s16, SyModbusTable::Holding, SyModbusType::S16, false, 0.1f), -10);
  const uint8_t cdab[4] = {0x86, 0xA0, 0x00, 0x01};
  NEAR(mb::decode(cdab, SyModbusTable::Holding, SyModbusType::U32, true, 1), 100000);
  float x = -12.5f;
  uint32_t u;
  memcpy(&u, &x, 4);
  const uint8_t f32[4] = {(uint8_t)(u >> 24), (uint8_t)(u >> 16), (uint8_t)(u >> 8), (uint8_t)u};
  NEAR(mb::decode(f32, SyModbusTable::Holding, SyModbusType::F32, false, 1), -12.5f);
  mb::Reading rd;
  CHECK(isnan(rd.v) && !rd.ok);
  rd.good(5);
  CHECK(!rd.bad() && rd.ok && rd.v == 5);   // 1. Fehler: Wert bleibt
  CHECK(!rd.bad() && rd.ok);                // 2.
  CHECK(rd.bad() && !rd.ok && isnan(rd.v)); // 3.: ungültig, nie 0
  CHECK(!rd.bad() && rd.fails == 4);        // Wechsel nur einmal gemeldet
  rd.good(6);
  CHECK(rd.ok && rd.fails == 0);
}

static void testReset() {
  printf("reset() nach UART-Neustart: offene Anfrage vergessen, ohne Rückruf\n");
  FakePort p;
  RtuBusCore<FakePort> bus(p);
  Row r(1, 3, 0, 1, 1000);
  bus.add(&r);
  step(bus);
  CHECK(bus.busy());
  bus.reset();
  CHECK(!bus.busy() && r.failed == 0 && r.done == 0);
  p.push(FakePort::frame({1, 3, 2, 0, 1}));
  step(bus);
  CHECK(r.done == 0 && bus.junk() == 7);
}

static void testBusyNoise() {
  printf("Bus belegt/Störung: 10 s lang 1 Byte/ms → keine Anfrage, aber Fehler RTU_BUSY (3-Fehler-Regel)\n");
  FakePort p;
  RtuBusCore<FakePort> bus(p);
  Row a(1, 3, 0, 1, 1000);
  Row b(2, 3, 0, 1, 5000, 100);
  bus.add(&a);
  bus.add(&b);
  mb::Reading rd;
  rd.good(1);
  int seen = 0;
  for (int i = 0; i < 10000; i++) {
    p.rx.push_back(0x55);
    step(bus);
    if (i == 1100) CHECK(a.failed == 0);  // vor everyMs + timeoutMs kein Fehler
    while (seen < a.failed) {
      seen++;
      rd.bad();
    }
  }
  CHECK(p.sent.empty() && bus.requests() == 0);
  CHECK(a.failed == 8 && a.lastErr == RTU_BUSY);  // alle 1,2 s
  CHECK(b.failed == 1 && b.lastErr == RTU_BUSY);  // alle 5,1 s
  CHECK(bus.busyFails() == 9);
  CHECK(!rd.ok && isnan(rd.v));
  // Ruhe: nach Abstand + everyMs wieder gefragt, Antwort gilt
  step(bus, 1000);
  CHECK(p.sent.size() == 1 && p.sent[0][0] == 1);
  p.push(FakePort::frame({1, 3, 2, 0, 9}));
  step(bus);
  CHECK(a.done == 1 && a.data[1] == 9);
  // kurze Störung (< timeoutMs) zählt nicht
  FakePort p2;
  RtuBusCore<FakePort> b2(p2);
  Row c(1, 3, 0, 1, 10);
  b2.add(&c);
  for (int i = 0; i < 150; i++) {
    p2.rx.push_back(0x55);
    step(b2);
  }
  CHECK(c.failed == 0);
}

static void testBusyDrain() {
  printf("Verwerfen nach CRC-Fehler dauert länger als timeoutMs → RTU_BUSY\n");
  FakePort p;
  RtuBusCore<FakePort> bus(p);
  Row r(1, 3, 0, 1, 10);
  bus.add(&r);
  step(bus);
  p.push(FakePort::frame({1, 3, 2, 0, 42}, true));
  for (int i = 0; i < 450; i++) {
    p.rx.push_back(0x55);
    step(bus);
    if (i == 250) CHECK(r.failed == 1 && r.lastErr == RTU_CRC);
  }
  CHECK(p.sent.size() == 1 && r.failed == 2 && r.lastErr == RTU_BUSY);
}
int main() {
  testCrcAndFrame();
  testPieces();
  testException();
  testBadCrc();
  testResync();
  testTimeout();
  testGarbageBefore();
  testForeignUnit();
  testRoundRobin();
  testGap();
  testBitsAndValues();
  testReset();
  testBusyNoise();
  testBusyDrain();
  printf("%d Prüfungen, %d Fehler\n", checks, fails);
  return fails ? 1 : 0;
}
