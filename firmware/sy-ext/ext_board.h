// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// A34: Kern der Erweiterungs-Firmware (Board-Seite). Reines C++ – die Hardware kommt über Hal,
// damit der Host-Test Board und Hauptcontroller über eine simulierte Leitung verbinden kann.
#include "extproto.h"

namespace syext {

using namespace sy::ext;

/** Pin-Fähigkeiten eines Boards (Bitmasken, Pin 0 = Bit 0 von Byte 0). */
struct Profile {
  uint8_t board;      // Board-ID für INFO
  uint8_t pins;       // Anzahl Pins (D0 … A7 bzw. 0 … 69)
  const uint8_t* pwm;     // PWM möglich
  const uint8_t* adc;     // analog möglich
  const uint8_t* adcOnly; // nur analog (Nano A6/A7)
  const uint8_t* link;    // Verbindungs-UART (und Debug-UART) – gesperrt
  const uint8_t* servoKill; // PWM, das wegfällt, sobald ein Servo läuft (Timer der Servo-Bibliothek)
  uint16_t ledMax;    // höchstens so viele LEDs je Board, alle Streifen zusammen (RAM)
};
inline bool pinBit(const uint8_t* m, uint8_t p) { return m && (m[p >> 3] >> (p & 7)) & 1; }

/** Hardware des Boards. Die Firmware setzt das mit Arduino-Funktionen um, der Test mit einer Simulation. */
class Hal {
public:
  virtual uint32_t ms() = 0;
  virtual uint32_t us() = 0;
  virtual void write(const uint8_t* d, uint8_t n) = 0;  // zur Verbindungs-UART
  virtual void mode(uint8_t pin, uint8_t m) = 0;        // M_OFF, M_IN (+pullup in pu), M_OUT
  virtual void pullup(uint8_t pin, bool on) = 0;
  virtual void out(uint8_t pin, bool high) = 0;
  virtual bool in(uint8_t pin) = 0;
  virtual uint16_t adc(uint8_t pin) = 0;
  virtual void pwm(uint8_t pin, uint8_t v) = 0;
  virtual bool servoAttach(uint8_t pin) = 0;  // false = kein Platz
  virtual void servoWrite(uint8_t pin, uint8_t deg) = 0;
  virtual void servoDetach(uint8_t pin) = 0;
  virtual void dsStart(uint8_t pin) = 0;                 // Wandlung starten (750 ms)
  virtual bool dsRead(uint8_t pin, int16_t& centi) = 0;  // false = kein Sensor / CRC
  virtual bool dsBegin(uint8_t) { return true; }         // false = kein Platz (maxDs)
  virtual void dsEnd(uint8_t) {}                         // Pin nicht mehr DS18B20 (Platz frei)
  virtual bool stripBegin(uint8_t pin, uint8_t n) = 0;   // false = kein RAM
  virtual void stripEnd(uint8_t pin) = 0;
  virtual void stripSet(uint8_t pin, uint8_t i, uint8_t r, uint8_t g, uint8_t b) = 0;
  virtual void stripShow(uint8_t pin) = 0;
};

// RAM: je Pin ~14 Bytes – nur so viele wie der Chip hat
#if defined(SYEXT_MAX_PINS)
constexpr uint8_t MAX_PINS = SYEXT_MAX_PINS;
#elif defined(__AVR_ATmega2560__) || defined(__AVR_ATmega1280__)
constexpr uint8_t MAX_PINS = 70;
#elif defined(__AVR__)
constexpr uint8_t MAX_PINS = 22;
#else
constexpr uint8_t MAX_PINS = 72;
#endif
constexpr uint8_t MAX_STEPPERS = 2;
constexpr uint8_t MAX_STRIPS = 2;

/** Ein Stepper ohne Blockade: Trapez-Rampe, ein Schritt je Aufruf höchstens. */
struct Stepper {
  uint8_t step = NO_PIN, dir = NO_PIN, en = NO_PIN;
  int32_t pos = 0, target = 0;
  uint16_t vmax = 0, acc = 0;
  float v = 0;           // aktuelle Geschwindigkeit Schritte/s
  uint32_t lastUs = 0;
  bool moving = false, pulse = false;
};

class Core {
public:
  Core(Hal& h, const Profile& p, const uint8_t fw[3], uint32_t features, uint32_t build)
      : h_(h), p_(p), pins_(p.pins < MAX_PINS ? p.pins : MAX_PINS), features_(features), build_(build) {
    fw_[0] = fw[0];
    fw_[1] = fw[1];
    fw_[2] = fw[2];
    for (uint8_t i = 0; i < MAX_PINS; i++) pin_[i] = Pin();
  }

