// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// A34: IO-Erweiterungsboard (sy-ext, Nano/Uno/Pro Mini/Mega) als Port-Expander. Kanal = Pin-Nummer des
// Boards (Nano: D2 = 2, A0 = 14; Mega: A0 = 54). Ohne UART – die kommt über sy::ext::Port
// (SketchyardExt.h: SyExtBoard mit SyUart), damit der Host-Test das Board simulieren kann.
//
//   SyExtBoard ext1{sy_uart0, "ext1"};
//   SyRelay  pumpe{SyPin(&ext1, 4)};           // wie am PCF8574: SyOutput/SyRelay/SyInput/SyButton
//   SyPwm    luefter{SyPin(&ext1, 5), true};   // PWM 0..100 % (nur aktiv high)
//   SyAnalog poti{SyPin(&ext1, 14)};          // Rohwert 0..1023
//   SyServo  klappe{SyPin(&ext1, 9), 90};
//   SyDs18   wasser{SyPin(&ext1, 7)};
//   SyStepper achse{SyPin(&ext1, 2), SyPin(&ext1, 3), SyPin(&ext1, 8)};
//   SyStrip  streifen{SyPin(&ext1, 6), 30};
//
// Regeln wie bei sy::Expander: set()/write()/moveTo()/fill() schreiben nur in den Schattenspeicher bzw.
// in die Zeile; der Bus läuft ausschließlich aus loop() (poll → flush → Main.loop). Fällt die Verbindung
// weg, geht das Board nach 2 s selbst in den sicheren Zustand (Ausgänge „aus“, PWM 0, Servo/Stepper/
// Streifen aus); Eingänge behalten hier ihren letzten Stand. Neuer Handshake läuft selbst.
#include <math.h>
#include <stdio.h>
#include "../SketchyardIO.h"
#include "sensor.h"
#include "extmain.h"

namespace sy {

static_assert(Expander::EXT_PWM == ext::M_PWM && Expander::EXT_ADC == ext::M_ADC, "Modi in SketchyardIO.h");

class ExtBoard : public Expander {
public:
  static constexpr uint8_t CH = ext::Main::PINS;  // 72: Mega 70 Pins
  ExtBoard(ext::Port& port, const char* name) : Expander(CH, Big{}), main_(port), name_(name) {
    for (uint8_t i = 0; i < CH; i++) {
      lvl_[i] = 1;
      put_[i] = 0;
      chg_[i] = 0;
    }
  }
  const char* name() const { return name_; }
  /** Protokoll-Seite (Diagnose: info(), timeouts, sessions, failed() …). */
  const ext::Main& link() const { return main_; }

  // --- Expander ---
  void chOutput(uint8_t ch, bool high, bool idleHigh) override {
    if (ch >= CH) return;
    main_.add(ch, ext::M_OUT, (uint8_t)((high ? 1 : 0) | (idleHigh ? 2 : 0)));
    chWrite(ch, high);
  }
  void chInput(uint8_t ch, uint8_t pull) override {
    if (ch >= CH) return;
    main_.add(ch, ext::M_IN, 0, pull == 1 ? 1 : 0);
  }
  void chWrite(uint8_t ch, bool high) override {
    if (ch >= CH) return;
    __atomic_store_n(&lvl_[ch], (uint8_t)(high ? 1 : 0), __ATOMIC_RELAXED);
    __atomic_store_n(&chg_[ch], (uint8_t)1, __ATOMIC_RELEASE);
    markDirty();
  }
  /** Vor der ersten Meldung des Boards: 1 (wie ein offener Eingang mit Pull-up) – kein falscher Tastendruck. */
  bool chRead(uint8_t ch) const override { return main_.seen(ch) ? main_.level(ch) : true; }
  bool chMode(uint8_t ch, uint8_t mode, uint8_t a, uint8_t b) override {
    if (mode == ext::M_SERVO && ch < CH) put_[ch] = a;  // Startwinkel = aktueller Winkel
    return main_.add(ch, mode, a, b);
  }
  void chPut(uint8_t ch, uint8_t v) override {
    if (ch >= CH) return;
    __atomic_store_n(&put_[ch], v, __ATOMIC_RELAXED);
    __atomic_store_n(&chg_[ch], (uint8_t)1, __ATOMIC_RELEASE);
    markDirty();
  }
  uint16_t chValue(uint8_t ch) const override {
    return main_.mode(ch) == ext::M_DS18B20 ? (uint16_t)main_.temp(ch) : main_.value(ch);
  }
  ExtBoard* asExt() override { return this; }

