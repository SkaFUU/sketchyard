// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
// Host-Test A34 Erweiterungsboard: Protokoll (sy/extproto.h), Board-Kern (firmware/sy-ext/ext_board.h) und
// Hauptcontroller (sy/extmain.h) über eine simulierte Leitung mit Fake-Zeit:
// CRC, Rahmen, Parser (Lücke, Überlänge, Resync), Handshake, fehlende Funktion, abgelehnter Pin, Schreiben,
// Ereignisse, verlorenes EVT (PONG heilt), CRC-Fehler + Wiederholung, Watchdog → sicherer Zustand → neu online,
// Analog, Temperatur, Servo, Stepper, LED-Streifen, Version zu neu, feste Vektoren (ext_vectors.json),
// extproto.h byte-gleich in Lib und Firmware.
//   g++ -std=gnu++17 -Wall -Wextra -I../src ext_test.cpp -o ext_test && ./ext_test
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <deque>
#include <fstream>
#include <iterator>
#include <string>
#include <vector>
#include "sy/extmain.h"
#include "../../../firmware/sy-ext/ext_board.h"

static int fails = 0, checks = 0;
#define CHECK(cond)                                       \
  do {                                                    \
    ++checks;                                             \
    if (!(cond)) {                                        \
      ++fails;                                            \
      printf("  FEHLER Zeile %d: %s\n", __LINE__, #cond); \
    }                                                     \
  } while (0)

using namespace sy::ext;

static uint32_t now = 0;

// Nano-Profil für den Test (die echten Profile kommen mit der Firmware)
static const uint8_t PWM[3] = {0x68, 0x0E, 0x00};  // 3 5 6 | 9 10 11
static const uint8_t ADC[3] = {0x00, 0xC0, 0x3F};  // 14..21
static const uint8_t ADC_ONLY[3] = {0x00, 0x00, 0x30};  // 20 21
static const uint8_t LINK[3] = {0x03, 0x00, 0x00};  // 0 1
static const uint8_t SERVO_KILL[3] = {0x00, 0x06, 0x00};  // 9 10 (Timer1)
static const syext::Profile NANO = {B_328P, 22, PWM, ADC, ADC_ONLY, LINK, SERVO_KILL, 100};
static const uint32_t ALL = F_DIO | F_ADC | F_PWM | F_EVT | F_SERVO | F_DS18B20 | F_STEPPER | F_LEDSTRIP;

struct Wire {
  std::deque<uint8_t> toBoard, toMain;
  bool cutToBoard = false, cutToMain = false;
  int corruptToBoard = -1;  // Index des nächsten Bytes zum Board, das verfälscht wird
};

struct SimHal : syext::Hal {
  Wire& w;
  uint8_t mode_[72] = {}, out_[72] = {}, in_[72] = {}, pwm_[72] = {}, servo_[72] = {};
  bool pull_[72] = {}, servoOn_[72] = {};
  uint16_t adc_[72] = {};
  int16_t temp_[72] = {};
  bool dsOk_[72] = {};
  uint8_t strip_[72][3] = {};
  int shows = 0, steps = 0;
  explicit SimHal(Wire& w) : w(w) {}
  uint32_t ms() override { return now; }
  uint32_t us() override { return now * 1000u; }
  void write(const uint8_t* d, uint8_t n) override {
    if (!w.cutToMain) w.toMain.insert(w.toMain.end(), d, d + n);
  }
  void mode(uint8_t p, uint8_t m) override { mode_[p] = m; }
  void pullup(uint8_t p, bool on) override { pull_[p] = on; }
  void out(uint8_t p, bool h) override {
    if (h && !out_[p] && p == 4) steps++;  // Pin 4 = STEP im Test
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
  void stripEnd(uint8_t) override { stripEnds++; }
  void dsEnd(uint8_t) override { dsEnds++; }
  bool dsBegin(uint8_t) override { return !dsFull; }
  bool dsFull = false;
  int stripEnds = 0, dsEnds = 0;
  void stripSet(uint8_t p, uint8_t i, uint8_t r, uint8_t g, uint8_t b) override {
    if (i == 0) {
      strip_[p][0] = r;
      strip_[p][1] = g;
      strip_[p][2] = b;
    }
  }
  void stripShow(uint8_t) override { shows++; }
};

struct SimPort : Port {
  Wire& w;
  size_t idx = 0;
  explicit SimPort(Wire& w) : w(w) {}
  int read() override {
    if (w.toMain.empty()) return -1;
    uint8_t b = w.toMain.front();
    w.toMain.pop_front();
    return b;
  }
  void write(const uint8_t* d, uint8_t n) override {
    if (w.cutToBoard) return;
    for (uint8_t i = 0; i < n; i++) {
      uint8_t b = d[i];
      if (w.corruptToBoard == 0) b ^= 0x10;
      if (w.corruptToBoard >= 0) w.corruptToBoard--;
      w.toBoard.push_back(b);
    }
  }
  uint32_t ms() override { return now; }
};

struct Rig {
  Wire w;
  SimHal hal{w};
  SimPort port{w};
  const uint8_t fw[3] = {0, 22, 0};
  syext::Core board;
  Main main{port};
  explicit Rig(uint32_t features = ALL) : board(hal, NANO, fw, features, 0x12345678u) {}
  void run(uint32_t ms) {
    for (uint32_t i = 0; i < ms; i++) {
      now++;
      while (!w.toBoard.empty()) {
        board.rx(w.toBoard.front());
        w.toBoard.pop_front();
      }
      board.loop();
      main.loop();
    }
  }
};

static std::string slurp(const char* p) {
  std::ifstream f(p, std::ios::binary);
  return std::string(std::istreambuf_iterator<char>(f), std::istreambuf_iterator<char>());
}

static void testFrames() {
  printf("Rahmen/CRC/Parser\n");
  const uint8_t chk[] = {'1', '2', '3', '4', '5', '6', '7', '8', '9'};
  CHECK(crc16(chk, 9) == 0x4B37);  // CRC-16/MODBUS Prüfwert

  uint8_t f[FRAME_MAX];
  const uint8_t pay[] = {13, 1, 3, 200};
  const uint8_t n = encode(f, 7, WRITE, pay, 4);
  CHECK(n == 10);
  CHECK(f[0] == 0xA5 && f[1] == 4 && f[2] == 7 && f[3] == WRITE && f[4] == 13 && f[7] == 200);
  CHECK(get16(f + 8) == crc16(f + 1, 7));
  uint8_t big[MAX_PAY + 1] = {};
  CHECK(encode(f, 0, WRITE, big, MAX_PAY + 1) == 0);
  CHECK(encode(f, 0, WRITE, big, MAX_PAY) == FRAME_MAX);

  Parser p;
  bool ok = false;
  now = 1000;
  encode(f, 7, WRITE, pay, 4);
  for (uint8_t i = 0; i < 10; i++) ok = p.feed(f[i], now);
  CHECK(ok && p.seq == 7 && p.cmd == WRITE && p.len == 4 && p.pay[3] == 200);

  // leerer Rahmen + zwei Rahmen direkt hintereinander, Müll davor
  uint8_t g[2 * FRAME_MAX + 3] = {0x00, 0x13, 0x37};
  uint8_t m = 3;
  m += encode(g + m, 1, PING_REQ, nullptr, 0);
  m += encode(g + m, 2, RUN, nullptr, 0);
  int got = 0;
  for (uint8_t i = 0; i < m; i++)
    if (p.feed(g[i], now)) got++;
  CHECK(got == 2 && p.seq == 2 && p.cmd == RUN && p.len == 0);

  // CRC falsch
  encode(f, 3, WRITE, pay, 4);
  f[5] ^= 1;
  ok = false;
  for (uint8_t i = 0; i < 10; i++) ok |= p.feed(f[i], now);
  CHECK(!ok && p.crcErrors == 1);

  // Lücke > 50 ms mitten im Rahmen → verworfen, nächster Rahmen kommt durch
  encode(f, 4, WRITE, pay, 4);
  ok = false;
  for (uint8_t i = 0; i < 5; i++) ok |= p.feed(f[i], now);
  now += 60;
  for (uint8_t i = 5; i < 10; i++) ok |= p.feed(f[i], now);
  CHECK(!ok && p.dropped >= 1);
  ok = false;
  for (uint8_t i = 0; i < 10; i++) ok |= p.feed(f[i], now);
  CHECK(ok && p.seq == 4);

  // Überlänge: A5 A5 … → das zweite A5 ist der Anfang
  const uint16_t d0 = p.dropped;
  ok = p.feed(0xA5, now);
  for (uint8_t i = 0; i < 10; i++) ok |= p.feed(f[i], now);
  CHECK(ok && p.dropped == d0 + 1 && p.seq == 4);

  // Info hin und zurück
  Info a, b;
  a.fw[1] = 22;
  a.board = B_MEGA;
  a.features = ALL;
  a.pins = 70;
  a.build = 0xCAFEBABE;
  uint8_t ib[Info::SIZE];
  a.write(ib);
  CHECK(b.read(ib, Info::SIZE) && b.fw[1] == 22 && b.board == B_MEGA && b.features == ALL && b.pins == 70 &&
        b.build == 0xCAFEBABE && b.proto == PROTO);
  CHECK(!b.read(ib, Info::SIZE - 1));
}

static void testHandshake() {
  printf("Handshake, Schreiben, Ereignisse\n");
  now = 5000;
  Rig r;
  r.main.add(13, M_OUT, 0x02);  // Start aus, sicherer Zustand EIN
  r.main.add(2, M_IN, 0, 1);    // Pull-up
  r.main.add(3, M_PWM, 0);
  r.main.add(14, M_ADC, 8);
  r.main.add(9, M_SERVO, 90);
  r.main.write(13, 1);  // schon vor dem Handshake → wird Startpegel
  r.run(50);
  CHECK(r.main.online());
  CHECK(r.board.state() == S_RUN);
  CHECK(r.main.info().board == B_328P && r.main.info().pins == 22 && r.main.info().build == 0x12345678u);
  CHECK(r.main.missing() == 0);
  CHECK(r.hal.out_[13] == 1 && r.hal.mode_[13] == M_OUT);
  CHECK(r.hal.mode_[2] == M_IN && r.hal.pull_[2]);
  CHECK(r.hal.servoOn_[9] && r.hal.servo_[9] == 90);

  r.main.write(13, 0);
  r.main.write(3, 128);
  r.run(10);
  CHECK(r.hal.out_[13] == 0 && r.hal.pwm_[3] == 128);

  // Eingang: Entprellung 20 ms, dann EVT
  const uint16_t g0 = r.main.gen();
  r.hal.in_[2] = 1;
  r.run(10);
  CHECK(!r.main.level(2));
  r.run(20);
  CHECK(r.main.level(2) && r.main.gen() != g0);

  // Analog: erster Wert, dann nur ab Schwelle 8
  r.hal.adc_[14] = 500;
  r.run(100);
  CHECK(r.main.value(14) == 500);
  r.hal.adc_[14] = 505;
  r.run(100);
  CHECK(r.main.value(14) == 500);
  r.hal.adc_[14] = 520;
  r.run(100);
  CHECK(r.main.value(14) == 520);

  // Servo
  r.main.servo(9, 30);
  r.run(10);
  CHECK(r.hal.servo_[9] == 30);
  r.main.servo(9, 200);  // außerhalb → NAK, bleibt online
  r.run(10);
  CHECK(r.hal.servo_[9] == 30 && r.main.lastErr == E_RANGE && r.main.lastErrPin == 9 && r.main.online());

  // verlorenes EVT: Leitung Board → Haupt kurz weg, PONG heilt
  r.w.cutToMain = true;
  r.hal.in_[2] = 0;
  r.run(30);
  r.w.cutToMain = false;
  CHECK(r.main.level(2));  // EVT verloren
  r.run(600);
  CHECK(!r.main.level(2) && r.main.online());

  // CRC-Fehler zum Board → Wiederholung
  const uint16_t s1 = r.main.sessions;
  r.w.corruptToBoard = 6;
  r.main.write(13, 1);
  r.run(300);
  CHECK(r.hal.out_[13] == 1 && r.board.crcErrors() >= 1 && r.main.online());
  CHECK(r.main.sessions == s1 && r.main.timeouts == 0);  // per Wiederholung, ohne neuen Handshake

  // Watchdog: Leitung zum Board weg → nach 2 s sicherer Zustand (13 EIN, PWM 0, Servo aus)
  r.main.write(13, 0);
  r.run(10);
  CHECK(r.hal.out_[13] == 0);
  r.w.cutToBoard = true;
  r.run(1900);
  CHECK(r.board.state() == S_RUN);
  r.run(200);
  CHECK(r.board.state() == S_SAFE);
  CHECK(r.hal.out_[13] == 1 && r.hal.pwm_[3] == 0 && !r.hal.servoOn_[9]);
  CHECK(!r.main.online());
  const uint16_t s0 = r.main.sessions;
  r.w.cutToBoard = false;
  r.run(1500);
  CHECK(r.main.online() && r.board.state() == S_RUN && r.main.sessions == s0 + 1);
  CHECK(r.hal.out_[13] == 0 && r.hal.pwm_[3] == 128 && r.hal.servoOn_[9]);  // gewünschte Werte wieder da
}

static void testBoardRestart() {
  printf("Board neu gestartet\n");
  now = 20000;
  Rig r;
  r.main.add(13, M_OUT);
  r.run(50);
  CHECK(r.main.online());
  r.main.write(13, 1);
  r.run(10);
  // Board startet neu: Zustand weg, Pin hochohmig
  const uint8_t fw[3] = {0, 22, 0};
  syext::Core fresh(r.hal, NANO, fw, ALL, 1);
  r.hal.mode_[13] = M_OFF;
  r.hal.out_[13] = 0;
  r.w.toBoard.clear();
  // Leitung auf den neuen Kern umlegen
  for (int i = 0; i < 1500; i++) {
    now++;
    while (!r.w.toBoard.empty()) {
      fresh.rx(r.w.toBoard.front());
      r.w.toBoard.pop_front();
    }
    fresh.loop();
    r.main.loop();
  }
  CHECK(r.main.online() && fresh.state() == S_RUN);
  CHECK(r.hal.out_[13] == 1 && r.hal.mode_[13] == M_OUT);
}

static void boardFrame(syext::Core& b, uint8_t seq, uint8_t cmd, const uint8_t* d, uint8_t n) {
  uint8_t f[FRAME_MAX];
  const uint8_t len = encode(f, seq, cmd, d, n);
  for (uint8_t i = 0; i < len; i++) b.rx(f[i]);
}

/** Ein abgelehnter Pin: nichts in Betrieb, Sentinel-Ausgang 2 (Start EIN, sicher AUS) sofort sicher, kein neuer Versuch. */
template <class F>
static void reject(const char* what, F add, uint8_t pin, uint8_t err, uint8_t offPin = 0xFF) {
  if (offPin == 0xFF) offPin = pin;  // Pin, der danach aus sein muss (bei Konflikt: der abgelehnte Eintrag)
  now += 100000;
  Rig r;
  r.main.add(2, M_OUT, 0x01);
  add(r.main);
  r.run(300);
  const bool ok = r.main.failed() && !r.main.online() && r.main.lastErrPin == pin && r.main.lastErr == err &&
                  r.board.state() == S_SAFE && r.hal.out_[2] == 0 && r.board.modeOf(offPin) == M_OFF;
  r.run(12000);
  if (!ok || r.main.online() || r.main.sessions != 0 || r.hal.out_[2] != 0) printf("  abgelehnt: %s\n", what);
  CHECK(ok && !r.main.online() && r.main.sessions == 0 && r.hal.out_[2] == 0);
}

static void testMissingFeature() {
  printf("Funktion fehlt, Pin abgelehnt, Watchdog ohne RUN, Version zu neu\n");
  // Funktion fehlt → keine Teil-Anlage: gar kein CONFIG, auch nicht für OUT 13
  now = 30000;
  Rig r(F_DIO | F_EVT | F_ADC | F_PWM);  // ohne SERVO
  r.main.add(9, M_SERVO, 90);
  r.main.add(13, M_OUT, 0x01);
  r.run(12000);
  CHECK(!r.main.online() && r.main.failed() && r.main.missing() == F_SERVO);
  CHECK(r.board.modeOf(13) == M_OFF && r.hal.mode_[13] != M_OUT && r.hal.out_[13] == 0 && r.board.state() == S_WAIT);
  CHECK(!r.main.active(13) && !r.main.active(9));
  // neue Firmware mit SERVO (andere INFO) → jetzt in Betrieb
  const uint8_t fw[3] = {0, 22, 0};
  syext::Core fresh(r.hal, NANO, fw, ALL, 0x12345678u);
  r.w.toBoard.clear();
  for (int i = 0; i < 6000; i++) {
    now++;
    while (!r.w.toBoard.empty()) {
      fresh.rx(r.w.toBoard.front());
      r.w.toBoard.pop_front();
    }
    fresh.loop();
    r.main.loop();
  }
  CHECK(r.main.online() && !r.main.failed() && r.main.missing() == 0 && r.hal.out_[13] == 1 && r.hal.servoOn_[9]);

  reject("PWM auf Pin ohne Timer", [](Main& m) { m.add(4, M_PWM); }, 4, E_MODE);
  reject("A6 nur analog", [](Main& m) { m.add(20, M_IN); }, 20, E_MODE);
  reject("Link-Pin TX", [](Main& m) { m.add(1, M_OUT); }, 1, E_PIN);
  reject("Servo + PWM 10", [](Main& m) { m.add(5, M_SERVO); m.add(10, M_PWM); }, 10, E_MODE);
  reject("LED-Summe > 100", [](Main& m) { m.add(6, M_LEDSTRIP, 60); m.add(7, M_LEDSTRIP, 60); }, 7, E_RANGE);
  reject("Stepper DIR = Link-Pin", [](Main& m) { m.add(4, M_STEPPER, 1, NO_PIN); }, 1, E_PIN);
  reject("Stepper DIR = A6", [](Main& m) { m.add(4, M_STEPPER, 20, NO_PIN); }, 20, E_PIN);
  reject("Stepper EN zugleich OUT (danach)", [](Main& m) { m.add(4, M_STEPPER, 5, 7); m.add(7, M_OUT); }, 7, E_PIN);
  reject("Stepper EN zugleich OUT (davor)", [](Main& m) { m.add(3, M_OUT); m.add(4, M_STEPPER, 5, 3); }, 3, E_PIN, 4);
  reject("Stepper DIR = EN", [](Main& m) { m.add(4, M_STEPPER, 5, 5); }, 5, E_PIN);

  // Servo + PWM 3 (kein Timer1-Pin) und LED 60 + 40 gehen
  now += 100000;
  Rig r3;
  r3.main.add(5, M_SERVO, 90);
  r3.main.add(3, M_PWM);
  r3.main.add(6, M_LEDSTRIP, 60);
  r3.main.add(7, M_LEDSTRIP, 40);
  r3.run(300);
  CHECK(r3.main.online() && r3.board.modeOf(5) == M_SERVO && r3.board.modeOf(3) == M_PWM && r3.board.modeOf(7) == M_LEDSTRIP);

  // Watchdog ab CONFIG: CONFIG ohne RUN, dann Stille → sicherer Zustand
  now += 100000;
  {
    Wire w;
    SimHal h(w);
    const uint8_t fw2[3] = {0, 22, 0};
    syext::Core b(h, NANO, fw2, ALL, 1);
    boardFrame(b, 1, HELLO, nullptr, 0);
    const uint8_t cfg[4] = {5, M_OUT, 0x01, 0};  // Start EIN, sicher AUS
    boardFrame(b, 2, CONFIG, cfg, 4);
    CHECK(h.out_[5] == 1 && b.state() == S_WAIT);
    for (int i = 0; i < 1900; i++, now++) b.loop();
    CHECK(h.out_[5] == 1 && b.state() == S_WAIT);
    for (int i = 0; i < 200; i++, now++) b.loop();
    CHECK(h.out_[5] == 0 && b.state() == S_SAFE);
    // nur HELLO (ohne CONFIG) → kein Watchdog nötig, bleibt WAIT
    boardFrame(b, 3, HELLO, nullptr, 0);
    for (int i = 0; i < 3000; i++, now++) b.loop();
    CHECK(b.state() == S_WAIT);
    // CONFIG ohne RUN, dann neues HELLO (Hauptcontroller neu gestartet) → sofort sicherer Pegel
    boardFrame(b, 4, CONFIG, cfg, 4);
    CHECK(h.out_[5] == 1);
    boardFrame(b, 5, HELLO, nullptr, 0);
    CHECK(h.out_[5] == 0 && b.state() == S_WAIT);
    for (int i = 0; i < 10000; i++, now++) b.loop();
    CHECK(h.out_[5] == 0);
  }
  // Pin hinter der Pinzahl des Boards (Mega-Pin am Nano) → nicht aktiv
  now = 40000;
  Rig r2;
  r2.main.add(13, M_OUT);
  r2.main.add(50, M_OUT);
  r2.run(100);
  CHECK(r2.main.online() && r2.main.active(13) && !r2.main.active(50));

  // Firmware mit neuerer Protokollversion → nicht online, Hinweis
  now = 50000;
  Wire w;
  SimPort port(w);
  Main m(port);
  m.add(13, M_OUT);
  for (int i = 0; i < 20; i++) {
    now++;
    m.loop();
  }
  // Antwort von Hand: INFO mit proto 2 auf die erste HELLO-Anfrage
  CHECK(!w.toBoard.empty());
  Parser p;
  bool got = false;
  for (uint8_t b : w.toBoard) got |= p.feed(b, now);
  CHECK(got && p.cmd == HELLO);
  Info i;
  i.proto = 2;
  i.features = ALL;
  i.pins = 22;
  uint8_t ib[Info::SIZE], f[FRAME_MAX];
  i.write(ib);
  uint8_t n = encode(f, p.seq, INFO, ib, Info::SIZE);
  w.toMain.insert(w.toMain.end(), f, f + n);
  now++;
  m.loop();
  CHECK(m.protoTooNew() && !m.online());
}

static void testMotorsTemp() {
  printf("Stepper, DS18B20, LED-Streifen\n");
  now = 60000;
  Rig r;
  r.main.add(4, M_STEPPER, 7, 8);  // STEP 4, DIR 7, EN 8
  r.main.add(10, M_DS18B20, 2);    // alle 2 s
  r.main.add(12, M_LEDSTRIP, 30);
  r.hal.temp_[10] = 2150;
  r.hal.dsOk_[10] = true;
  r.run(50);
  CHECK(r.main.online());
  CHECK(r.hal.out_[8] == 1);  // EN aus bis zum ersten STEP

  r.main.step(4, 10, 200, 0);
  CHECK(r.main.stepBusy(4));
  r.run(20);
  CHECK(r.hal.out_[8] == 0 && r.hal.out_[7] == 1);
  r.run(200);
  CHECK(!r.main.stepBusy(4) && r.main.stepPos(4) == 10 && r.hal.steps == 10);
  r.main.step(4, 0, 400, 2000);  // mit Rampe zurück
  r.run(500);
  CHECK(!r.main.stepBusy(4) && r.main.stepPos(4) == 0 && r.hal.out_[7] == 0);

  r.run(2500);
  CHECK(r.main.temp(10) == 2150);
  r.hal.dsOk_[10] = false;
  r.run(2500);
  CHECK(r.main.temp(10) == TEMP_ERR);

  r.main.led(12, 0, 30, 255, 0, 10);
  r.run(20);
  CHECK(r.hal.strip_[12][0] == 255 && r.hal.strip_[12][2] == 10 && r.hal.shows >= 1);
  r.main.led(12, 20, 20, 1, 1, 1);  // 20+20 > 30 → NAK
  r.run(20);
  CHECK(r.main.lastErr == E_RANGE && r.main.online());

  // Watchdog: LED aus, Stepper stopp + EN aus
  r.main.step(4, 1000, 100, 0);
  r.run(100);
  CHECK(r.main.stepBusy(4));
  r.w.cutToBoard = true;
  r.run(2200);
  CHECK(r.board.state() == S_SAFE && r.hal.strip_[12][0] == 0 && r.hal.out_[8] == 1);
  const int st = r.hal.steps;
  r.run(100);
  CHECK(r.hal.steps == st);

  // Verbindung wieder da → neue Sitzung: LED-Streifen und DS-Platz freigeben (kein doppelter Speicher), dann neu anlegen
  r.w.cutToBoard = false;
  r.hal.dsOk_[10] = true;
  r.run(3000);
  CHECK(r.main.online() && r.hal.stripEnds == 1 && r.hal.dsEnds == 1);
  r.run(2500);
  CHECK(r.main.temp(10) == 2150);

  // mehr DS18B20 als das Board kann → CONFIG abgelehnt (E_FULL), nicht dauerhaft TEMP_ERR
  Rig r4;
  r4.hal.dsFull = true;
  r4.main.add(10, M_DS18B20, 2);
  r4.run(500);
  CHECK(!r4.main.online() && r4.main.lastErr == E_FULL && r4.main.lastErrPin == 10 && r4.board.modeOf(10) == M_OFF);
}

/** Feste Vektoren (ext_vectors.json, unabhängig in JS erzeugt): encode + Parser müssen genau diese Bytes liefern. */
static void testVectors() {
  printf("Vektoren ext_vectors.json\n");
  const std::string j = slurp("ext_vectors.json");
  auto field = [&](size_t& at, const char* key) -> std::string {
    const std::string k = std::string("\"") + key + "\": ";
    size_t p = j.find(k, at);
    if (p == std::string::npos) return "";
    p += k.size();
    size_t e = j.find_first_of(",\n}", p + (j[p] == '"' ? 1 : 0));
    if (j[p] == '"') e = j.find('"', p + 1) + 1;
    at = e;
    std::string v = j.substr(p, e - p);
    if (!v.empty() && v[0] == '"') v = v.substr(1, v.size() - 2);
    return v;
  };
  auto hex = [](const std::string& s) {
    std::vector<uint8_t> o;
    for (size_t i = 0; i + 1 < s.size(); i += 2) o.push_back((uint8_t)strtoul(s.substr(i, 2).c_str(), nullptr, 16));
    return o;
  };
  size_t at = 0;
  int n = 0;
  for (;;) {
    const std::string seq = field(at, "seq");
    if (seq.empty()) break;
    const uint8_t cmd = (uint8_t)atoi(field(at, "cmd").c_str());
    const std::vector<uint8_t> pay = hex(field(at, "payload")), want = hex(field(at, "frame"));
    uint8_t f[FRAME_MAX];
    const uint8_t len = encode(f, (uint8_t)atoi(seq.c_str()), cmd, pay.data(), (uint8_t)pay.size());
    CHECK(std::vector<uint8_t>(f, f + len) == want);
    Parser p;
    bool ok = false;
    for (uint8_t b : want) ok = p.feed(b, 0);
    CHECK(ok && p.cmd == cmd && p.len == pay.size() && std::vector<uint8_t>(p.pay, p.pay + p.len) == pay);
    n++;
  }
  CHECK(n == 10);
}

static void testSameFile() {
  printf("extproto.h byte-gleich\n");
  const std::string a = slurp("../src/sy/extproto.h"), b = slurp("../../../firmware/sy-ext/extproto.h");
  CHECK(!a.empty() && a == b);
}

int main() {
  testFrames();
  testVectors();
  testHandshake();
  testBoardRestart();
  testMissingFeature();
  testMotorsTemp();
  testSameFile();
  printf("%d/%d Prüfungen ok\n", checks - fails, checks);
  return fails ? 1 : 0;
}