  State state() const { return st_; }

  /** Ein Byte von der Verbindungs-UART. */
  void rx(uint8_t b) {
    if (parser_.feed(b, h_.ms())) handle();
  }

  /** Jeder loop(): Watchdog, Eingänge, Analog, Temperatur, Stepper. */
  void loop() {
    const uint32_t now = h_.ms();
    // Watchdog ab CONFIG: auch ohne RUN dürfen gesetzte Ausgänge nicht stehen bleiben
    if ((st_ == S_RUN || (st_ == S_WAIT && configured_)) && (uint32_t)(now - lastRx_) > WATCHDOG_MS) goSafe();
    for (uint8_t p = 0; p < pins_; p++) {
      Pin& x = pin_[p];
      switch (x.mode) {
        case M_IN: pollIn(p, x, now); break;
        case M_ADC: pollAdc(p, x, now); break;
        case M_DS18B20: pollDs(p, x, now); break;
        default: break;
      }
    }
    for (uint8_t i = 0; i < MAX_STEPPERS; i++) runStepper(st[i]);
  }

  /** Sicherer Zustand (Watchdog, SAFE): Ausgänge auf ihren sicheren Pegel, PWM 0, Servo aus, Stepper stopp,
   *  LED-Streifen aus. Danach braucht es wieder HELLO, CONFIG und RUN. */
  void goSafe() {
    for (uint8_t p = 0; p < pins_; p++) {
      Pin& x = pin_[p];
      switch (x.mode) {
        case M_OUT: setOut(p, x, (x.a >> 1) & 1); break;
        case M_PWM: h_.pwm(p, 0); x.val = 0; break;
        case M_SERVO:
          h_.servoDetach(p);
          x.lvl = 0;
          break;
        case M_LEDSTRIP:
          for (uint8_t i = 0; i < x.a; i++) h_.stripSet(p, i, 0, 0, 0);
          h_.stripShow(p);
          break;
        default: break;
      }
    }
    for (uint8_t i = 0; i < MAX_STEPPERS; i++) {
      Stepper& s = st[i];
      if (s.step == NO_PIN) continue;
      s.moving = false;
      s.target = s.pos;
      s.v = 0;
      if (s.en != NO_PIN) h_.out(s.en, true);  // EN aktiv LOW (A4988/DRV8825/TMC): HIGH = aus
    }
    st_ = S_SAFE;
  }

  // für Tests
  Stepper st[MAX_STEPPERS];
  uint8_t modeOf(uint8_t p) const { return p < MAX_PINS ? pin_[p].mode : (uint8_t)M_OFF; }
  uint16_t crcErrors() const { return parser_.crcErrors; }

private:
  struct Pin {
    uint8_t mode = M_OFF, a = 0, b = 0;
    uint8_t lvl = 0;       // Ausgang: geschriebener Pegel; Eingang: entprellter Pegel
    uint8_t raw = 0;       // Eingang: letzter roher Pegel
    uint16_t val = 0;      // PWM/Servo: Wert; ADC: zuletzt gemeldet
    uint32_t t = 0;        // Eingang: seit wann roh gleich; ADC/DS: letzte Meldung
    int16_t temp = TEMP_ERR;
    bool dsBusy = false;
  };

