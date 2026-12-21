// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// SY_WATCH / SY_WATCH_RW: Variablen in der Live-Wertetabelle der App (sy/watch.h).
// Sketchyard.h bindet diese Datei schon ein; Module (src/*.cpp) binden sie selbst ein:
//   #include "../sketchyard_config.h"
//   #include <SketchyardWatch.h>
//   static float pegel;  SY_WATCH(pegel, "Pegel");
// Nur globale oder static Variablen. Keine Passwörter/Schlüssel (Klartext über MQTT).
// Geht mit MQTT übers Netz (Baustein logs, status oder ha); nicht über LoRa, nicht auf AVR.

#if !defined(SKETCHYARD) && __has_include("sketchyard_config.h")
#include "sketchyard_config.h"
#endif

#define SY_WATCH_CAT2_(a, b) a##b
#define SY_WATCH_CAT_(a, b) SY_WATCH_CAT2_(a, b)

#if defined(SY_LORA) && SY_LORA
#define SY_WATCH_WHY_ "SY_WATCH: not on LoRa devices (airtime) - only devices with WiFi/Ethernet"
#elif defined(__AVR__)
#define SY_WATCH_WHY_ "SY_WATCH: not on AVR boards (Arduino Mega/Uno) in this version - use an ESP32, ESP8266 or Pico W"
#elif !((defined(SY_LOGS) && SY_LOGS) || (defined(SY_STATUS) && SY_STATUS) || (defined(SY_HA) && SY_HA))
#define SY_WATCH_WHY_ "SY_WATCH: needs the connection to the broker - switch on the block logs, status or ha"
#endif

#ifndef SY_WATCH_WHY_
#define SY_WATCH_ON 1
#include "sy/watch.h"
#define SY_WATCH(var, name) static sy::watch::Reg SY_WATCH_CAT_(syWatch_, __COUNTER__)(var, name)
#define SY_WATCH_RW(var, name, mn, mx) static sy::watch::Reg SY_WATCH_CAT_(syWatch_, __COUNTER__)(var, name, (float)(mn), (float)(mx))
#else
#define SY_WATCH_ON 0
/** Ohne passende Verbindung: eine klare Meldung statt Folgefehlern. */
struct SyWatchOff_ {
  template <class T>
  struct F {
    static constexpr bool v = false;
  };
  template <class T>
  SyWatchOff_(T&, const char*) {
    static_assert(F<T>::v, SY_WATCH_WHY_);
  }
  template <class T>
  SyWatchOff_(T&, const char*, float, float) {
    static_assert(F<T>::v, SY_WATCH_WHY_);
  }
};
#define SY_WATCH(var, name) static SyWatchOff_ SY_WATCH_CAT_(syWatch_, __COUNTER__)(var, name)
#define SY_WATCH_RW(var, name, mn, mx) static SyWatchOff_ SY_WATCH_CAT_(syWatch_, __COUNTER__)(var, name, (float)(mn), (float)(mx))
#endif
