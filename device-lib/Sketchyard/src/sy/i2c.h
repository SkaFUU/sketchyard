// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// I2C-Bus der Pin-Tabelle: einmal mit den gewählten Pins starten, mehrere Sensoren teilen ihn.
#include <Arduino.h>
#include <Wire.h>

namespace sy {

/** Bus mit SDA/SCL starten (nur beim ersten Aufruf je Bus). */
inline void i2cBegin(TwoWire& w, uint8_t sda, uint8_t scl) {
  static TwoWire* up[2] = {nullptr, nullptr};
  for (TwoWire* u : up)
    if (u == &w) return;
#if defined(ARDUINO_ARCH_RP2040)
  w.setSDA(sda);
  w.setSCL(scl);
  w.begin();
#else
  w.begin((int)sda, (int)scl);
#endif
  for (TwoWire*& u : up)
    if (!u) {
      u = &w;
      break;
    }
}

/** Antwortet ein Gerät an der Adresse? */
inline bool i2cPing(TwoWire& w, uint8_t addr) {
  w.beginTransmission(addr);
  return w.endTransmission() == 0;
}

}  // namespace sy

/** Basis der I2C-Sensoren: Bus, Pins, Adresse; Neuanmeldung, wenn der Sensor weg war. */
#include "sensor.h"
class SyI2cSensor : public SySensor {
public:
  SyI2cSensor(TwoWire& w, uint8_t sda, uint8_t scl, uint8_t addr, uint32_t intervalMs) : SySensor(sda, intervalMs), w_(w), scl_(scl), addr_(addr) {}
  uint8_t address() const { return addr_; }
  void begin() override {}  // Bus startet bei der ersten Messung (nach den Ruhepegeln)

protected:
  TwoWire& w_;
  uint8_t scl_, addr_;
  bool up_ = false;
  /** Sensor einrichten (Bibliothek begin()). */
  virtual bool start() = 0;
  /** Werte lesen und mit got() übergeben. */
  virtual int8_t read() = 0;
  int8_t measure(uint32_t, bool) override {
    sy::i2cBegin(w_, pin_, scl_);
    if (!sy::i2cPing(w_, addr_)) {
      up_ = false;
      return -1;
    }
    if (!up_ && !(up_ = start())) return -1;
    int8_t r = read();
    if (r < 0) up_ = false;  // beim nächsten Mal neu einrichten (Sensor neu gesteckt …)
    return r;
  }
};