  void send(uint8_t seq, uint8_t cmd, const uint8_t* pay, uint8_t n) {
    uint8_t f[FRAME_MAX];
    uint8_t len = encode(f, seq, cmd, pay, n);
    if (len) h_.write(f, len);
  }
  void ack(uint8_t seq) { send(seq, ACK, nullptr, 0); }
  void nak(uint8_t seq, uint8_t err, uint8_t pin = NO_PIN) {
    uint8_t d[2] = {err, pin};
    send(seq, NAK, d, 2);
  }
  void push(uint8_t cmd, const uint8_t* pay, uint8_t n) { send(pushSeq_++, cmd, pay, n); }

  void handle() {
    const uint8_t seq = parser_.seq, n = parser_.len;
    const uint8_t* d = parser_.pay;
    lastRx_ = h_.ms();
    switch (parser_.cmd) {
      case HELLO: {
        if (n) return nak(seq, E_LEN);
        // neue Sitzung (z. B. Hauptcontroller neu gestartet): erst sicherer Zustand, dann Konfiguration vergessen.
        // Die Pins behalten den sicheren Pegel, bis CONFIG sie neu einrichtet.
        if (st_ == S_RUN || configured_) goSafe();
        for (uint8_t p = 0; p < pins_; p++) release(p);
        st_ = S_WAIT;
        configured_ = false;
        Info i;
        i.fw[0] = fw_[0];
        i.fw[1] = fw_[1];
        i.fw[2] = fw_[2];
        i.board = p_.board;
        i.features = features_;
        i.pins = pins_;
        i.build = build_;
        uint8_t b[Info::SIZE];
        i.write(b);
        return send(seq, INFO, b, sizeof b);
      }
      case CONFIG: {
        if (st_ != S_WAIT) return nak(seq, E_STATE);
        if (!n || n % CFG_ENTRY) return nak(seq, E_LEN);
        for (uint8_t o = 0; o < n; o += CFG_ENTRY) {
          uint8_t pin = 0;
          uint8_t e = configure(d[o], d[o + 1], d[o + 2], d[o + 3], pin);
          if (e) return nak(seq, e, pin);
        }
        configured_ = true;
        return ack(seq);
      }
      case RUN:
        if (n) return nak(seq, E_LEN);
        if (st_ == S_RUN) return ack(seq);  // Wiederholung, wenn das ACK verloren ging
        if (st_ != S_WAIT || !configured_) return nak(seq, E_STATE);
        st_ = S_RUN;
        return ack(seq);
      case PING_REQ: {
        uint8_t b[1 + (MAX_PINS + 7) / 8] = {(uint8_t)st_};
        const uint8_t bytes = (uint8_t)((pins_ + 7) / 8);
        for (uint8_t p = 0; p < pins_; p++)
          if (pin_[p].lvl) b[1 + (p >> 3)] |= (uint8_t)(1 << (p & 7));
        return send(seq, PONG, b, (uint8_t)(1 + bytes));
      }
      case SAFE:
        if (n) return nak(seq, E_LEN);
        goSafe();
        return ack(seq);
      default: break;
    }
    // ab hier nur im Betrieb
    if (st_ != S_RUN) return nak(seq, E_STATE);
    switch (parser_.cmd) {
      case WRITE: {
        if (!n || n % 2) return nak(seq, E_LEN);
        for (uint8_t o = 0; o < n; o += 2) {
          const uint8_t p = d[o], v = d[o + 1];
          if (p >= pins_) return nak(seq, E_PIN, p);
          Pin& x = pin_[p];
          if (x.mode == M_OUT) setOut(p, x, v != 0);
          else if (x.mode == M_PWM) {
            h_.pwm(p, v);
            x.val = v;
            x.lvl = v != 0;
          } else return nak(seq, E_MODE, p);
        }
        return ack(seq);
      }
      case SERVO: {
        if (n != 2) return nak(seq, E_LEN);
        if (d[0] >= pins_ || pin_[d[0]].mode != M_SERVO) return nak(seq, E_MODE, d[0]);
        if (d[1] > 180) return nak(seq, E_RANGE, d[0]);
        Pin& x = pin_[d[0]];
        if (!x.lvl && !h_.servoAttach(d[0])) return nak(seq, E_FULL, d[0]);  // nach SAFE neu anhängen
        x.lvl = 1;
        x.val = d[1];
        h_.servoWrite(d[0], d[1]);
        return ack(seq);
      }
      case STEP: {
        if (n != 9) return nak(seq, E_LEN);
        Stepper* s = stepperOf(d[0]);
        if (!s) return nak(seq, E_MODE, d[0]);
        s->target = (int32_t)get32(d + 1);
        s->vmax = get16(d + 5);
        s->acc = get16(d + 7);
        if (!s->vmax) return nak(seq, E_RANGE, d[0]);
        if (s->en != NO_PIN) h_.out(s->en, false);
        if (!s->moving) s->lastUs = h_.us();
        s->moving = s->target != s->pos;
        ack(seq);
        if (!s->moving) stepDone(*s);
        return;
      }
      case LED: {
        if (n != 6) return nak(seq, E_LEN);
        const uint8_t p = d[0];
        if (p >= pins_ || pin_[p].mode != M_LEDSTRIP) return nak(seq, E_MODE, p);
        if ((uint16_t)d[1] + d[2] > pin_[p].a) return nak(seq, E_RANGE, p);
        for (uint8_t i = 0; i < d[2]; i++) h_.stripSet(p, (uint8_t)(d[1] + i), d[3], d[4], d[5]);
        h_.stripShow(p);  // Interrupts kurz aus – Bytes können verloren gehen, CRC + Wiederholung fangen das
        return ack(seq);
      }
      case READ: {
        if (n != 1) return nak(seq, E_LEN);
        const uint8_t p = d[0];
        if (p >= pins_) return nak(seq, E_PIN, p);
        Pin& x = pin_[p];
        uint8_t b[3] = {p, 0, 0};
        if (x.mode == M_DS18B20) {
          put16(b + 1, (uint16_t)x.temp);
          return send(seq, TEMP, b, 3);
        }
        if (x.mode == M_ADC) x.val = h_.adc(p);
        else if (x.mode == M_IN || x.mode == M_OUT) x.val = x.lvl;
        else if (x.mode != M_PWM && x.mode != M_SERVO) return nak(seq, E_MODE, p);
        put16(b + 1, x.val);
        return send(seq, VAL, b, 3);
      }
      default: return nak(seq, E_CMD);
    }
  }

