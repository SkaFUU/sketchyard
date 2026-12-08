// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// I2C-Bus der Pin-Tabelle: einmal mit den gewählten Pins starten, mehrere Sensoren teilen ihn.
#include <Arduino.h>
#include <Wire.h>
#include "../SketchyardIO.h"  // sy::ioNoteSend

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

/** Ein Register lesen; -1, wenn das Gerät nicht antwortet. */
inline int i2cReadReg(TwoWire& w, uint8_t addr, uint8_t reg) {
  w.beginTransmission(addr);
  w.write(reg);
  if (w.endTransmission(false) != 0) return -1;
  if (w.requestFrom(addr, (uint8_t)1) != 1) return -1;
  return w.read();
}

/**
 * I2C-Gerät ohne Register (PCF8574, LCD-Rucksack): Bytes schreiben/lesen; ein Ausfall kommt genau einmal
 * ins Log ("<name> 0x27: no answer - wiring/address?"), retryDue() erlaubt alle 5 s einen neuen Versuch,
 * back() meldet "answers again" (nur nach einem Ausfall). Was nach der Wiederkehr neu geschrieben werden
 * muss, entscheidet das Modul.
 */
class I2cByteDev {
public:
  static constexpr uint32_t RETRY_MS = 5000;
  I2cByteDev(TwoWire& w, uint8_t addr, const char* name) : w_(w), addr_(addr), name_(name) {}
  uint8_t address() const { return addr_; }
  TwoWire& wire() { return w_; }
  bool online() const { return ok_; }
  /** n Bytes in einer Übertragung; false = keine Antwort (dann offline). */
  bool write(const uint8_t* b, uint8_t n) {
    w_.beginTransmission(addr_);
    for (uint8_t i = 0; i < n; i++) w_.write(b[i]);
    if (w_.endTransmission() == 0) return true;
    fail();
    return false;
  }
  bool write1(uint8_t b) { return write(&b, 1); }
  /** Ein Byte lesen; -1 = keine Antwort (dann offline). */
  int read1() {
    if (w_.requestFrom(addr_, (uint8_t)1) != 1) {
      fail();
      return -1;
    }
    return w_.read();
  }
  /** Offline: Zeit für den nächsten Versuch? (merkt sich den Versuch) */
  bool retryDue(uint32_t now) {
    if (now - retryAt_ < RETRY_MS) return false;
    retryAt_ = now;
    return true;
  }
  /** Gerät arbeitet (wieder): online, nach einem Ausfall einmal "answers again". */
  void back() {
    if (!ok_ && said_) note("answers again");
    ok_ = true;
    said_ = false;
  }
  void fail() {
    ok_ = false;
    retryAt_ = millis();
    if (said_) return;
    said_ = true;
    note("no answer - wiring/address?");
  }
  void note(const char* what) {
    char m[72];
    snprintf(m, sizeof(m), "%s 0x%02X: %s", name_, addr_, what);
    ioNoteSend(m);
  }

private:
  TwoWire& w_;
  uint8_t addr_;
  const char* name_;
  uint32_t retryAt_ = 0;
  bool ok_ = false, said_ = false;
};

/** Name zur Chip-ID der Bosch-Drucksensoren (Register 0xD0). */
inline const char* boschChipName(int id) {
  if (id == 0x60) return "BME280";
  if (id >= 0x56 && id <= 0x58) return "BMP280";
  if (id == 0x55) return "BMP180";
  return nullptr;
}

/**
 * Sensor antwortet an der Adresse, aber begin() der Bibliothek scheitert: Chip-ID lesen und einmal ins Log,
 * wenn es ein anderer Chip ist als die Zeile erwartet (BMP280-Platine mit BME280 und umgekehrt).
 * Nur Meldung – am Verhalten ändert sich nichts.
 */
inline void boschChipNote(TwoWire& w, uint8_t addr, uint8_t want, bool& said) {
  if (said) return;
  int id = i2cReadReg(w, addr, 0xD0);
  if (id < 0 || id == want) return;
  const char* is = boschChipName(id);
  const char* exp = boschChipName(want);
  if (is && is == exp) return;  // dieselbe Art (BMP280-Vorserien 0x56/0x57) – kein Hinweis
  said = true;
  char m[140];
  if (is)
    snprintf(m, sizeof(m), "I2C 0x%02X: the chip is a %s (ID 0x%02X), the pin table row expects a %s - change the type of the row", addr, is, id, exp);
  else
    snprintf(m, sizeof(m), "I2C 0x%02X: unknown chip (ID 0x%02X), the pin table row expects a %s (ID 0x%02X) - check the type of the row", addr, id, exp, want);
  ioNoteSend(m);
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
