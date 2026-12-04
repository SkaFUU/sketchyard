// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// SHT30/SHT31/SHT35 (Temperatur, Feuchte) am I2C-Bus – Bibliothek: Adafruit SHT31 Library (BSD).
// Eine Messung hält ~20 ms an (Wartezeit in der Bibliothek).
//   SySHT3x raum{Wire, 4, 5, 0x44};      // Adresse 0x44 oder 0x45
//   raum.temperature()  raum.humidity()
#include <Adafruit_SHT31.h>
#include "sy/i2c.h"

class SySHT3x : public SyI2cSensor {
public:
  SySHT3x(TwoWire& w, uint8_t sda, uint8_t scl, uint8_t addr = 0x44, uint32_t intervalMs = 10000) : SyI2cSensor(w, sda, scl, addr, intervalMs), dev_(&w) {}
  Adafruit_SHT31& raw() { return dev_; }

protected:
  Adafruit_SHT31 dev_;
  bool start() override { return dev_.begin(addr_); }
  int8_t read() override {
    float t = NAN, h = NAN;
    if (!dev_.readBoth(&t, &h)) return -1;
    return got(t, h);
  }
};