  /** Einen Pin einrichten; 0 = ok, sonst Err (pin = betroffener Pin). */
  uint8_t configure(uint8_t p, uint8_t m, uint8_t a, uint8_t b, uint8_t& bad) {
    bad = p;
    if (!usable(p) || stepperAux(p)) return E_PIN;
    if (m > M_LEDSTRIP) return E_MODE;
    const uint32_t need = featureOf(m) & ~(uint32_t)F_EVT;  // EVT ist optional (dann nur PONG/READ)
    if ((features_ & need) != need) return E_FEATURE;
    if (pinBit(p_.adcOnly, p) && m != M_ADC && m != M_OFF) return E_MODE;
    if (m == M_ADC && !pinBit(p_.adc, p)) return E_MODE;
    if (m == M_PWM && !pinBit(p_.pwm, p)) return E_MODE;
    Pin& x = pin_[p];
    release(p);
    if (m == M_LEDSTRIP) {
      if (!a || ledsUsed() + a > p_.ledMax) return E_RANGE;
      if (count(M_LEDSTRIP) >= MAX_STRIPS) return E_FULL;
    }
    // Servo-Bibliothek belegt einen Timer: dessen PWM-Pins gehen nicht zusammen mit Servos
    if (m == M_PWM && pinBit(p_.servoKill, p) && count(M_SERVO)) return E_MODE;
    if (m == M_SERVO)
      for (uint8_t q = 0; q < pins_; q++)
        if (pin_[q].mode == M_PWM && pinBit(p_.servoKill, q)) return bad = q, E_MODE;
    x.mode = m;
    x.a = a;
    x.b = b;
    x.t = h_.ms();
    switch (m) {
      case M_IN:
        h_.mode(p, M_IN);
        h_.pullup(p, b & 1);
        x.raw = x.lvl = h_.in(p);
        break;
      case M_OUT:
        h_.out(p, a & 1);  // Pegel zuerst, dann Ausgang – kein kurzer Puls
        h_.mode(p, M_OUT);
        x.lvl = a & 1;
        break;
      case M_PWM:
        h_.mode(p, M_OUT);
        h_.pwm(p, a);
        x.val = a;
        x.lvl = a != 0;
        break;
      case M_ADC: x.val = 0xFFFF; break;  // erster Wert geht sofort raus
      case M_SERVO:
        if (!h_.servoAttach(p)) return x.mode = M_OFF, E_FULL;
        h_.servoWrite(p, a > 180 ? 90 : a);
        x.val = a;
        x.lvl = 1;
        break;
      case M_DS18B20:
        if (!h_.dsBegin(p)) return x.mode = M_OFF, E_FULL;
        x.t = h_.ms() - 60000u;  // gleich messen
        break;
      case M_STEPPER: {
        // DIR/EN: gleiche Prüfung wie jeder Pin (kein Link-Pin, nicht nur-analog) und noch frei
        auto freeOut = [&](uint8_t q) {
          return q != p && usable(q) && !pinBit(p_.adcOnly, q) && pin_[q].mode == M_OFF && !stepperAux(q);
        };
        if (!freeOut(a)) return bad = a, x.mode = M_OFF, E_PIN;
        if (b != NO_PIN && (b == a || !freeOut(b))) return bad = b, x.mode = M_OFF, E_PIN;
        Stepper* s = nullptr;
        for (uint8_t i = 0; i < MAX_STEPPERS && !s; i++)
          if (st[i].step == NO_PIN) s = &st[i];
        if (!s) return x.mode = M_OFF, E_FULL;
        *s = Stepper();
        s->step = p;
        s->dir = a;
        s->en = b;
        h_.out(p, false);
        h_.mode(p, M_OUT);
        h_.mode(a, M_OUT);
        if (b != NO_PIN) {
          h_.out(b, true);  // aus, bis der erste STEP kommt
          h_.mode(b, M_OUT);
        }
        break;
      }
      case M_LEDSTRIP:
        if (!h_.stripBegin(p, a)) return x.mode = M_OFF, E_FULL;
        break;
      default: h_.mode(p, M_OFF); break;
    }
    return E_OK;
  }

