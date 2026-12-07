// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// BMP180 (also GY-68) – temperature and air pressure over I2C (address 0x77), type bmp180 of the
// Sketchyard pin table. No extra library: registers and the formula come from the Bosch datasheet.
//
//   SyBMP180 baro{Wire, SDA, SCL, 0x77};   // in the pin table Sketchyard writes this line for you
//   float t = baro.t();                     // °C, NAN without a valid value
//   float p = baro.p();                     // hPa (at the sensor, not reduced to sea level)
//
// The measurement runs as a small state machine without delay(): start temperature, come back
// after 5 ms, start pressure, come back after 8 ms. The loop keeps running in between.
#include <SketchyardIO.h>
#include <Wire.h>
#include <math.h>
#include <sy/i2c.h>

class SyBMP180 : public sy::IoItem {
public:
  static constexpr uint8_t VALUES = 2;
  static constexpr uint32_t MIN_INTERVAL_MS = 100;
  static constexpr uint8_t OSS = 1;  // oversampling 1: 2 samples, 7.5 ms, ±0.05 hPa noise

  /** Calibration from the EEPROM 0xAA..0xBF (datasheet names). */
  struct Cal {
    int16_t ac1, ac2, ac3;
    uint16_t ac4, ac5, ac6;
    int16_t b1, b2, mb, mc, md;
  };

  /**
   * Datasheet formula (integer, works on AVR as well): ut/up raw values → t in °C, p in hPa.
   * Datasheet example (oss 0): ut 27898, up 23843 → 15.0 °C, 699.64 hPa.
   */
  static void compute(const Cal& c, int32_t ut, int32_t up, uint8_t oss, float& t, float& p) {
    int32_t x1 = ((ut - (int32_t)c.ac6) * (int32_t)c.ac5) >> 15;
    if (x1 + c.md == 0) {
      t = p = NAN;
      return;
    }
    int32_t x2 = ((int32_t)c.mc * 2048) / (x1 + c.md);
    int32_t b5 = x1 + x2;
    t = ((b5 + 8) >> 4) / 10.0f;
    int32_t b6 = b5 - 4000;
    x1 = ((int32_t)c.b2 * ((b6 * b6) >> 12)) >> 11;
    x2 = ((int32_t)c.ac2 * b6) >> 11;
    int32_t x3 = x1 + x2;
    int32_t b3 = ((((int32_t)c.ac1 * 4 + x3) << oss) + 2) / 4;
    x1 = ((int32_t)c.ac3 * b6) >> 13;
    x2 = ((int32_t)c.b1 * ((b6 * b6) >> 12)) >> 16;
    x3 = ((x1 + x2) + 2) >> 2;
    uint32_t b4 = ((uint32_t)c.ac4 * (uint32_t)(x3 + 32768)) >> 15;
    uint32_t b7 = ((uint32_t)up - b3) * (uint32_t)(50000UL >> oss);
    if (b4 == 0) {
      p = NAN;
      return;
    }
    int32_t pa = b7 < 0x80000000UL ? (int32_t)((b7 * 2) / b4) : (int32_t)((b7 / b4) * 2);
    x1 = (pa >> 8) * (pa >> 8);
    x1 = (x1 * 3038) >> 16;
    x2 = (-7357 * pa) >> 16;
    pa = pa + ((x1 + x2 + 3791) >> 4);
    p = pa / 100.0f;
  }

  SyBMP180(TwoWire& w, uint8_t sda, uint8_t scl, uint8_t addr = 0x77, uint32_t intervalMs = 10000)
      : IoItem(sda), w_(w), sda_(sda), scl_(scl), addr_(addr), every_(intervalMs < MIN_INTERVAL_MS ? MIN_INTERVAL_MS : intervalMs) {
    for (float& x : v_) x = NAN;
  }

  /** Temperature in °C – NAN without a valid value */
  float t() const { return v_[0]; }
  /** Air pressure at the sensor in hPa – NAN without a valid value */
  float p() const { return v_[1]; }
  /** Last measurement valid? false until the first one and after 3 errors in a row */
  bool ok() const { return ok_; }
  /** Errors in a row */
  uint8_t errors() const { return fails_; }
  uint8_t address() const { return addr_; }
  void setInterval(uint32_t ms) { every_ = ms < MIN_INTERVAL_MS ? MIN_INTERVAL_MS : ms; }

#if SY_HA
  void attachT(HaSensor& s) { prep(0, s, "temperature", "°C", 1); }
  void attachP(HaSensor& s) { prep(1, s, "atmospheric_pressure", "hPa", 1); }
#endif

  void begin() override {}  // the bus starts at the first measurement, like the built-in I2C sensors

