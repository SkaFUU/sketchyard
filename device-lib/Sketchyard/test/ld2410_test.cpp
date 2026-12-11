// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
// Host-Test LD2410C: Befehlsrahmen, Parser (Daten + Antworten) und Konfig-Ablauf (sy/ld2410.h).
//   g++ -std=gnu++17 -Wall -Wextra -I../src ld2410_test.cpp -o ld2410_test && ./ld2410_test
#include <stdio.h>
#include <string.h>
#include <vector>
#include "sy/ld2410.h"

static int fails = 0, checks = 0;
#define CHECK(cond)                                       \
  do {                                                    \
    ++checks;                                             \
    if (!(cond)) {                                        \
      ++fails;                                            \
      printf("  FEHLER Zeile %d: %s\n", __LINE__, #cond); \
    }                                                     \
  } while (0)

using namespace sy;
typedef std::vector<uint8_t> Bytes;

static Bytes frame(const uint8_t* f, size_t n) { return Bytes(f, f + n); }

static void testCmdFrames() {
  uint8_t f[ld::MAX], v[18];
  // Konfig an: FD FC FB FA 04 00 FF 00 01 00 04 03 02 01 (Protokollbeschreibung)
  v[0] = 1;
  v[1] = 0;
  Bytes on = frame(f, ldCmdFrame(f, ld::CFG_ON, v, 2));
  CHECK(on == (Bytes{0xFD, 0xFC, 0xFB, 0xFA, 0x04, 0x00, 0xFF, 0x00, 0x01, 0x00, 0x04, 0x03, 0x02, 0x01}));
  // Konfig aus: FD FC FB FA 02 00 FE 00 04 03 02 01
  Bytes off = frame(f, ldCmdFrame(f, ld::CFG_OFF));
  CHECK(off == (Bytes{0xFD, 0xFC, 0xFB, 0xFA, 0x02, 0x00, 0xFE, 0x00, 0x04, 0x03, 0x02, 0x01}));
  // Max. Tor 8/8, Haltezeit 5 s (Beispiel der Beschreibung)
  ldGateHoldValue(v, 8, 5);
  Bytes set = frame(f, ldCmdFrame(f, ld::SET_GATE_HOLD, v, 18));
  CHECK(set == (Bytes{0xFD, 0xFC, 0xFB, 0xFA, 0x14, 0x00, 0x60, 0x00, 0x00, 0x00, 0x08, 0x00, 0x00, 0x00, 0x01, 0x00, 0x08, 0x00, 0x00, 0x00,
                      0x02, 0x00, 0x05, 0x00, 0x00, 0x00, 0x04, 0x03, 0x02, 0x01}));
  // Haltezeit über 255 s: Little Endian
  ldGateHoldValue(v, 4, 300);
  CHECK(v[0] == 0 && v[2] == 4 && v[8] == 4 && v[12] == 2 && v[14] == 0x2C && v[15] == 0x01 && v[16] == 0 && v[17] == 0);
}

/** Datenrahmen Grunddaten bauen */
static Bytes data(uint8_t state, uint16_t md, uint8_t me, uint16_t sd, uint8_t se, uint16_t dd, bool eng = false) {
  Bytes b = {0xF4, 0xF3, 0xF2, 0xF1, 0, 0, (uint8_t)(eng ? 0x01 : 0x02), 0xAA, state, (uint8_t)md, (uint8_t)(md >> 8), me,
             (uint8_t)sd, (uint8_t)(sd >> 8), se, (uint8_t)dd, (uint8_t)(dd >> 8)};
  if (eng) {
    // Engineering: max. Tore, 9 + 9 Energien, 2 Zusatzbyte
    b.push_back(8);
    b.push_back(8);
    for (int i = 0; i < 18; i++) b.push_back((uint8_t)(i * 3));
    b.push_back(0);
    b.push_back(0);
  }
  b.push_back(0x55);
  b.push_back(0x00);
  uint16_t len = (uint16_t)(b.size() - 6);
  b[4] = (uint8_t)len;
  b[5] = (uint8_t)(len >> 8);
  for (uint8_t t : {0xF8, 0xF7, 0xF6, 0xF5}) b.push_back(t);
  return b;
}

static int feedAll(LdParser& p, const Bytes& b, LdParser::Got want) {
  int n = 0;
  for (uint8_t x : b)
    if (p.feed(x) == want) n++;
  return n;
}

static void testParserData() {
  LdParser p;
  // Beispiel der Beschreibung: F4 F3 F2 F1 0D 00 02 AA 02 51 00 00 00 00 3B 00 00 55 00 F8 F7 F6 F5
  Bytes ex = {0xF4, 0xF3, 0xF2, 0xF1, 0x0D, 0x00, 0x02, 0xAA, 0x02, 0x51, 0x00, 0x00, 0x00, 0x00, 0x3B, 0x00, 0x00, 0x55, 0x00, 0xF8, 0xF7, 0xF6, 0xF5};
  CHECK(feedAll(p, ex, LdParser::DATA) == 1);
  CHECK(p.target().state == ld::STILL && p.target().movingCm == 0x51 && p.target().stillEnergy == 0x3B);
  CHECK(data(2, 0x51, 0, 0, 0x3B, 0) == ex);
  // beides, Werte über 255
  CHECK(feedAll(p, data(3, 310, 77, 120, 55, 315), LdParser::DATA) == 1);
  CHECK(p.target().state == ld::BOTH && p.target().movingCm == 310 && p.target().movingEnergy == 77 && p.target().stillCm == 120 &&
        p.target().stillEnergy == 55 && p.target().detectCm == 315);
  // Engineering-Modus: gleicher Anfang
  CHECK(feedAll(p, data(1, 90, 40, 0, 0, 90, true), LdParser::DATA) == 1);
  CHECK(p.target().state == ld::MOVING && p.target().movingCm == 90 && p.target().detectCm == 90);
  // Müll, abgebrochener Kopf, F4 mitten drin
  Bytes b = {0x00, 0x12, 0xF4, 0xF3, 0x07, 0xF4, 0xF4};
  Bytes d = data(1, 200, 50, 0, 0, 200);
  b.insert(b.end(), d.begin() + 1, d.end());  // F4 aus b + Rest
  uint32_t j = p.junk();
  CHECK(feedAll(p, b, LdParser::DATA) == 1);
  CHECK(p.target().movingCm == 200);
  CHECK(p.junk() - j >= 5);
  // falsches Ende, falscher Typ, fehlendes AA, zu lang → verworfen, danach geht es weiter
  uint32_t bad = p.bad();
  Bytes e = data(1, 1, 1, 1, 1, 1);
  e[e.size() - 1] = 0x00;
  CHECK(feedAll(p, e, LdParser::DATA) == 0);
  e = data(1, 1, 1, 1, 1, 1);
  e[6] = 0x03;
  CHECK(feedAll(p, e, LdParser::DATA) == 0);
  e = data(1, 1, 1, 1, 1, 1);
  e[7] = 0xAB;
  CHECK(feedAll(p, e, LdParser::DATA) == 0);
  CHECK(feedAll(p, Bytes{0xF4, 0xF3, 0xF2, 0xF1, 0xFF, 0x00}, LdParser::DATA) == 0);
  CHECK(p.bad() - bad == 4);
  CHECK(feedAll(p, data(0, 0, 0, 0, 0, 0), LdParser::DATA) == 1 && p.target().state == ld::NONE);
}

static Bytes ack(uint16_t cmd, uint16_t status, const Bytes& extra = {}) {
  Bytes b = {0xFD, 0xFC, 0xFB, 0xFA, 0, 0, (uint8_t)cmd, (uint8_t)((cmd >> 8) | 0x01), (uint8_t)status, (uint8_t)(status >> 8)};
  b.insert(b.end(), extra.begin(), extra.end());
  uint16_t len = (uint16_t)(b.size() - 6);
  b[4] = (uint8_t)len;
  b[5] = (uint8_t)(len >> 8);
  for (uint8_t t : {0x04, 0x03, 0x02, 0x01}) b.push_back(t);
  return b;
}
static Bytes params(uint8_t gate, uint16_t hold) {
  Bytes x = {0xAA, 0x08, gate, gate};
  for (int i = 0; i < 18; i++) x.push_back(20);
  x.push_back((uint8_t)hold);
  x.push_back((uint8_t)(hold >> 8));
  return x;
}

static void testParserAck() {
  LdParser p;
  // Konfig an, Antwort der Beschreibung: FD FC FB FA 08 00 FF 01 00 00 01 00 40 00 04 03 02 01
  Bytes a = {0xFD, 0xFC, 0xFB, 0xFA, 0x08, 0x00, 0xFF, 0x01, 0x00, 0x00, 0x01, 0x00, 0x40, 0x00, 0x04, 0x03, 0x02, 0x01};
  CHECK(a == ack(ld::CFG_ON, 0, {0x01, 0x00, 0x40, 0x00}));
  CHECK(feedAll(p, a, LdParser::ACK) == 1);
  CHECK(p.ackCmd() == ld::CFG_ON && p.ackStatus() == 0 && p.ackLen() == 4);
  // Daten und Antwort direkt hintereinander
  Bytes b = data(1, 50, 10, 0, 0, 50);
  Bytes r = ack(ld::READ_PARAMS, 0, params(6, 30));
  b.insert(b.end(), r.begin(), r.end());
  int nd = 0, na = 0;
  for (uint8_t x : b) {
    auto g = p.feed(x);
    if (g == LdParser::DATA) nd++;
    if (g == LdParser::ACK) {
      na++;
      CHECK(p.ackCmd() == ld::READ_PARAMS && p.ackLen() == 24 && p.ackData()[0] == 0xAA && p.ackData()[2] == 6);
    }
  }
  CHECK(nd == 1 && na == 1);
  // Antwort ohne Antwort-Bit wird verworfen
  Bytes q = ack(ld::CFG_OFF, 0);
  q[7] = 0x00;
  CHECK(feedAll(p, q, LdParser::ACK) == 0);
}

/** Ablauf: Modul-Attrappe antwortet (oder nicht) auf die Befehle */
struct Sim {
  LdCore c;
  LdParser p;
  std::vector<uint16_t> sent;
  bool answer = true;
  uint16_t failCmd = 0;
  uint8_t gate = 8;
  uint16_t hold = 5;
  uint32_t now = 0;

  void step(uint32_t ms) {
    now += ms;
    c.tick(now, [this](const uint8_t* f, size_t n) {
      uint16_t cmd = (uint16_t)(f[6] | f[7] << 8);
      sent.push_back(cmd);
      CHECK(n >= 12 && f[0] == 0xFD && f[n - 1] == 0x01);
      if (!answer) return;
      if (cmd == ld::SET_GATE_HOLD) {
        gate = f[10];
        hold = (uint16_t)(f[22] | f[23] << 8);
      }
      Bytes a = cmd == ld::READ_PARAMS ? ack(cmd, cmd == failCmd, params(gate, hold)) : ack(cmd, cmd == failCmd);
      for (uint8_t x : a)
        if (p.feed(x) == LdParser::ACK) c.onAck(p.ackCmd(), p.ackStatus(), p.ackData(), p.ackLen(), now);
    });
  }
  void run(uint32_t ms) {
    for (uint32_t t = 0; t < ms; t += 10) step(10);
  }
};

static void testCore() {
  {
    // Start: nach READ_AFTER_MS Parameter lesen (an → 61 → aus)
    Sim s;
    s.gate = 6;
    s.hold = 30;
    s.c.start(0);
    s.run(1000);
    CHECK(s.sent.empty() && !s.c.known());
    s.run(1000);
    CHECK((s.sent == std::vector<uint16_t>{ld::CFG_ON, ld::READ_PARAMS, ld::CFG_OFF}));
    CHECK(s.c.known() && s.c.gate() == 6 && s.c.hold() == 30 && s.c.readOk() == 1 && !s.c.busy());
    // Setzen: an → 60 → aus, Radar übernimmt
    s.sent.clear();
    s.c.set(4, 120);
    CHECK(s.c.busy());
    s.run(200);
    CHECK((s.sent == std::vector<uint16_t>{ld::CFG_ON, ld::SET_GATE_HOLD, ld::CFG_OFF}));
    CHECK(s.gate == 4 && s.hold == 120 && s.c.setOk() == 1 && !s.c.busy());
    // Grenzen: Tor 2–8
    s.c.set(1, 0);
    s.run(200);
    CHECK(s.gate == 2 && s.hold == 0);
    s.c.set(12, 7);
    s.run(200);
    CHECK(s.gate == 8 && s.hold == 7);
    CHECK(s.c.timeouts() == 0 && s.c.failed() == 0);
  }
  {
    // Radar antwortet nicht: jeder Schritt einmal wiederholt, dann aufgegeben, Konfig aus wird versucht
    Sim s;
    s.answer = false;
    s.c.start(0);
    s.c.set(5, 10);
    s.run(2900);
    CHECK((s.sent == std::vector<uint16_t>{ld::CFG_ON, ld::CFG_ON, ld::CFG_OFF, ld::CFG_OFF, ld::CFG_ON, ld::CFG_ON, ld::CFG_OFF, ld::CFG_OFF}));
    CHECK(s.c.timeouts() == 4 && !s.c.busy());
    // nie Daten (Neustart mitten in einer Folge?): nach DATA_MS „Konfig aus“
    s.run(200);
    CHECK(s.c.noData(s.now) && s.sent.size() == 9 && s.sent.back() == ld::CFG_OFF && s.c.rescues() == 1);
  }
  {
    // Radar lehnt den Befehl ab (Status 1): Konfig-Modus trotzdem verlassen
    Sim s;
    s.failCmd = ld::SET_GATE_HOLD;
    s.c.start(0);
    s.c.set(3, 9);
    s.run(200);
    CHECK((s.sent == std::vector<uint16_t>{ld::CFG_ON, ld::SET_GATE_HOLD, ld::CFG_OFF}));
    CHECK(s.c.failed() == 1 && s.c.setOk() == 0 && !s.c.busy());
    // N3: abgelehnt → Stand bleibt unbekannt, Werte nicht übernommen
    CHECK(!s.c.known() && s.c.gate() == ld::GATE_MAX && s.c.hold() == 5);
  }
  {
    // B1: Daten kamen, dann bleiben sie aus (beide „Konfig aus“ verloren) → „Konfig aus“ erneut, begrenzt
    Sim s;
    s.c.start(0);
    s.run(2000);  // Parameter gelesen
    LdTarget t;
    s.c.onData(t, s.now);  // Daten bei 2000
    s.sent.clear();
    s.run(2990);
    CHECK(s.sent.empty() && !s.c.stalled(s.now));
    s.run(20);
    CHECK((s.sent == std::vector<uint16_t>{ld::CFG_OFF}) && s.c.stalled(s.now) && s.c.rescues() == 1 && !s.c.busy());
    s.run(2970);
    CHECK(s.sent.size() == 1 && !s.c.rescueSlow());  // Abstand DATA_MS
    s.run(40);
    CHECK(s.sent.size() == 2);
    s.run(30000);
    CHECK(s.sent.size() == LdCore::RESCUE_MAX && s.c.rescues() == LdCore::RESCUE_MAX && s.c.rescueSlow());
    // R1: danach nicht aufgeben, sondern alle RESCUE_SLOW_MS (5. Versuch bei ca. 17 s → 6. bei ca. 77 s)
    s.run(38000);  // bis ca. 76 s
    CHECK(s.sent.size() == LdCore::RESCUE_MAX);
    s.run(2000);
    CHECK(s.sent.size() == LdCore::RESCUE_MAX + 1 && s.sent.back() == ld::CFG_OFF && !s.c.busy());
    s.run(58000);
    CHECK(s.sent.size() == LdCore::RESCUE_MAX + 1);
    s.run(2000);
    CHECK(s.sent.size() == LdCore::RESCUE_MAX + 2 && s.c.rescues() == LdCore::RESCUE_MAX + 2);
    // Daten wieder da: neuer Ausfall darf wieder schnell retten
    s.c.onData(t, s.now);
    CHECK(!s.c.stalled(s.now) && !s.c.rescueSlow());
    s.sent.clear();
    s.run(3010);
    CHECK((s.sent == std::vector<uint16_t>{ld::CFG_OFF}));
  }
  {
    // B2: set() während der Lese-Folge geht nicht verloren (Lesen überschreibt den Wunsch nicht)
    Sim s;
    s.c.start(0);
    s.run(1500);  // CFG_ON der Lese-Folge ist gesendet und bestätigt
    CHECK((s.sent == std::vector<uint16_t>{ld::CFG_ON}) && s.c.busy());
    s.c.set(4, 120);
    s.run(200);
    CHECK((s.sent == std::vector<uint16_t>{ld::CFG_ON, ld::READ_PARAMS, ld::CFG_OFF, ld::CFG_ON, ld::SET_GATE_HOLD, ld::CFG_OFF}));
    CHECK(s.gate == 4 && s.hold == 120 && s.c.gate() == 4 && s.c.hold() == 120 && s.c.known());
  }
  {
    // B3: nur Haltezeit setzen, Stand unbekannt → erst lesen, Tor aus dem Radar behalten (nicht Standard 8)
    Sim s;
    s.gate = 6;
    s.hold = 30;
    s.c.start(0);
    s.c.setHold(10);
    s.run(1400);
    CHECK(s.sent.empty() && s.c.busy());  // wartet, bis das Radar bereit ist
    s.run(400);
    CHECK((s.sent == std::vector<uint16_t>{ld::CFG_ON, ld::READ_PARAMS, ld::CFG_OFF, ld::CFG_ON, ld::SET_GATE_HOLD, ld::CFG_OFF}));
    CHECK(s.gate == 6 && s.hold == 10 && s.c.gate() == 6 && s.c.hold() == 10);
    // Stand bekannt: halbes set() geht direkt
    s.sent.clear();
    s.c.setGate(3);
    s.run(100);
    CHECK((s.sent == std::vector<uint16_t>{ld::CFG_ON, ld::SET_GATE_HOLD, ld::CFG_OFF}) && s.gate == 3 && s.hold == 10);
  }
  {
    // B3: Lesen geht nicht → halbes set() verworfen, nie raten
    Sim s;
    s.answer = false;
    s.c.start(0);
    s.c.setGate(5);
    s.run(2900);
    bool set = false;
    for (uint16_t c : s.sent) set = set || c == ld::SET_GATE_HOLD;
    CHECK(!set && s.c.dropped() == 1 && !s.c.busy());
  }
  {
    // Daten: alive/noData
    LdCore c;
    c.start(100);
    CHECK(!c.noData(2000) && c.noData(3100) && !c.alive(3100));
    LdTarget t;
    t.state = ld::MOVING;
    t.movingCm = 150;
    c.onData(t, 3200);
    CHECK(c.alive(3300) && !c.noData(3300) && c.target().movingCm == 150);
    CHECK(!c.alive(6300));
    // fremde Antwort ohne laufende Folge stört nicht
    c.onAck(ld::SET_GATE_HOLD, 0, nullptr, 0, 3300);
    CHECK(c.setOk() == 0 && !c.busy());
  }
}

int main() {
  testCmdFrames();
  testParserData();
  testParserAck();
  testCore();
  printf("%d Prüfungen, %d Fehler\n", checks, fails);
  return fails ? 1 : 0;
}