  /** Belegung eines Pins lösen (Servo/Stepper freigeben), Hardware-Pegel bleibt. */
  void release(uint8_t p) {
    Pin& x = pin_[p];
    if (x.mode == M_SERVO) h_.servoDetach(p);
    if (x.mode == M_LEDSTRIP) h_.stripEnd(p);
    if (x.mode == M_DS18B20) h_.dsEnd(p);
    if (x.mode == M_STEPPER)
      for (uint8_t i = 0; i < MAX_STEPPERS; i++)
        if (st[i].step == p) st[i] = Stepper();
    x.mode = M_OFF;
    x.lvl = 0;
  }

  bool usable(uint8_t q) const { return q < pins_ && !pinBit(p_.link, q); }
  /** Pin ist DIR oder EN eines Steppers. */
  bool stepperAux(uint8_t q) const {
    for (uint8_t i = 0; i < MAX_STEPPERS; i++)
      if (st[i].step != NO_PIN && (st[i].dir == q || st[i].en == q)) return true;
    return false;
  }

  uint8_t count(uint8_t mode) const {
    uint8_t n = 0;
    for (uint8_t q = 0; q < pins_; q++) n += pin_[q].mode == mode;
    return n;
  }
  uint16_t ledsUsed() const {
    uint16_t n = 0;
    for (uint8_t q = 0; q < pins_; q++)
      if (pin_[q].mode == M_LEDSTRIP) n += pin_[q].a;
    return n;
  }

  void setOut(uint8_t p, Pin& x, bool high) {
    h_.out(p, high);
    x.lvl = high;
  }

  void pollIn(uint8_t p, Pin& x, uint32_t now) {
    const uint8_t r = h_.in(p);
    if (r != x.raw) {
      x.raw = r;
      x.t = now;
      return;
    }
    const uint16_t deb = x.a ? x.a : 20;
    if (r != x.lvl && (uint32_t)(now - x.t) >= deb) {
      x.lvl = r;
      if (st_ == S_RUN) {
        uint8_t b[2] = {p, r};
        push(EVT, b, 2);
      }
    }
  }