  void start() override { ok_ = false; }
  void poll(uint32_t now) override {
    (void)now;
    flush();
    main_.loop();
    report();
  }

  // --- nur aus loop() (SyStepper/SyStrip rufen das aus update()) ---
  bool step(uint8_t ch, int32_t target, uint16_t v, uint16_t a) { return main_.step(ch, target, v, a); }
  bool led(uint8_t ch, uint8_t start, uint8_t count, uint8_t r, uint8_t g, uint8_t b) {
    return main_.led(ch, start, count, r, g, b);
  }
  int32_t stepPos(uint8_t ch) const { return main_.stepPos(ch); }
  bool stepBusy(uint8_t ch) const { return main_.stepBusy(ch); }

  /** Firmware-Version des Boards „1.0.0“ (leer, bis es einmal online war). */
  const char* firmware() const { return fw_; }
#if SY_HA
  /** Diagnose: Verbindung zum Board (connectivity). */
  void attachOnline(HaBinarySensor& b) {
    haOn_ = &b;
    b.setEntityCategory(HaEntity::Diagnostic);
    b.setDeviceClass("connectivity");
  }
  /** Diagnose: Firmware-Version des Boards. */
  void attachFirmware(HaSensor& s) {
    haFw_ = &s;
    s.setEntityCategory(HaEntity::Diagnostic);
    s.setIcon("mdi:chip");
  }
#endif

protected:
  /** Schattenspeicher → Main (läuft offline auf; Main sendet online bzw. nimmt es in den nächsten Handshake mit). */
  bool writePort() override {
    bool all = true;
    for (uint8_t ch = 0; ch < CH; ch++) {
      // erst zurücksetzen, dann den Wert lesen (wie flush): ein set() dazwischen setzt chg erneut, nichts geht verloren
      // (kein __atomic_exchange: fehlt im ESP8266-Core)
      if (!__atomic_load_n(&chg_[ch], __ATOMIC_ACQUIRE)) continue;
      __atomic_store_n(&chg_[ch], (uint8_t)0, __ATOMIC_RELAXED);
      const uint8_t m = main_.mode(ch);
      if (m == ext::M_OUT) main_.write(ch, __atomic_load_n(&lvl_[ch], __ATOMIC_RELAXED));
      else if (m == ext::M_PWM) main_.write(ch, __atomic_load_n(&put_[ch], __ATOMIC_RELAXED));
      else if (m == ext::M_SERVO && !main_.servo(ch, __atomic_load_n(&put_[ch], __ATOMIC_RELAXED))) {
        __atomic_store_n(&chg_[ch], (uint8_t)1, __ATOMIC_RELAXED);  // Warteschlange voll → nächster Zyklus
        all = false;
      }
    }
    return all;
  }

  ext::Main main_;

private:
  const char* name_;
  char fw_[12] = {0};
#if SY_HA
  HaBinarySensor* haOn_ = nullptr;
  HaSensor* haFw_ = nullptr;
#endif
  uint8_t lvl_[CH], put_[CH], chg_[CH];
  bool said_ = false, failSaid_ = false, protoSaid_ = false;
  uint16_t toSeen_ = 0;

