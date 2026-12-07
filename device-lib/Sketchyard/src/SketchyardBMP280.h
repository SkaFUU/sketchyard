// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// BMP280 (Temperatur, Luftdruck) am I2C-Bus – Bibliothek: Adafruit BMP280 Library (MIT).
// Viele billige „BMP280“-Platinen tragen einen BME280 (mit Feuchte) – dann SyBME280 nehmen.
//   SyBMP280 druck{Wire, 4, 5, 0x76};
//   druck.temperature()  druck.pressure()   // °C, hPa
#include <Adafruit_BMP280.h>
#include "sy/i2c.h"

class SyBMP280 : public SyI2cSensor {
public:
  SyBMP280(TwoWire& w, uint8_t sda, uint8_t scl, uint8_t addr = 0x76, uint32_t intervalMs = 10000) : SyI2cSensor(w, sda, scl, addr, intervalMs), dev_(&w) {}
  Adafruit_BMP280& raw() { return dev_; }

protected:
  Adafruit_BMP280 dev_;
  bool idSaid_ = false;
  bool start() override {
    bool ok = dev_.begin(addr_);
    if (!ok) sy::boschChipNote(w_, addr_, 0x58, idSaid_);  // BME280 statt BMP280? → Hinweis im Log
    return ok;
  }
  int8_t read() override {
    float t = dev_.readTemperature();
    float p = dev_.readPressure() / 100.0f;
    return got(t, NAN, p);
  }
};