  void pollAdc(uint8_t p, Pin& x, uint32_t now) {
    if (st_ != S_RUN || (uint32_t)(now - x.t) < 50) return;  // höchstens 20× je Sekunde
    const uint16_t v = h_.adc(p);
    const uint16_t thr = x.a ? x.a : 4;
    const bool cyc = x.b && (uint32_t)(now - x.t) >= x.b * 1000ul;
    const uint16_t diff = v > x.val ? v - x.val : x.val - v;
    if (x.val != 0xFFFF && diff < thr && !cyc) return;
    x.val = v;
    x.t = now;
    uint8_t b[3] = {p, 0, 0};
    put16(b + 1, v);
    push(VAL, b, 3);
  }

  void pollDs(uint8_t p, Pin& x, uint32_t now) {
    const uint32_t every = (x.a ? x.a : 10) * 1000ul;
    if (!x.dsBusy && (uint32_t)(now - x.t) >= every) {
      h_.dsStart(p);
      x.dsBusy = true;
      x.t = now;
    } else if (x.dsBusy && (uint32_t)(now - x.t) >= 760) {
      x.dsBusy = false;
      int16_t c;
      const int16_t v = h_.dsRead(p, c) ? c : TEMP_ERR;
      x.temp = v;
      if (st_ == S_RUN) {
        uint8_t b[3] = {p, 0, 0};
        put16(b + 1, (uint16_t)v);
        push(TEMP, b, 3);
      }
    }
  }

  Stepper* stepperOf(uint8_t stepPin) {
    for (uint8_t i = 0; i < MAX_STEPPERS; i++)
      if (st[i].step == stepPin) return &st[i];
    return nullptr;
  }

  void stepDone(Stepper& s) {
    uint8_t b[5] = {s.step};
    put32(b + 1, (uint32_t)s.pos);
    push(STEPDONE, b, 5);
  }

  /** Trapez-Rampe: Geschwindigkeit je Schritt anpassen; Bremsweg v²/2a. Puls 2 Aufrufe (HIGH, dann LOW). */
  void runStepper(Stepper& s) {
    if (s.step == NO_PIN || !s.moving) return;
    if (s.pulse) {  // Puls beenden (≥ 1 µs, ein loop()-Durchlauf reicht)
      h_.out(s.step, false);
      s.pulse = false;
      if (s.pos == s.target) {
        s.moving = false;
        s.v = 0;
        stepDone(s);
      }
      return;
    }
    const uint32_t now = h_.us();
    const int32_t left = s.target - s.pos;
    const float vmin = (s.acc && s.vmax > 20) ? 20.f : s.vmax;  // Startgeschwindigkeit, nie über vmax
    if (s.v < vmin) s.v = vmin;
    if ((uint32_t)(now - s.lastUs) < (uint32_t)(1e6f / s.v)) return;
    const float dt = (now - s.lastUs) / 1e6f;
    s.lastUs = now;
    const int32_t dist = left < 0 ? -left : left;
    if (s.acc) {
      const float brake = s.v * s.v / (2.f * s.acc);
      if (brake >= dist) s.v -= s.acc * dt;
      else if (s.v < s.vmax) s.v += s.acc * dt;
      if (s.v > s.vmax) s.v = s.vmax;
      if (s.v < vmin) s.v = vmin;
    }
    h_.out(s.dir, left > 0);
    h_.out(s.step, true);
    s.pulse = true;
    s.pos += left > 0 ? 1 : -1;
  }

  Hal& h_;
  const Profile& p_;
  const uint8_t pins_;  // Pins des Profils, höchstens MAX_PINS
  uint8_t fw_[3];
  uint32_t features_, build_;
  Parser parser_;
  Pin pin_[MAX_PINS];
  State st_ = S_WAIT;
  bool configured_ = false;
  uint32_t lastRx_ = 0;
  uint8_t pushSeq_ = 0;
};

}  // namespace syext