  void note(const char* what) {
    char m[96];
    snprintf(m, sizeof(m), "%s: %s", name_, what);
    ioNoteSend(m);
  }
  /** Zustandswechsel einmal ins Log. */
  void report() {
    const bool on = main_.online();
    if (on && !ok_) {
      const ext::Info& i = main_.info();
      char m[64];
      snprintf(fw_, sizeof(fw_), "%u.%u.%u", i.fw[0], i.fw[1], i.fw[2]);
      snprintf(m, sizeof(m), "online (firmware %s, %u pins)", fw_, i.pins);
      note(m);
#if SY_HA
      if (haFw_) haFw_->setValue(fw_);
#endif
      said_ = failSaid_ = false;
      // Board hat neu konfiguriert: Servos stehen auf dem Startwinkel → aktuellen Winkel nachschicken
      // (OUT/PWM nimmt Main als Startwert in den Handshake mit)
      bool any = false;
      for (uint8_t ch = 0; ch < CH; ch++)
        if (main_.mode(ch) == ext::M_SERVO) {
          __atomic_store_n(&chg_[ch], (uint8_t)1, __ATOMIC_RELAXED);
          any = true;
        }
      if (any) markDirty();
    }
    ok_ = on;
#if SY_HA
    if (haOn_) haOn_->setState(on);  // sendet nur bei Wechsel (und einmal am Anfang)
#endif
    if (!on && !said_ && main_.timeouts != toSeen_) {
      said_ = true;
      note("no answer - wiring TX/RX/GND, baud, sy-ext firmware flashed?");
    }
    toSeen_ = main_.timeouts;
    if (main_.protoTooNew() != protoSaid_) {
      protoSaid_ = main_.protoTooNew();
      if (protoSaid_) note("firmware speaks a newer protocol - update Sketchyard");
    }
    if (main_.failed() && !failSaid_) {
      failSaid_ = true;
      char m[80];
      if (main_.missing()) {
        uint32_t f = main_.missing();
        snprintf(m, sizeof(m), "firmware lacks %s - no pins set, flash the current sy-ext", ext::featureName(f & (~f + 1)));
      } else {
        snprintf(m, sizeof(m), "pin %u rejected (error %u) - no pins set", main_.lastErrPin, main_.lastErr);
      }
      note(m);
    }
    if (!main_.failed()) failSaid_ = false;
  }
};

}  // namespace sy

/** Servo (0..180°) an einem Pin des Erweiterungsboards. Sicherer Zustand: keine Impulse. */
class SyServo : public sy::IoItem {
public:
  SyServo(SyPin pin, uint8_t startDeg = 90) : IoItem(pin), deg_(startDeg > 180 ? 180 : startDeg) { link(); }
  void write(uint8_t deg) {
    if (deg > 180) deg = 180;
    deg_ = deg;
    if (begun_ && ex_) ex_->chPut(pin_, deg);
#if SY_HA
    if (num_) num_->setState(deg_);
#endif
  }
  void set(float deg) { write(deg < 0 ? 0 : deg > 180 ? 180 : (uint8_t)(deg + 0.5f)); }
  uint8_t value() const { return deg_; }
  operator uint8_t() const { return deg_; }
#if SY_HA
  /** HA-Zahl 0..180 °. */
  void attach(HaNumber& n) {
    num_ = &n;
    n.setMin(0);
    n.setMax(180);
    n.setStep(1);
    n.setUnit("\xC2\xB0");
    n.onCommand(&SyServo::numCmd);
  }
#endif
  void begin() override {
    if (ex_) ex_->chMode(pin_, sy::ext::M_SERVO, deg_, 0);
    begun_ = true;
#if SY_HA
    if (num_) num_->setCurrentState(deg_);
#endif
  }

private:
  uint8_t deg_;
  bool begun_ = false;
  SyServo* nextS_ = nullptr;
  void link() {
    nextS_ = first();
    first() = this;
  }
  static SyServo*& first() {
    static SyServo* f = nullptr;
    return f;
  }
#if SY_HA
  HaNumber* num_ = nullptr;
  static void numCmd(float v, HaNumber* s) {
    for (SyServo* p = first(); p; p = p->nextS_)
      if (p->num_ == s) {
        p->set(v);
        s->setState(p->deg_);
        return;
      }
  }
#endif
};

/** DS18B20 an einem Pin des Erweiterungsboards (ein Fühler je Pin). Das Board misst alle intervalMs;
 *  Werte wie bei den übrigen Sensoren: temperature(), ok(), attachT(). */
class SyDs18 : public SySensor {
public:
  SyDs18(SyPin pin, uint32_t intervalMs = 10000) : SySensor(pin.n, intervalMs < 1000 ? 1000 : intervalMs), boardMs_(intervalMs) {
    ex_ = pin.ex;
  }
  void begin() override {
    uint32_t s = boardMs_ / 1000;
    if (s < 1) s = 1;
    if (s > 255) s = 255;
    if (ex_) ex_->chMode(pin_, sy::ext::M_DS18B20, (uint8_t)s, 0);
    at_ = millis();
  }

protected:
  /** Erster Wert kommt erst nach Handshake + Messung: bis WAIT_MS „läuft noch“, danach Fehler. */
  static constexpr uint32_t WAIT_MS = 15000;
  int8_t measure(uint32_t now, bool) override {
    if (!ex_) return -1;
    if (had_ && !ex_->online()) return -1;  // Board weg: kein alter Wert (nach 3 Fehlversuchen „nicht verfügbar“)
    const int16_t t = (int16_t)ex_->chValue(pin_);
    if (t == sy::ext::TEMP_ERR) return had_ || now - at_ >= WAIT_MS ? -1 : 0;
    had_ = true;
    return got(t / 100.0f);
  }

private:
  uint32_t boardMs_, at_ = 0;
  bool had_ = false;
};

