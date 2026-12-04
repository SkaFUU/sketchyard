// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// GPS/GNSS-Empfänger am UART (NMEA) – eigener Parser (sy/nmea.h, MIT), kein TinyGPS++.
//
//   SyPower vext{3, true};
//   SyGnss gps{33, 34, 115200, &vext, 35, true};   // RX, TX, Baud, Versorgung, Reset-Pin, Reset HIGH = läuft
//   if (gps.valid()) { gps.lat(); gps.lon(); gps.altitude(); gps.satellites(); }
//
// Läuft über Serial1 (ESP32). Startet erst, wenn die Versorgung eingeschwungen ist.
// HA: Ort (device_tracker), Höhe, Satelliten – alle intervalMs (Standard 10 s) bei gültigem Fix.
#if !defined(ESP32)
#error "SyGnss (GPS in der Pin-Tabelle) gibt es bisher nur für ESP32"
#endif
#include "SketchyardPower.h"
#include "sy/nmea.h"

class SyGnss : public sy::IoItem {
public:
  static constexpr uint8_t NO_PIN = 255;
  /** rx: ESP empfängt (TX des Moduls), tx: ESP sendet (RX des Moduls) oder NO_PIN;
   *  resetPin/resetRunHigh: Reset-Leitung des Moduls und Pegel für „läuft“. */
  SyGnss(uint8_t rx, uint8_t tx, uint32_t baud = 9600, SyPower* power = nullptr, uint8_t resetPin = NO_PIN, bool resetRunHigh = true, uint32_t intervalMs = 10000)
      : IoItem(rx), tx_(tx), reset_(resetPin), runHigh_(resetRunHigh), baud_(baud), power_(power), every_(intervalMs) {}

  const sy::NmeaFix& fix() const { return nmea_.fix(); }
  /** Gültige Position (Fix) und nicht älter als 5 s. */
  bool valid() const { return nmea_.fix().valid && fixAt_ && millis() - fixAt_ < 5000; }
  double lat() const { return nmea_.fix().lat; }
  double lon() const { return nmea_.fix().lon; }
  float altitude() const { return nmea_.fix().hasAlt ? nmea_.fix().altM : NAN; }
  uint8_t satellites() const { return nmea_.fix().sats; }
  float hdop() const { return nmea_.fix().hdop; }
  float speedKmh() const { return nmea_.fix().speedKmh; }
  float course() const { return nmea_.fix().course; }
  /** Modul liefert Daten (gültige Sätze in den letzten 3 s, auch ohne Fix). */
  bool alive() const { return seenAt_ && millis() - seenAt_ < 3000; }
  /** Zähler gültiger und verworfener Sätze (Diagnose). */
  uint32_t sentences() const { return nmea_.sentences(); }
  uint32_t errors() const { return nmea_.errors(); }
  /** Geschätzte Genauigkeit in m (HDOP × 5). */
  float accuracy() const { return nmea_.fix().hdop > 0 ? nmea_.fix().hdop * 5 : 50; }
  void setInterval(uint32_t ms) { every_ = ms; }

#if SY_HA
  void attachTracker(HaDeviceTracker& t) { haT_ = &t; }
  void attachAlt(HaSensor& s) {
    haA_ = &s;
    s.setDeviceClass("distance");
    s.setUnit("m");
    s.setStateClass("measurement");
    s.setPrecision(0);
    s.setIcon("mdi:altimeter");
  }
  void attachSats(HaSensor& s) {
    haS_ = &s;
    s.setUnit("");
    s.setStateClass("measurement");
    s.setPrecision(0);
    s.setIcon("mdi:satellite-variant");
  }
#endif

  void begin() override {
    if (reset_ != NO_PIN) sy::outputWithLevel(reset_, runHigh_);
  }
  void update(uint32_t now) override {
    if (!started_) {
      if (power_) {
        if (!asked_) {
          power_->use();
          asked_ = true;
        }
        if (!power_->ready()) return;
      }
      Serial1.setRxBufferSize(1024);
      Serial1.begin(baud_, SERIAL_8N1, pin_, tx_ == NO_PIN ? -1 : tx_);
      started_ = true;
    }
    int n = Serial1.available();
    if (n > 512) n = 512;
    while (n-- > 0) {
      if (nmea_.feed((char)Serial1.read())) {
        seenAt_ = now ? now : 1;
        if (nmea_.fix().valid) fixAt_ = seenAt_;
      }
    }
#if SY_HA
    if (valid() && (!sent_ || now - repAt_ >= every_)) {
      repAt_ = now;
      sent_ = true;
      if (haT_) haT_->setLocation(lat(), lon(), accuracy(), altitude());
      if (haA_ && !isnan(altitude())) haA_->setValue((float)(long)(altitude() + 0.5f));
    }
    if (haS_ && now - satAt_ >= every_) {
      satAt_ = now;
      haS_->setValue((long)satellites());
    }
#endif
  }
  void idle() override {
    if (started_) Serial1.end();
    started_ = false;
    if (asked_ && power_) power_->release();
    asked_ = false;
  }

private:
  uint8_t tx_, reset_;
  bool runHigh_, started_ = false, asked_ = false;
  uint32_t baud_;
  SyPower* power_;
  uint32_t every_, seenAt_ = 0, fixAt_ = 0;
  sy::Nmea nmea_;
#if SY_HA
  HaDeviceTracker* haT_ = nullptr;
  HaSensor *haA_ = nullptr, *haS_ = nullptr;
  uint32_t repAt_ = 0, satAt_ = 0;
  bool sent_ = false;
#endif
};
