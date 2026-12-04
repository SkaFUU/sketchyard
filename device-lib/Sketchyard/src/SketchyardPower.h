// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// Stromversorgung in der Pin-Tabelle: geschaltete Versorgung (Vext/Power-Rail) und Akku-Messung.
//
//   SyPower vext{3, true};                 // HIGH = Versorgung ein (Heltec Tracker), Start ein
//   SyPower vext{36, false};               // LOW = ein (Heltec WiFi LoRa 32 V3)
//   SyBattery akku{1, 2, true, 4.9f};      // Messpin GPIO1, Teiler per GPIO2 HIGH ein, VBAT = Messwert × 4,9
//   akku.volts()  akku.percent()
//
// Andere Bausteine (GPS, Display) hängen sich an die Versorgung: use() schaltet sie ein, solange
// mindestens einer sie braucht; ready() wartet, bis die Spannung nach dem Einschalten steht.
#include "SketchyardIO.h"
#include "sy/battery.h"
#include <math.h>

/** Geschaltete Versorgung (Vext). Ein Ausgang mit Zähler der Verbraucher und Einschwingzeit. */
class SyPower : public SyOutput {
public:
  /** activeHigh: Pegel für „ein“; start On: immer an, Off: nur solange ein Verbraucher sie braucht;
   *  settleMs: Wartezeit nach dem Einschalten, bis Verbraucher loslegen. */
  SyPower(uint8_t pin, bool activeHigh, SyStart start = SyStart::On, uint16_t settleMs = 500) : SyOutput(pin, activeHigh, start), settle_(settleMs) {}

  /** Ein Verbraucher braucht die Versorgung (schaltet sie ein). */
  void use() {
    users_++;
    if (!isOn()) on();
  }
  /** Verbraucher fertig; bei Start „aus“ geht die Versorgung mit dem letzten aus. */
  void release() {
    if (users_ && --users_ == 0 && start_ != SyStart::On) off();
  }
  /** Versorgung an und eingeschwungen. */
  bool ready() const { return isOn() && onTime() >= settle_; }
  uint8_t users() const { return users_; }

private:
  uint16_t settle_;
  uint8_t users_ = 0;
};

/**
 * Akku-Spannung über Spannungsteiler am Analogpin. Optional schaltet ein Steuerpin den Teiler nur
 * zum Messen ein (spart Strom). Misst alle intervalMs (Standard 60 s), Mittelwert aus 16 Lesungen.
 */
class SyBattery : public sy::IoItem {
public:
  static constexpr uint8_t NO_PIN = 255;
  /** pin: Analogpin; ctrlPin: Teiler-Schalter oder NO_PIN; ctrlHigh: Pegel für „Teiler ein“;
   *  factor: VBAT = Spannung am Pin × factor. */
  SyBattery(uint8_t pin, uint8_t ctrlPin = NO_PIN, bool ctrlHigh = true, float factor = 2.0f, uint32_t intervalMs = 60000)
      : IoItem(pin), ctrl_(ctrlPin), ctrlHigh_(ctrlHigh), factor_(factor), every_(intervalMs < 1000 ? 1000 : intervalMs) {}

  /** Akkuspannung in V (NAN bis zur ersten Messung). */
  float volts() const { return v_; }
  float value() const { return v_; }
  operator float() const { return v_; }
  /** Ladezustand 0–100 % nach Li-Ion-Kennlinie (NAN bis zur ersten Messung). */
  float percent() const { return isnan(v_) ? NAN : sy::liionPercent(v_); }
  /** Spannung am Pin in mV (vor dem Teiler-Faktor). */
  uint16_t pinMillivolts() const { return mv_; }
  /** Teiler-Faktor ändern (Kalibrieren: gemessen mit Multimeter / angezeigt × alter Faktor). */
  void setFactor(float f) { factor_ = f; }
  void setInterval(uint32_t ms) { every_ = ms < 1000 ? 1000 : ms; }
  /** Sofort neu messen. */
  void measureNow() { due_ = true; }

#if SY_HA
  void attachV(HaSensor& s) {
    haV_ = &s;
    s.setDeviceClass("voltage");
    s.setUnit("V");
    s.setStateClass("measurement");
    s.setPrecision(2);
  }
  void attachP(HaSensor& s) {
    haP_ = &s;
    s.setDeviceClass("battery");
    s.setUnit("%");
    s.setStateClass("measurement");
    s.setPrecision(0);
  }
#endif

  void begin() override {
#if defined(ESP32) || defined(ARDUINO_ARCH_RP2040)
    analogReadResolution(12);
#endif
    pinMode(pin_, INPUT);
    if (ctrl_ != NO_PIN) sy::outputWithLevel(ctrl_, !ctrlHigh_);
    due_ = true;
  }
  void update(uint32_t now) override {
    if (!busy_) {
      if (!due_ && now - at_ < every_) return;
      due_ = false;
      at_ = now;
      busy_ = true;
      if (ctrl_ != NO_PIN) digitalWrite(ctrl_, ctrlHigh_ ? HIGH : LOW);
      return;
    }
    if (ctrl_ != NO_PIN && now - at_ < 20) return;  // Teiler einschwingen lassen
    uint32_t sum = 0;
    for (uint8_t i = 0; i < 16; i++) sum += readMv();
    if (ctrl_ != NO_PIN) digitalWrite(ctrl_, ctrlHigh_ ? LOW : HIGH);
    busy_ = false;
    mv_ = (uint16_t)(sum / 16);
    v_ = mv_ * factor_ / 1000.0f;
#if SY_HA
    float p = percent();
    if (haV_) haV_->setValue(v_);
    if (haP_) haP_->setValue((float)(int)(p + 0.5f));
#endif
  }
  void idle() override {
    busy_ = false;
    if (ctrl_ != NO_PIN) digitalWrite(ctrl_, ctrlHigh_ ? LOW : HIGH);
  }

private:
  uint8_t ctrl_;
  bool ctrlHigh_, busy_ = false, due_ = true;
  float factor_, v_ = NAN;
  uint16_t mv_ = 0;
  uint32_t every_, at_ = 0;
#if SY_HA
  HaSensor *haV_ = nullptr, *haP_ = nullptr;
#endif
  uint32_t readMv() {
#if defined(ESP32)
    return analogReadMilliVolts(pin_);  // werkskalibriert
#elif defined(ESP8266)
    return (uint32_t)analogRead(pin_) * 1000UL / 1023UL;  // A0: 0–1 V
#elif defined(__AVR__)
    return (uint32_t)analogRead(pin_) * 5000UL / 1023UL;  // Referenz 5 V
#else
    return (uint32_t)analogRead(pin_) * 3300UL / 4095UL;
#endif
  }
};
