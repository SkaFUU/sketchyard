// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// HC-SR04 – ultrasonic distance (2–400 cm), type hc_sr04 of the Sketchyard pin table.
//
//   SyHcSr04 dist{TRIG, ECHO};      // Sketchyard writes this line for you
//   float d = dist.cm();             // cm, NAN without a valid value or nothing in range
//
// Without pulseIn(): a 10 µs pulse on TRIG starts a measurement, an interrupt on ECHO notes the
// rising and the falling edge (micros()). The loop keeps running while the sound travels.
// The module runs on 5 V and ECHO gives 5 V: ESP32, ESP8266 and Pico are NOT 5 V tolerant →
// voltage divider on ECHO (e.g. 1 kΩ in series, 2 kΩ to GND), or the 3.3 V version (HC-SR04P, RCWL-1601).
// ECHO must be a pin with interrupt (ESP8266: not GPIO16); the pin table checks this.
#include <SketchyardIO.h>
#include <math.h>
#include "SyHcSr04Echo.h"

class SyHcSr04 : public sy::IoItem {
public:
  static constexpr uint32_t MIN_INTERVAL_MS = 60;  // datasheet: at least 60 ms between measurements (echoes)
  static constexpr uint32_t TIMEOUT_MS = 60;       // no echo pulse within this time = error
  static constexpr float MIN_CM = 2.0f, MAX_CM = 400.0f;

  /** Echo time in µs → distance in cm (sound 343 m/s at 20 °C, there and back); NAN outside 2–400 cm */
  static float toCm(uint32_t us) {
    float cm = us * 0.01715f;
    return cm >= MIN_CM && cm <= MAX_CM ? cm : NAN;
  }

  SyHcSr04(uint8_t trig, uint8_t echo, uint32_t intervalMs = 200)
      : IoItem(trig), trig_(trig), every_(intervalMs < MIN_INTERVAL_MS ? MIN_INTERVAL_MS : intervalMs) {
    e_.pin = echo;
  }

  /** Distance in cm – NAN without a valid value, and when nothing is between 2 and 400 cm */
  float cm() const { return cm_; }
  /** Sensor answers? false until the first echo and after 3 measurements in a row without one */
  bool ok() const { return ok_; }
  /** Measurements in a row without an echo */
  uint8_t errors() const { return fails_; }
  void setInterval(uint32_t ms) { every_ = ms < MIN_INTERVAL_MS ? MIN_INTERVAL_MS : ms; }

#if SY_HA
  void attach(HaSensor& s) {
    ha_ = &s;
    s.setDeviceClass("distance");
    s.setUnit("cm");
    s.setStateClass("measurement");
    s.setPrecision(1);
    s.setAvailability(false);  // "unavailable" until the first valid measurement
  }
#endif

  void begin() override {
    pinMode(trig_, OUTPUT);
    digitalWrite(trig_, LOW);
    pinMode(e_.pin, INPUT);
#if defined(ARDUINO_ARCH_RP2040)
    attachInterruptParam(digitalPinToInterrupt(e_.pin), &sy::echoIsr, CHANGE, &e_);
#else  // ESP32, ESP8266 (and the host test)
    attachInterruptArg(digitalPinToInterrupt(e_.pin), &sy::echoIsr, &e_, CHANGE);
#endif
  }

  void update(uint32_t now) override {
    if (!waiting_) {
      uint32_t wait = fails_ && every_ > RETRY_MS ? RETRY_MS : every_;
      if (started_ && now - at_ < wait) return;
      started_ = true;
      at_ = now;
      noInterrupts();
      e_.done = false;
      e_.high = false;
      interrupts();
      digitalWrite(trig_, HIGH);
      delayMicroseconds(10);
      digitalWrite(trig_, LOW);
      waiting_ = true;
      return;
    }
    if (e_.done) {
      waiting_ = false;
      return good(toCm(e_.width));
    }
    if (now - at_ < TIMEOUT_MS) return;
    waiting_ = false;  // no echo (not connected, no 5 V, ECHO without divider dead) or ECHO stuck high
    bad();
  }

private:
  static constexpr uint8_t FAIL_LIMIT = 3;
  static constexpr uint32_t RETRY_MS = 1000;

  /** Sensor answered: the value may still be NAN (nothing in range) – that is not an error */
  void good(float cm) {
    fails_ = 0;
    ok_ = true;
    cm_ = cm;
#if SY_HA
    if (ha_) {
      bool valid = isfinite(cm);
      if (ha_->isAvailable() != valid) ha_->setAvailability(valid);
      if (valid) ha_->setValue(cm);
    }
#endif
  }
  void bad() {
    if (fails_ < 255) fails_++;
    if (fails_ != FAIL_LIMIT) return;
    ok_ = false;
    cm_ = NAN;
#if SY_HA
    if (ha_) ha_->setAvailability(false);
#endif
  }

  sy::EchoPulse e_;
  uint8_t trig_;
  uint32_t every_, at_ = 0;
  float cm_ = NAN;
  uint8_t fails_ = 0;
  bool ok_ = false, started_ = false, waiting_ = false;
#if SY_HA
  HaSensor* ha_ = nullptr;
#endif
};
