#pragma once
// Start values. Values from the device definition (parameters) take precedence.
// Sleep time, awake time and wake pin: device → Blocks → "Deep sleep".
#include <Arduino.h>
#if __has_include("../sketchyard_config.h")
#include "../sketchyard_config.h"
#endif

// analog pin with the voltage divider (ESP8266: always A0)
#ifndef BAT_PIN
#if defined(ESP8266)
#define BAT_PIN A0
#elif defined(CONFIG_IDF_TARGET_ESP32C3) || defined(CONFIG_IDF_TARGET_ESP32C6)
#define BAT_PIN 0
#elif defined(CONFIG_IDF_TARGET_ESP32S2) || defined(CONFIG_IDF_TARGET_ESP32S3)
#define BAT_PIN 1
#else
#define BAT_PIN 34
#endif
#endif

// battery voltage = pin voltage × BAT_FACTOR (divider 1:1 → 2.0)
#ifndef BAT_FACTOR
#define BAT_FACTOR 2.0f
#endif

// ESP8266 only: voltage at A0 for the full ADC value, in mV
// (bare module 1000; NodeMCU/D1 mini have their own divider → 3200)
#ifndef BAT_ADC_FULL_MV
#define BAT_ADC_FULL_MV 3200
#endif
