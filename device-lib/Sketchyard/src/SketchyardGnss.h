// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// GPS/GNSS-Empfänger am UART (NMEA) – eigener Parser (sy/nmea.h, MIT), kein TinyGPS++.
//
//   SyPower vext{3, true};
//   SyUart gpsUart{SyUart::HW, 1, 33, 34};          // Serial1, RX 33, TX 34 (sy/uart.h)
//   SyGnss gps{gpsUart, 115200, &vext, 35, true};   // UART, Baud, Versorgung, Reset-Pin, Reset HIGH = läuft
//   if (gps.valid()) { gps.lat(); gps.lon(); gps.altitude(); gps.satellites(); }
//
// Die Pin-Tabelle teilt den UART selbst zu (ESP32/S3/C3: Serial1/2, ESP8266: SoftwareSerial,
// RP2040/RP2350: Serial1/2 oder PIO). Startet erst, wenn die Versorgung eingeschwungen ist.
// HA: Ort (device_tracker), Höhe, Satelliten – alle intervalMs (Standard 10 s) bei gültigem Fix.
#include "SketchyardPower.h"
#include "sy/nmea.h"
#include "sy/uart.h"

class SyGnss : public sy::IoItem {
public:
  static constexpr uint8_t NO_PIN = 255;
  /** uart: RX = TX des Moduls, TX = RX des Moduls (optional);
   *  resetPin/resetRunHigh: Reset-Leitung des Moduls und Pegel für „läuft“. */
  SyGnss(SyUart& uart, uint32_t baud = 9600, SyPower* power = nullptr, uint8_t resetPin = NO_PIN, bool resetRunHigh = true, uint32_t intervalMs = 10000)
      : IoItem(uart.rx()), uart_(uart), reset_(resetPin), runHigh_(resetRunHigh), baud_(baud), power_(power), every_(intervalMs) {}
#if defined(ESP32)
  /** Wie bisher (nur ESP32): rx/tx direkt, läuft über Serial1. */
  SyGnss(uint8_t rx, uint8_t tx, uint32_t baud = 9600, SyPower* power = nullptr, uint8_t resetPin = NO_PIN, bool resetRunHigh = true, uint32_t intervalMs = 10000)
      : SyGnss(*new SyUart(SyUart::HW, 1, rx, tx), baud, power, resetPin, resetRunHigh, intervalMs) {}
#endif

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
  /** HDOP (Güte der Satellitengeometrie: < 2 gut, > 5 ungenau) – nur bei Fix. */
  void attachHdop(HaSensor& s) {
    haH_ = &s;
    s.setUnit("");
    s.setStateClass("measurement");
    s.setPrecision(1);
    s.setIcon("mdi:crosshairs-gps");
  }
  /** Fix: an = gültige Position (valid()). */
  void attachFix(HaBinarySensor& b) {
    haF_ = &b;
    b.setIcon("mdi:crosshairs-gps");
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
      uart_.begin(baud_, SyUart::C8N1, RX_BUF);
      started_ = true;
      seenAt_ = rxAt_ = 0;
      watch_.start(now);
    }
    // nur hier lesen (loop), höchstens 512 Byte je Zyklus
    int n = uart_.available();
    if (n > 512) n = 512;
    if (n > 0) rxAt_ = now ? now : 1;
    while (n-- > 0) {
      if (nmea_.feed((char)uart_.read())) {
        seenAt_ = now ? now : 1;
        if (nmea_.fix().valid) fixAt_ = seenAt_;
      }
    }
    // einmal je Ausfall ins Log (auch ohne Fix: Sätze kommen auch ohne Satelliten)
    switch (watch_.step(now, seenAt_, rxAt_)) {
      case sy::NmeaWatch::SILENT: sy::ioNoteSend("GNSS: no NMEA data - wiring (module TX to RX?), power, baud?"); break;
      case sy::NmeaWatch::GARBAGE: sy::ioNoteSend("GNSS: bytes but no valid NMEA - wrong baud?"); break;
      case sy::NmeaWatch::BACK: sy::ioNoteSend("GNSS: NMEA data again"); break;
      default: break;
    }
#if SY_HA
    if (valid() && (!sent_ || now - repAt_ >= every_)) {
      repAt_ = now;
      sent_ = true;
      if (haT_) haT_->setLocation(lat(), lon(), accuracy(), altitude());
      if (haA_ && !isnan(altitude())) haA_->setValue((float)(long)(altitude() + 0.5f));
      if (haH_ && hdop() > 0) haH_->setValue(hdop());
    }
    if (now - satAt_ >= every_) {
      satAt_ = now;
      if (haS_) haS_->setValue((long)satellites());
    }
    if (haF_) haF_->setState(valid());  // sendet nur bei Wechsel
#endif
  }
  void idle() override {
    if (started_) uart_.end();
    started_ = false;
    if (asked_ && power_) power_->release();
    asked_ = false;
#if SY_HA
    // OTA/Safe-Mode: kein „Fix an“ stehen lassen (HA hält den letzten Zustand)
    if (haF_) haF_->setState(false);
#endif
  }

private:
#if defined(ESP8266)
  static constexpr uint16_t RX_BUF = 256;  // SoftwareSerial: RAM knapp; 9600 Bd = ~1 KB/s
#else
  static constexpr uint16_t RX_BUF = 1024;
#endif
  SyUart& uart_;
  uint8_t reset_;
  bool runHigh_, started_ = false, asked_ = false;
  uint32_t baud_;
  SyPower* power_;
  uint32_t every_, seenAt_ = 0, fixAt_ = 0, rxAt_ = 0;
  sy::Nmea nmea_;
  sy::NmeaWatch watch_{5000};
#if SY_HA
  HaDeviceTracker* haT_ = nullptr;
  HaSensor *haA_ = nullptr, *haS_ = nullptr, *haH_ = nullptr;
  HaBinarySensor* haF_ = nullptr;
  uint32_t repAt_ = 0, satAt_ = 0;
  bool sent_ = false;
#endif
};
