// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
// Host-Test für lora.h: Funkchip mit Sendezeit nach der LoRa-Formel; die Gegenstelle hängt der Test ein (fakeAir).
#pragma once
#include "Arduino.h"
#include <math.h>
#define RADIOLIB_ERR_NONE 0
enum class RadioLibTCXOVoltage_t { VoltageNone, Voltage1V6, Voltage1V7, Voltage1V8, Voltage2V2, Voltage2V4, Voltage2V7, Voltage3V0, Voltage3V3 };
struct ConfigLoRa_t {
  uint32_t frequency, bandwidth;
  uint8_t spreadingFactor, codingRate, syncWord;
  int8_t power;
  uint16_t preambleLength;
};
struct Module {
  template <class S> Module(int, int, int, int, S&) {}
};
/** Uplink ist hinaus: Antwort nach out (Länge, 0 = keine). */
inline size_t (*fakeAir)(const uint8_t* f, size_t n, uint8_t* out) = nullptr;

class SX1262 {
public:
  RadioLibTCXOVoltage_t tcxoVoltage;
  explicit SX1262(Module*) { active() = this; }
  static SX1262*& active() {
    static SX1262* a = nullptr;
    return a;
  }
  int16_t begin(const ConfigLoRa_t& c) { return c_ = c, 0; }
  void setDio1Action(void (*f)()) { isr_ = f; }
  uint32_t getTimeOnAir(size_t len) const {  // µs, Semtech AN1200.13 (Kopf und CRC an)
    double sym = pow(2, c_.spreadingFactor) / c_.bandwidth * 1e6;
    int de = sym > 16000 ? 1 : 0, sf = c_.spreadingFactor;
    double n = ceil((8.0 * len - 4 * sf + 28 + 16) / (4 * (sf - 2 * de))) * c_.codingRate;
    return (uint32_t)((c_.preambleLength + 4.25 + 8 + (n > 0 ? n : 0)) * sym);
  }
  int16_t startTransmit(const uint8_t* f, size_t n) {
    memcpy(f_, f, n), n_ = n, at_ = fakeNow + getTimeOnAir(n) / 1000, st_ = 1;
    return 0;
  }
  int16_t finishTransmit() {
    rn_ = fakeAir ? fakeAir(f_, n_, r_) : 0;
    at_ = fakeNow + 50 + getTimeOnAir(rn_) / 1000, st_ = 0;
    return 0;
  }
  int16_t startReceive() { return st_ = rn_ ? 2 : 0, 0; }
  int16_t standby() { return st_ = 0, rn_ = 0, 0; }
  int16_t sleep() { return standby(); }
  size_t getPacketLength() const { return rn_; }
  int16_t readData(uint8_t* b, size_t n) { return memcpy(b, r_, n), rn_ = 0, 0; }
  float getRSSI() const { return -80; }
  float getSNR() const { return 7; }
  uint8_t randomByte() { return 0x5A; }
  /** Test: in jedem Durchlauf aufrufen (löst den Interrupt aus). */
  void tick() {
    if (st_ && (int32_t)(fakeNow - at_) >= 0) st_ = 0, isr_();
  }

private:
  ConfigLoRa_t c_{};
  void (*isr_)() = nullptr;
  uint8_t f_[256], r_[256];
  size_t n_ = 0, rn_ = 0;
  uint32_t at_ = 0;
  int st_ = 0;
};