/** Schrittmotor (STEP/DIR/EN) am Erweiterungsboard; Rampe und Takt macht das Board. EN optional.
 *  moveTo() merkt das Ziel vor, gesendet wird im nächsten loop(). Sicherer Zustand: stopp, EN aus. */
class SyStepper : public sy::IoItem {
public:
  static constexpr uint8_t NO_PIN = 255;
  SyStepper(SyPin step, SyPin dir, SyPin en = SyPin(NO_PIN), uint16_t speed = 400, uint16_t accel = 800)
      : IoItem(step), dir_(dir.n), en_(en.n), v_(speed), a_(accel) {
    // DIR/EN müssen am selben Board liegen (prüft auch die App)
    if (dir.ex != step.ex || (en.n != NO_PIN && en.ex != step.ex)) ex_ = nullptr;
    link();
  }
  void setSpeed(uint16_t stepsPerS) { v_ = stepsPerS; }
  void setAccel(uint16_t stepsPerS2) { a_ = stepsPerS2; }
  /** Fährt auf die absolute Position (Schritte). */
  void moveTo(int32_t target) {
    target_ = target;
    __atomic_store_n(&req_, (uint8_t)1, __ATOMIC_RELEASE);
#if SY_HA
    if (num_) num_->setState((float)target);
#endif
  }
  void move(int32_t delta) { moveTo(target_ + delta); }
  int32_t target() const { return target_; }
  /** Position nach der letzten fertigen Fahrt (STEPDONE). */
  int32_t position() const { return ext() ? ext()->stepPos(pin_) : 0; }
  bool busy() const { return __atomic_load_n(&req_, __ATOMIC_ACQUIRE) || (ext() && ext()->stepBusy(pin_)); }
#if SY_HA
  /** HA-Zahl = Zielposition in Schritten. */
  void attach(HaNumber& n, float minPos = -100000, float maxPos = 100000) {
    num_ = &n;
    n.setMin(minPos);
    n.setMax(maxPos);
    n.setStep(1);
    n.onCommand(&SyStepper::numCmd);
  }
#endif
  void begin() override {
    if (ex_) ex_->chMode(pin_, sy::ext::M_STEPPER, dir_, en_);
#if SY_HA
    if (num_) num_->setCurrentState((float)target_);
#endif
  }
  void update(uint32_t) override {
    if (!__atomic_load_n(&req_, __ATOMIC_ACQUIRE) || !ext()) return;
    if (!ext()->online()) return;  // nach dem Handshake senden (Main verwirft Befehle für inaktive Pins)
    if (ext()->step(pin_, target_, v_, a_)) __atomic_store_n(&req_, (uint8_t)0, __ATOMIC_RELEASE);
  }

private:
  uint8_t dir_, en_;
  uint16_t v_, a_;
  int32_t target_ = 0;
  uint8_t req_ = 0;
  SyStepper* nextS_ = nullptr;
  sy::ExtBoard* ext() const { return ex_ ? ex_->asExt() : nullptr; }
  void link() {
    nextS_ = first();
    first() = this;
  }
  static SyStepper*& first() {
    static SyStepper* f = nullptr;
    return f;
  }
#if SY_HA
  HaNumber* num_ = nullptr;
  static void numCmd(float v, HaNumber* s) {
    for (SyStepper* p = first(); p; p = p->nextS_)
      if (p->num_ == s) {
        p->moveTo((int32_t)lroundf(v));
        return;
      }
  }
#endif
};

/** WS2812-Streifen (bis 255 LEDs, Board-Grenze: Nano 100) am Erweiterungsboard. Sicherer Zustand: aus.
 *  fill()/off() merken die Farbe vor (die jüngste gewinnt), gesendet wird im nächsten loop(). */
