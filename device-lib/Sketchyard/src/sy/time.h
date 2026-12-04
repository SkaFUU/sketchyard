// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// Baustein time: Uhrzeit per NTP (Ersatz: MQTT-Topic sketchyard/time von der App), Zeitzone als
// POSIX-Regel (Sommer-/Winterzeit), Sonnenzeiten aus Koordinaten.
//   SY_TIME_TZ   POSIX-Regel, z. B. "CET-1CEST,M3.5.0,M10.5.0/3" (die App setzt sie aus dem Namen)
//   SY_NTP1/2    NTP-Server (Standard pool.ntp.org)
//   SY_LAT/LON   Koordinaten in Grad (optional, für Sonnenzeiten)
// „Gültig“ erst nach einer Synchronisation seit dem Start – vorher sollen Schaltzeiten nicht auslösen.
#include <Arduino.h>
#include <time.h>
#include <sys/time.h>
#include "sun.h"
#if defined(ESP32)
#include <esp_sntp.h>
#elif defined(ESP8266)
#include <coredecls.h>
#endif

#ifndef SY_TIME_TZ
#define SY_TIME_TZ "UTC0"
#endif
#ifndef SY_NTP1
#define SY_NTP1 "pool.ntp.org"
#endif

/** Ortszeit. weekday: 1 = Montag … 7 = Sonntag (wie DIN/ISO). */
struct SyTime {
  bool valid = false;
  uint16_t year = 0;
  uint8_t month = 0, day = 0, hour = 0, minute = 0, second = 0, weekday = 0;
  uint16_t dayMinute = 0;  // Minuten seit Mitternacht (0–1439), praktisch für Schaltzeiten
  uint32_t epoch = 0;      // Sekunden seit 1970 (UTC)
  int16_t utcOffset = 0;   // Minuten, Sommerzeit eingerechnet
};

namespace sy {

static constexpr uint32_t TIME_MIN_EPOCH = 1735689600u;  // 2025-01-01: davor ist die Uhr nicht gestellt

class Clock {
public:
  void begin() {
    setenv("TZ", SY_TIME_TZ, 1);
    tzset();
#if defined(ESP32)
    sntp_set_time_sync_notification_cb([](struct timeval*) { synced(); });
#elif defined(ESP8266)
    settimeofday_cb([](bool fromSntp) {
      if (fromSntp) synced();
    });
#elif defined(ARDUINO_ARCH_RP2040)
    // Uhr läuft ggf. über einen Neustart weiter – zurücksetzen, damit „gestellt“ = neu synchronisiert
    struct timeval tv = {0, 0};
    settimeofday(&tv, nullptr);
#endif
  }
  /** Netzwerk ist da: NTP starten (einmal; die Plattform wiederholt selbst). */
  void netUp() {
    if (ntpUp_) return;
    ntpUp_ = true;
#if defined(ESP32)
#ifdef SY_NTP2
    configTzTime(SY_TIME_TZ, SY_NTP1, SY_NTP2);
#else
    configTzTime(SY_TIME_TZ, SY_NTP1);
#endif
#elif defined(ESP8266)
#ifdef SY_NTP2
    configTime(SY_TIME_TZ, SY_NTP1, SY_NTP2);
#else
    configTime(SY_TIME_TZ, SY_NTP1);
#endif
#elif defined(ARDUINO_ARCH_RP2040)
#ifdef SY_NTP2
    NTP.begin(SY_NTP1, SY_NTP2);
#else
    NTP.begin(SY_NTP1);
#endif
#endif
  }
  void loop() {
#if defined(ARDUINO_ARCH_RP2040)
    if (!syncMs() && (uint32_t)::time(nullptr) > TIME_MIN_EPOCH) synced();
#endif
  }
  /** Zeit aus MQTT (Sekunden UTC) – nur wenn NTP fehlt oder länger als 1 h her ist. */
  void fromMqtt(const char* payload) {
    uint32_t e = strtoul(payload, nullptr, 10);
    if (e < TIME_MIN_EPOCH) return;
    if (syncMs() && millis() - syncMs() < 3600000UL) return;
    struct timeval tv = {(time_t)e, 0};
    settimeofday(&tv, nullptr);
    synced(false);
  }

  bool valid() const { return syncMs() != 0 && (uint32_t)::time(nullptr) > TIME_MIN_EPOCH; }
  /** Sekunden seit der letzten Synchronisation (0xFFFFFFFF = noch nie). */
  uint32_t sinceSync() const { return syncMs() ? (millis() - syncMs()) / 1000 : 0xFFFFFFFFu; }
  /** Wie zuletzt gestellt: "ntp", "mqtt" oder "" */
  const char* source() const { return syncMs() ? (fromNtp() ? "ntp" : "mqtt") : ""; }
  /** Zähler der Synchronisationen (ändert sich bei jeder neuen). */
  uint32_t syncs() const { return countRef(); }

  SyTime now() const {
    SyTime t;
    time_t e = ::time(nullptr);
    struct tm lt;
    localtime_r(&e, &lt);
    t.valid = valid();
    t.epoch = (uint32_t)e;
    t.year = lt.tm_year + 1900;
    t.month = lt.tm_mon + 1;
    t.day = lt.tm_mday;
    t.hour = lt.tm_hour;
    t.minute = lt.tm_min;
    t.second = lt.tm_sec;
    t.weekday = lt.tm_wday == 0 ? 7 : lt.tm_wday;
    t.dayMinute = lt.tm_hour * 60 + lt.tm_min;
    struct tm ut;
    gmtime_r(&e, &ut);
    int d = (lt.tm_yday - ut.tm_yday);  // Tageswechsel zwischen Orts- und UTC-Zeit
    if (d > 1) d = -1;
    if (d < -1) d = 1;
    t.utcOffset = (int16_t)(d * 1440 + (lt.tm_hour - ut.tm_hour) * 60 + (lt.tm_min - ut.tm_min));
    return t;
  }

  /** Sonnenzeiten heute (Minuten seit Mitternacht, -1 = keine Koordinaten / Polartag/-nacht). */
  SunTimes sun() {
#if defined(SY_LAT) && defined(SY_LON)
    SyTime t = now();
    if (!t.valid) return SunTimes{};
    uint32_t key = (uint32_t)t.year * 400 + t.month * 32 + t.day;
    if (key != sunKey_) {
      sun_ = sunTimes(t.year, t.month, t.day, (double)(SY_LAT), (double)(SY_LON), t.utcOffset);
      sunKey_ = key;
    }
    return sun_;
#else
    return SunTimes{};
#endif
  }

private:
  bool ntpUp_ = false;
  SunTimes sun_;
  uint32_t sunKey_ = 0;
  // Synchronisation kommt aus Rückrufen der Plattform (statisch, ohne Objekt)
  static uint32_t& syncRef() {
    static uint32_t s = 0;
    return s;
  }
  static bool& ntpRef() {
    static bool n = false;
    return n;
  }
  static uint32_t& countRef() {
    static uint32_t c = 0;
    return c;
  }
  static uint32_t syncMs() { return syncRef(); }
  static bool fromNtp() { return ntpRef(); }
  static void synced(bool ntp = true) {
    uint32_t m = millis();
    syncRef() = m ? m : 1;
    ntpRef() = ntp;
    countRef()++;
  }
};

}  // namespace sy
