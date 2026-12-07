// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// BME280 (Temperatur, Feuchte, Luftdruck) am I2C-Bus – Bibliothek: Adafruit BME280 Library (BSD).
//   SyBME280 klima{Wire, 4, 5, 0x76};      // SDA, SCL, Adresse (0x76 oder 0x77)
//   klima.temperature()  klima.humidity()  klima.pressure()   // °C, %, hPa
#include <Adafruit_BME280.h>
#include "sy/i2c.h"

class SyBME280 : public SyI2cSensor {
public:
  SyBME280(TwoWire& w, uint8_t sda, uint8_t scl, uint8_t addr = 0x76, uint32_t intervalMs = 10000) : SyI2cSensor(w, sda, scl, addr, intervalMs) {}
  Adafruit_BME280& raw() { return dev_; }

protected:
  Adafruit_BME280 dev_;
  bool idSaid_ = false;
  bool start() override {
    bool ok = dev_.begin(addr_, &w_);
    if (!ok) sy::boschChipNote(w_, addr_, 0x60, idSaid_);  // BMP280 statt BME280? → Hinweis im Log
    return ok;
  }
  int8_t read() override {
    float t = dev_.readTemperature();
    float p = dev_.readPressure() / 100.0f;
    float h = dev_.readHumidity();
    return got(t, h, p);
  }
};