class SyStrip : public sy::IoItem {
public:
  SyStrip(SyPin pin, uint8_t count) : IoItem(pin), n_(count) { link(); }
  uint8_t count() const { return n_; }
  void fill(uint8_t r, uint8_t g, uint8_t b) {
    __atomic_store_n(&rgb_, (uint32_t)r << 16 | (uint32_t)g << 8 | b, __ATOMIC_RELAXED);
    __atomic_store_n(&req_, (uint8_t)1, __ATOMIC_RELEASE);
  }
  void off() { fill(0, 0, 0); }
  bool isOn() const { return __atomic_load_n(&rgb_, __ATOMIC_RELAXED) != 0; }
  /** Bereich direkt setzen – nur aus loop(); false = Warteschlange voll oder offline. */
  bool setRange(uint8_t start, uint8_t cnt, uint8_t r, uint8_t g, uint8_t b) {
    sy::ExtBoard* e = ex_ ? ex_->asExt() : nullptr;
    return e && e->online() && e->led(pin_, start, cnt, r, g, b);
  }
#if SY_HA
  /** HA-Licht mit Helligkeit und Farbe (HaLight mit Brightness|Rgb anlegen). */
  void attach(HaLight& l) {
    light_ = &l;
    l.onStateCommand(&SyStrip::lightState);
    l.onBrightnessCommand(&SyStrip::lightBri);
    l.onRGBColorCommand(&SyStrip::lightRgb);
  }
#endif
  void begin() override {
    if (ex_) ex_->chMode(pin_, sy::ext::M_LEDSTRIP, n_, 0);
#if SY_HA
    if (light_) light_->setCurrentState(false);
#endif
  }
  void update(uint32_t) override {
    sy::ExtBoard* e = ex_ ? ex_->asExt() : nullptr;
    if (!e || !e->online()) {
      // nach einem neuen Handshake ist der Streifen aus: letzte Farbe wieder senden
      if (sent_) __atomic_store_n(&req_, (uint8_t)1, __ATOMIC_RELAXED);
      sent_ = false;
      return;
    }
    if (!__atomic_load_n(&req_, __ATOMIC_ACQUIRE)) return;
    __atomic_store_n(&req_, (uint8_t)0, __ATOMIC_RELAXED);
    const uint32_t c = __atomic_load_n(&rgb_, __ATOMIC_RELAXED);
    if (e->led(pin_, 0, n_, (uint8_t)(c >> 16), (uint8_t)(c >> 8), (uint8_t)c)) sent_ = true;
    else __atomic_store_n(&req_, (uint8_t)1, __ATOMIC_RELAXED);
  }

private:
  uint8_t n_;
  uint32_t rgb_ = 0;
  uint8_t req_ = 0;
  bool sent_ = false;
  SyStrip* nextS_ = nullptr;
  void link() {
    nextS_ = first();
    first() = this;
  }
  static SyStrip*& first() {
    static SyStrip* f = nullptr;
    return f;
  }
#if SY_HA
  HaLight* light_ = nullptr;
  uint8_t bri_ = 255;
  uint8_t col_[3] = {255, 255, 255};
  bool on_ = false;
  static SyStrip* find(HaLight* s) {
    for (SyStrip* p = first(); p; p = p->nextS_)
      if (p->light_ == s) return p;
    return nullptr;
  }
  void apply() {
    if (!on_) return off();
    fill((uint8_t)(col_[0] * bri_ / 255), (uint8_t)(col_[1] * bri_ / 255), (uint8_t)(col_[2] * bri_ / 255));
  }
  static void lightState(bool on, HaLight* s) {
    if (SyStrip* p = find(s)) {
      p->on_ = on;
      p->apply();
      s->setState(on);
    }
  }
  static void lightBri(uint8_t b, HaLight* s) {
    if (SyStrip* p = find(s)) {
      p->bri_ = b;
      p->on_ = b > 0;
      p->apply();
      s->setBrightness(b);
      s->setState(p->on_);
    }
  }
  static void lightRgb(HaRgb c, HaLight* s) {
    if (SyStrip* p = find(s)) {
      p->col_[0] = c.r;
      p->col_[1] = c.g;
      p->col_[2] = c.b;
      p->on_ = true;
      p->apply();
      s->setRGBColor(c);
      s->setState(true);
    }
  }
#endif
};
