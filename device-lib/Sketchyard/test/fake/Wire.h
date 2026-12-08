// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
// Fake-I2C für Host-Tests der Module: TwoWire mit Geräten je Adresse im selben Prozess.
// FakeI2cDev ist ein Registersatz (erstes Byte = Registerzeiger, weitere Bytes schreiben ab dort,
// Lesen ab dem Zeiger mit Weiterzählen); Tests leiten ab und reagieren in onWrite()/onRead().
#pragma once
#include <Arduino.h>
#include <map>

struct FakeI2cDev {
  uint8_t reg[256] = {};
  uint8_t ptr = 0;
  bool present = true;
  bool failRead = false;  // requestFrom liefert zu wenig Bytes
  int txCount = 0;        // abgeschlossene Schreibvorgänge mit Daten (ohne reines Zeiger-Setzen)
  virtual ~FakeI2cDev() = default;
  /** nach dem Schreiben von len Bytes ab Register r (len ≥ 1) */
  virtual void onWrite(uint8_t r, const uint8_t* data, uint8_t len) {
    for (uint8_t i = 0; i < len; i++) reg[(uint8_t)(r + i)] = data[i];
  }
  /** vor dem Lesen ab Register r */
  virtual void onRead(uint8_t) {}
  /** Chips ohne Register (PCF8574): true = Schreibvorgang selbst behandelt (dann kein Registerzeiger) */
  virtual bool onRaw(const uint8_t*, uint8_t) { return false; }
};

inline std::map<uint8_t, FakeI2cDev*>& fakeI2c() {
  static std::map<uint8_t, FakeI2cDev*> m;
  return m;
}
inline int fakeWireBegins = 0;

class TwoWire {
public:
  void begin() { fakeWireBegins++; }
  void begin(int, int) { fakeWireBegins++; }
  void setSDA(uint8_t) {}
  void setSCL(uint8_t) {}
  void beginTransmission(uint8_t a) {
    addr_ = a;
    n_ = 0;
  }
  size_t write(uint8_t b) {
    if (n_ < sizeof(buf_)) buf_[n_++] = b;
    return 1;
  }
  uint8_t endTransmission(bool = true) {
    FakeI2cDev* d = dev(addr_);
    if (!d) return 2;  // NACK auf die Adresse
    if (d->onRaw(buf_, n_)) return 0;
    if (n_ >= 1) d->ptr = buf_[0];
    if (n_ >= 2) {
      d->txCount++;
      d->onWrite(buf_[0], buf_ + 1, (uint8_t)(n_ - 1));
    }
    return 0;
  }
  uint8_t requestFrom(uint8_t a, uint8_t len) {
    rn_ = rp_ = 0;
    FakeI2cDev* d = dev(a);
    if (!d || d->failRead) return 0;
    d->onRead(d->ptr);
    for (uint8_t i = 0; i < len && rn_ < sizeof(rbuf_); i++) rbuf_[rn_++] = d->reg[d->ptr++];
    return rn_;
  }
  int available() { return rn_ - rp_; }
  int read() { return rp_ < rn_ ? rbuf_[rp_++] : -1; }

private:
  static FakeI2cDev* dev(uint8_t a) {
    auto it = fakeI2c().find(a);
    return it != fakeI2c().end() && it->second->present ? it->second : nullptr;
  }
  uint8_t addr_ = 0, n_ = 0, rn_ = 0, rp_ = 0;
  uint8_t buf_[32] = {}, rbuf_[32] = {};
};
inline TwoWire Wire;