  void update(uint32_t now) override {
    switch (step_) {
      case Step::Idle: {
        uint32_t wait = fails_ && every_ > RETRY_MS ? RETRY_MS : every_;
        if (started_ && now - at_ < wait) return;
        started_ = true;
        at_ = now;
        sy::i2cBegin(w_, sda_, scl_);
        if (!sy::i2cPing(w_, addr_)) {
          up_ = false;  // not connected (or gone): read the calibration again when it answers
          return bad();
        }
        if (!up_) up_ = setup();
        if (!up_ || !writeReg8(REG_CTRL, CMD_TEMP)) return fail();
        step_ = Step::Temp;
        t0_ = now;
        return;
      }
      case Step::Temp: {
        if (now - t0_ < TEMP_MS) return;
        uint8_t b[2];
        if (!readRegs(REG_OUT, b, 2) || !writeReg8(REG_CTRL, (uint8_t)(CMD_PRES + (OSS << 6)))) return fail();
        ut_ = (int32_t)b[0] << 8 | b[1];
        step_ = Step::Pres;
        t0_ = now;
        return;
      }
      case Step::Pres: {
        if (now - t0_ < PRES_MS) return;
        uint8_t b[3];
        if (!readRegs(REG_OUT, b, 3)) return fail();
        int32_t up = (((int32_t)b[0] << 16) | ((int32_t)b[1] << 8) | b[2]) >> (8 - OSS);
        float v[VALUES];
        compute(cal_, ut_, up, OSS, v[0], v[1]);
        step_ = Step::Idle;
        // plausible range from the datasheet; anything else is a bus error, not weather
        if (v[0] >= -40.0f && v[0] <= 85.0f && v[1] >= 300.0f && v[1] <= 1100.0f) return good(v);
        return fail();
      }
    }
  }

private:
  static constexpr uint8_t REG_CAL = 0xAA, REG_ID = 0xD0, REG_CTRL = 0xF4, REG_OUT = 0xF6;
  static constexpr uint8_t CHIP_ID = 0x55, CMD_TEMP = 0x2E, CMD_PRES = 0x34;
  static constexpr uint32_t TEMP_MS = 5, PRES_MS = 8;  // datasheet max. 4.5 ms / 7.5 ms (oss 1)

  /** Check the chip and read the calibration once (again after the sensor was gone). */
  bool setup() {
    uint8_t id, b[22];
    if (!readRegs(REG_ID, &id, 1) || id != CHIP_ID) return false;
    if (!readRegs(REG_CAL, b, 22)) return false;
    auto s = [&](uint8_t i) { return (int16_t)((uint16_t)b[i] << 8 | b[i + 1]); };
    auto u = [&](uint8_t i) { return (uint16_t)((uint16_t)b[i] << 8 | b[i + 1]); };
    cal_ = {s(0), s(2), s(4), u(6), u(8), u(10), s(12), s(14), s(16), s(18), s(20)};
    // all 0x0000 or all 0xFFFF = EEPROM not readable (bus or wrong chip)
    uint8_t zeros = 0, ones = 0;
    for (uint8_t i = 0; i < 22; i += 2) {
      if (u(i) == 0) zeros++;
      if (u(i) == 0xFFFF) ones++;
    }
    return zeros < 11 && ones < 11;
  }

  // ---------- I2C helpers ----------
  bool writeReg8(uint8_t reg, uint8_t val) {
    w_.beginTransmission(addr_);
    w_.write(reg);
    w_.write(val);
    return w_.endTransmission() == 0;
  }
  bool readRegs(uint8_t reg, uint8_t* buf, uint8_t len) {
    w_.beginTransmission(addr_);
    w_.write(reg);
    if (w_.endTransmission(false) != 0) return false;
    if (w_.requestFrom(addr_, len) != len) return false;
    for (uint8_t i = 0; i < len; i++) buf[i] = (uint8_t)w_.read();
    return true;
  }

  // ---------- Bookkeeping ----------
  enum class Step : uint8_t { Idle, Temp, Pres };
  static constexpr uint8_t FAIL_LIMIT = 3;
  static constexpr uint32_t RETRY_MS = 2500;

  void fail() {
    step_ = Step::Idle;
    up_ = false;
    bad();
  }
  void good(const float* v) {
    fails_ = 0;
    ok_ = true;
    for (uint8_t i = 0; i < VALUES; i++) {
      v_[i] = v[i];
#if SY_HA
      if (ha_[i]) {
        if (!ha_[i]->isAvailable()) ha_[i]->setAvailability(true);
        ha_[i]->setValue(v[i]);
      }
#endif
    }
  }
  void bad() {
    if (fails_ < 255) fails_++;
    if (fails_ != FAIL_LIMIT) return;
    ok_ = false;
    for (uint8_t i = 0; i < VALUES; i++) {
      v_[i] = NAN;
#if SY_HA
      if (ha_[i]) ha_[i]->setAvailability(false);
#endif
    }
  }

  TwoWire& w_;
  uint8_t sda_, scl_, addr_;
  uint32_t every_, at_ = 0, t0_ = 0;
  int32_t ut_ = 0;
  Cal cal_ = {};
  float v_[VALUES];
  Step step_ = Step::Idle;
  uint8_t fails_ = 0;
  bool ok_ = false, up_ = false, started_ = false;
#if SY_HA
  HaSensor* ha_[VALUES] = {};
  void prep(uint8_t i, HaSensor& s, const char* cls, const char* unit, int8_t decimals) {
    ha_[i] = &s;
    s.setDeviceClass(cls);
    s.setUnit(unit);
    s.setStateClass("measurement");
    s.setPrecision(decimals);
    s.setAvailability(false);  // "unavailable" until the first valid measurement
  }
#endif
};
