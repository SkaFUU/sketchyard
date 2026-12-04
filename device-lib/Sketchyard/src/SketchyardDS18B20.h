// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// DS18B20 (Temperatur) am 1-Wire-Bus – Bibliotheken: OneWire (MIT), DallasTemperature (MIT).
// Mehrere Fühler an einem Pin: je Fühler eine Zeile mit demselben Pin und eigener Nummer (index)
// oder fester ROM-Adresse (rom, bleibt richtig, wenn ein Fühler getauscht wird).
// Messen ohne Warten: Wandlung anstoßen, ~750 ms später lesen. Pull-up 4,7 kΩ auf 3,3 V nötig.
//   SyDS18B20 vorlauf{4};          // erster Fühler am GPIO4
//   SyDS18B20 ruecklauf{4, 1};     // zweiter Fühler am selben Pin
//   vorlauf.temperature()
#include <OneWire.h>
#include <DallasTemperature.h>
#include "sy/sensor.h"

namespace sy {
/** Ein 1-Wire-Bus je Pin, geteilt von allen Fühlern daran. */
inline DallasTemperature* owBus(uint8_t pin) {
  struct Bus {
    uint8_t pin;
    OneWire* ow;
    DallasTemperature* dt;
  };
  static Bus b[4];
  static uint8_t n = 0;
  for (uint8_t i = 0; i < n; i++)
    if (b[i].pin == pin) return b[i].dt;
  if (n >= 4) return nullptr;  // mehr als 4 Pins mit DS18B20
  b[n].pin = pin;
  b[n].ow = new OneWire(pin);
  b[n].dt = new DallasTemperature(b[n].ow);
  b[n].dt->begin();
  b[n].dt->setWaitForConversion(false);
  return b[n++].dt;
}
}  // namespace sy

class SyDS18B20 : public SySensor {
public:
  /** index: n-ter Fühler am Pin (Suchreihenfolge); rom: feste Adresse (8 Byte) oder nullptr. */
  SyDS18B20(uint8_t pin, uint8_t index = 0, const uint8_t* rom = nullptr, uint32_t intervalMs = 10000)
      : SySensor(pin, intervalMs < 1000 ? 1000 : intervalMs), idx_(index) {
    if (rom) {
      memcpy(addr_, rom, 8);
      have_ = fixed_ = true;
    }
  }
  // Bus-Suche erst bei der ersten Messung (nach den Ruhepegeln aller Ausgänge, wie bei I2C)
  void begin() override {}
  /** ROM-Adresse als Text ("28FF64...") – zum Eintragen als feste Adresse. Leer, solange nicht gefunden. */
  void romText(char* b, size_t n) const {
    if (n == 0) return;
    b[0] = 0;
    if (!have_ || n < 17) return;
    for (uint8_t i = 0; i < 8; i++) snprintf(b + i * 2, 3, "%02X", addr_[i]);
  }
  bool found() const { return have_; }

protected:
  DallasTemperature* bus_ = nullptr;
  uint8_t addr_[8] = {0}, idx_;
  bool have_ = false, fixed_ = false;
  uint32_t t0_ = 0;
  uint16_t wait_ = 750;

  /** n-ten DS18x20 am Bus suchen (ohne die Wartezeiten von DallasTemperature::begin()). */
  bool find() {
    OneWire ow(pin_);
    uint8_t a[8], k = 0;
    ow.reset_search();
    while (ow.search(a)) {
      if (OneWire::crc8(a, 7) != a[7]) continue;
      if (a[0] != DS18B20MODEL && a[0] != DS18S20MODEL && a[0] != DS1822MODEL && a[0] != DS1825MODEL && a[0] != DS28EA00MODEL) continue;
      if (k++ == idx_) {
        memcpy(addr_, a, 8);
        return true;
      }
    }
    return false;
  }
  int8_t measure(uint32_t now, bool first) override {
    if (!bus_ && !(bus_ = sy::owBus(pin_))) return -1;
    if (first) {
      if (!have_ && !(have_ = find())) return -1;
      if (!bus_->requestTemperaturesByAddress(addr_)) {
        if (!fixed_) have_ = false;  // weg oder getauscht → neu suchen
        return -1;
      }
      wait_ = DallasTemperature::millisToWaitForConversion(bus_->getResolution(addr_));
      t0_ = now;
      return 0;
    }
    if (now - t0_ < wait_) return 0;
    float c = bus_->getTempC(addr_);
    if (c == DEVICE_DISCONNECTED_C) {
      if (!fixed_) have_ = false;
      return -1;
    }
    // 85,0 °C = Einschaltwert (Fühler hatte kurz keinen Strom) – nur glauben, wenn es vorher schon warm war
    if (c == 85.0f && !(t_ > 75 && t_ < 95)) return -1;
    return got(c);
  }
};
