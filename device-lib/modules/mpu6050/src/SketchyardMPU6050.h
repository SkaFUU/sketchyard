// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// MPU-6050 (also GY-521) – acceleration, rotation and chip temperature over I2C (0x68, 0x69 with AD0
// high), type mpu6050 of the Sketchyard pin table. No extra library: registers from the InvenSense
// register map (RM-MPU-6000A).
//
//   SyMPU6050 imu{Wire, SDA, SCL, 0x68};   // Sketchyard writes this line for you
//   float z = imu.az();                     // g, NAN without a valid value
//   float r = imu.gx();                     // °/s
//
// Range ±2 g and ±250 °/s, low-pass filter 44 Hz. One measurement = one read of 14 bytes, no waiting.
// The chip sleeps after power-up: it is woken on the first measurement and again whenever it was reset.
// t() is the chip temperature (a few degrees above the air), not a room thermometer.
#include <SketchyardIO.h>
#include <Wire.h>
#include <math.h>
#include <sy/i2c.h>

class SyMPU6050 : public sy::IoItem {
public:
  static constexpr uint8_t VALUES = 7;  // ax ay az gx gy gz t
  static constexpr uint32_t MIN_INTERVAL_MS = 20;

  /** Raw values (registers 0x3B..0x48, big endian) → g, °/s, °C at ±2 g / ±250 °/s */
  static float accel(int16_t raw) { return raw / 16384.0f; }
  static float gyro(int16_t raw) { return raw / 131.0f; }
  static float temp(int16_t raw) { return raw / 340.0f + 36.53f; }

  SyMPU6050(TwoWire& w, uint8_t sda, uint8_t scl, uint8_t addr = 0x68, uint32_t intervalMs = 1000)
      : IoItem(sda), w_(w), sda_(sda), scl_(scl), addr_(addr), every_(intervalMs < MIN_INTERVAL_MS ? MIN_INTERVAL_MS : intervalMs) {
    for (float& x : v_) x = NAN;
  }

  /** Acceleration in g (1 g = gravity; lying flat: az ≈ 1) – NAN without a valid value */
  float ax() const { return v_[0]; }
  float ay() const { return v_[1]; }
  float az() const { return v_[2]; }
  /** Rotation in °/s – NAN without a valid value */
  float gx() const { return v_[3]; }
  float gy() const { return v_[4]; }
  float gz() const { return v_[5]; }
  /** Chip temperature in °C – NAN without a valid value */
  float t() const { return v_[6]; }
  /** Last measurement valid? false until the first one and after 3 errors in a row */
  bool ok() const { return ok_; }
  /** Errors in a row */
  uint8_t errors() const { return fails_; }
  uint8_t address() const { return addr_; }
  void setInterval(uint32_t ms) { every_ = ms < MIN_INTERVAL_MS ? MIN_INTERVAL_MS : ms; }

#if SY_HA
  void attachAx(HaSensor& s) { prep(0, s, nullptr, "g", 2); }
  void attachAy(HaSensor& s) { prep(1, s, nullptr, "g", 2); }
  void attachAz(HaSensor& s) { prep(2, s, nullptr, "g", 2); }
  void attachGx(HaSensor& s) { prep(3, s, nullptr, "°/s", 1); }
  void attachGy(HaSensor& s) { prep(4, s, nullptr, "°/s", 1); }
  void attachGz(HaSensor& s) { prep(5, s, nullptr, "°/s", 1); }
  void attachT(HaSensor& s) { prep(6, s, "temperature", "°C", 1); }
#endif

  void begin() override {}  // the bus starts at the first measurement, like the built-in I2C sensors

  void update(uint32_t now) override {
    uint32_t wait = fails_ && every_ > RETRY_MS ? RETRY_MS : every_;
    if (started_ && now - at_ < wait) return;
    started_ = true;
    at_ = now;
    sy::i2cBegin(w_, sda_, scl_);
    if (!sy::i2cPing(w_, addr_)) {
      up_ = false;
      return bad();
    }
    uint8_t pm;
    if (up_ && (!readRegs(REG_PWR, &pm, 1) || (pm & SLEEP))) up_ = false;  // reset (power dip): wake again
    if (!up_ && !(up_ = setup())) return bad();
    uint8_t b[14];
    if (!readRegs(REG_DATA, b, 14)) {
      up_ = false;
      return bad();
    }
    auto s = [&](uint8_t i) { return (int16_t)((uint16_t)b[i] << 8 | b[i + 1]); };
    // all bytes 0xFF = SDA stuck high (bus problem, not a measurement)
    uint8_t ff = 0;
    for (uint8_t x : b) ff += x == 0xFF;
    if (ff == 14) return bad();
    float v[VALUES] = {accel(s(0)), accel(s(2)), accel(s(4)), gyro(s(8)), gyro(s(10)), gyro(s(12)), temp(s(6))};
    if (!(v[6] >= -40.0f && v[6] <= 85.0f)) return bad();
    good(v);
  }

private:
  static constexpr uint8_t REG_CONFIG = 0x1A, REG_GYRO = 0x1B, REG_ACCEL = 0x1C, REG_DATA = 0x3B, REG_PWR = 0x6B, REG_WHO = 0x75;
  static constexpr uint8_t SLEEP = 0x40;

  /** Wake up (clock from the X gyro), filter 44 Hz, ±250 °/s, ±2 g; read back to be sure. */
  bool setup() {
    uint8_t who;
    if (!readRegs(REG_WHO, &who, 1) || who == 0x00 || who == 0xFF) return false;  // clones answer 0x68, 0x70, 0x72 …
    if (!writeReg8(REG_PWR, 0x01) || !writeReg8(REG_CONFIG, 0x03) || !writeReg8(REG_GYRO, 0x00) || !writeReg8(REG_ACCEL, 0x00)) return false;
    uint8_t pm;
    return readRegs(REG_PWR, &pm, 1) && !(pm & SLEEP);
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
  static constexpr uint8_t FAIL_LIMIT = 3;
  static constexpr uint32_t RETRY_MS = 2500;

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
  uint32_t every_, at_ = 0;
  float v_[VALUES];
  uint8_t fails_ = 0;
  bool ok_ = false, up_ = false, started_ = false;
#if SY_HA
  HaSensor* ha_[VALUES] = {};
  void prep(uint8_t i, HaSensor& s, const char* cls, const char* unit, int8_t decimals) {
    ha_[i] = &s;
    if (cls) s.setDeviceClass(cls);
    s.setUnit(unit);
    s.setStateClass("measurement");
    s.setPrecision(decimals);
    s.setAvailability(false);  // "unavailable" until the first valid measurement
  }
#endif
};
