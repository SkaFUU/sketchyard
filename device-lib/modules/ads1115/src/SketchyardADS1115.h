// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// ADS1115 – 4-channel 16-bit analog input over I2C (0x48–0x4B), type ads1115 of the Sketchyard pin table.
// One row = one chip with four values a0()..a3() in volts (single-ended, input against GND).
// No extra library: registers from the TI datasheet (SBAS444).
//
//   SyADS1115 adc{Wire, SDA, SCL, 0x48, SyAdsGain::FS4096};   // Sketchyard writes this line for you
//   float v = adc.a0();                                        // volts, NAN without a valid value
//
// Measures channel by channel as a small state machine without delay(): start a single conversion
// (128 samples/s), come back after 9 ms, read it, start the next channel. The loop keeps running.
// The gain sets the measuring range (full scale). The input must never go above VDD + 0.3 V,
// whatever the range says.
#include <SketchyardIO.h>
#include <Wire.h>
#include <math.h>
#include <sy/i2c.h>

/** Measuring range (full scale) – bits PGA of the config register */
enum class SyAdsGain : uint8_t { FS6144 = 0, FS4096 = 1, FS2048 = 2, FS1024 = 3 };

class SyADS1115 : public sy::IoItem {
public:
  static constexpr uint8_t VALUES = 4;
  static constexpr uint32_t MIN_INTERVAL_MS = 100;

  /** Full scale in volts for a gain */
  static float fullScale(SyAdsGain g) {
    switch (g) {
      case SyAdsGain::FS6144: return 6.144f;
      case SyAdsGain::FS2048: return 2.048f;
      case SyAdsGain::FS1024: return 1.024f;
      default: return 4.096f;
    }
  }
  /** Config word: start a single conversion of channel ch (AIN ch against GND), 128 SPS, comparator off */
  static uint16_t configFor(uint8_t ch, SyAdsGain g) {
    return (uint16_t)(0x8000u | (uint16_t)(0x4 + (ch & 3)) << 12 | (uint16_t)g << 9 | 0x0100u | 0x0080u | 0x0003u);
  }
  /** Raw value → volts; NAN at the end of the range (input over the range: the value would be wrong) */
  static float toVolts(int16_t raw, SyAdsGain g) {
    if (raw >= 32767 || raw <= -32768) return NAN;
    return raw * fullScale(g) / 32768.0f;
  }

  SyADS1115(TwoWire& w, uint8_t sda, uint8_t scl, uint8_t addr = 0x48, SyAdsGain gain = SyAdsGain::FS4096, uint32_t intervalMs = 1000)
      : IoItem(sda), w_(w), sda_(sda), scl_(scl), addr_(addr), gain_(gain), every_(intervalMs < MIN_INTERVAL_MS ? MIN_INTERVAL_MS : intervalMs) {
    for (float& x : v_) x = NAN;
  }

  /** Voltage at AIN0..AIN3 in V – NAN without a valid value or when the input is over the range */
  float a0() const { return v_[0]; }
  float a1() const { return v_[1]; }
  float a2() const { return v_[2]; }
  float a3() const { return v_[3]; }
  float channel(uint8_t ch) const { return ch < VALUES ? v_[ch] : NAN; }
  /** Chip answers and the last round was read? false until the first round and after 3 errors in a row */
  bool ok() const { return ok_; }
  /** Errors in a row */
  uint8_t errors() const { return fails_; }
  uint8_t address() const { return addr_; }
  void setInterval(uint32_t ms) { every_ = ms < MIN_INTERVAL_MS ? MIN_INTERVAL_MS : ms; }

#if SY_HA
  void attachA0(HaSensor& s) { prep(0, s); }
  void attachA1(HaSensor& s) { prep(1, s); }
  void attachA2(HaSensor& s) { prep(2, s); }
  void attachA3(HaSensor& s) { prep(3, s); }
#endif

  void begin() override {}  // the bus starts at the first measurement, like the built-in I2C sensors

  void update(uint32_t now) override {
    if (ch_ == IDLE) {
      uint32_t wait = fails_ && every_ > RETRY_MS ? RETRY_MS : every_;
      if (started_ && now - at_ < wait) return;
      started_ = true;
      at_ = now;
      sy::i2cBegin(w_, sda_, scl_);
      if (!sy::i2cPing(w_, addr_)) return bad();
      if (!startConversion(0)) return fail();
      ch_ = 0;
      t0_ = now;
      return;
    }
    if (now - t0_ < CONV_MS) return;
    uint16_t cfg;
    if (!readReg16(REG_CONFIG, cfg)) return fail();
    if (!(cfg & 0x8000u)) {  // still converting (slow clock): wait a little more, but not forever
      if (now - t0_ < CONV_MS * 3) return;
      return fail();
    }
    uint16_t raw;
    if (!readReg16(REG_CONV, raw)) return fail();
    got_[ch_] = toVolts((int16_t)raw, gain_);
    if (ch_ + 1 < VALUES) {
      if (!startConversion((uint8_t)(ch_ + 1))) return fail();
      ch_++;
      t0_ = now;
      return;
    }
    ch_ = IDLE;
    good();
  }

private:
  static constexpr uint8_t REG_CONV = 0x00, REG_CONFIG = 0x01, IDLE = 0xFF;
  static constexpr uint32_t CONV_MS = 9;  // 128 SPS = 7.8 ms, plus the internal clock tolerance

  bool startConversion(uint8_t ch) {
    uint16_t c = configFor(ch, gain_);
    w_.beginTransmission(addr_);
    w_.write(REG_CONFIG);
    w_.write((uint8_t)(c >> 8));
    w_.write((uint8_t)c);
    return w_.endTransmission() == 0;
  }
  bool readReg16(uint8_t reg, uint16_t& out) {
    w_.beginTransmission(addr_);
    w_.write(reg);
    if (w_.endTransmission(false) != 0) return false;
    if (w_.requestFrom(addr_, (uint8_t)2) != 2) return false;
    uint8_t hi = (uint8_t)w_.read();
    out = (uint16_t)(hi << 8 | (uint8_t)w_.read());
    return true;
  }

  // ---------- Bookkeeping ----------
  static constexpr uint8_t FAIL_LIMIT = 3;
  static constexpr uint32_t RETRY_MS = 2500;

  void fail() {
    ch_ = IDLE;
    bad();
  }
  /** Round complete: each channel for itself (one input over the range does not hide the others) */
  void good() {
    fails_ = 0;
    ok_ = true;
    for (uint8_t i = 0; i < VALUES; i++) {
      v_[i] = got_[i];
#if SY_HA
      if (ha_[i]) {
        bool valid = isfinite(got_[i]);
        if (ha_[i]->isAvailable() != valid) ha_[i]->setAvailability(valid);
        if (valid) ha_[i]->setValue(got_[i]);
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
  SyAdsGain gain_;
  uint32_t every_, at_ = 0, t0_ = 0;
  float v_[VALUES], got_[VALUES] = {};
  uint8_t ch_ = IDLE, fails_ = 0;
  bool ok_ = false, started_ = false;
#if SY_HA
  HaSensor* ha_[VALUES] = {};
  void prep(uint8_t i, HaSensor& s) {
    ha_[i] = &s;
    s.setDeviceClass("voltage");
    s.setUnit("V");
    s.setStateClass("measurement");
    s.setPrecision(3);
    s.setAvailability(false);  // "unavailable" until the first valid measurement
  }
#endif
};
