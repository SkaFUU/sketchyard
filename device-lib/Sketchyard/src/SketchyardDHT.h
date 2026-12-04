// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// DHT22/AM2302 (Temperatur, Feuchte) an einem Daten-Pin – Bibliothek: DHT sensor library (MIT, Adafruit).
// Eine Messung sperrt ~5 ms die Interrupts (Protokoll des Sensors); höchstens alle 2 s.
// Daten-Pin braucht einen Pull-up (4,7–10 kΩ auf 3,3 V; viele Module haben ihn schon).
//   SyDHT22 luft{14};
//   luft.temperature()  luft.humidity()
#include <DHT.h>
#include "sy/sensor.h"

class SyDHT22 : public SySensor {
public:
  SyDHT22(uint8_t pin, uint32_t intervalMs = 10000) : SySensor(pin, intervalMs < 2000 ? 2000 : intervalMs), dev_(pin, DHT22) {}
  void begin() override { dev_.begin(); }
  DHT& raw() { return dev_; }

protected:
  DHT dev_;
  int8_t measure(uint32_t, bool) override {
    if (!dev_.read(true)) return -1;
    return got(dev_.readTemperature(), dev_.readHumidity());
  }
};
