#pragma once
// Pins and times. Values from the device definition (parameters) take precedence.
#include <Arduino.h>
#if __has_include("../sketchyard_config.h")
#include "../sketchyard_config.h"
#endif

#ifndef FW_VERSION
#define FW_VERSION "0.0.0"
#endif

// outputs (relays)
// ►► polarity: 0 = active LOW (most ready-made relay modules), 1 = active HIGH
#ifndef OUTPUT_ACTIVE_HIGH
#define OUTPUT_ACTIVE_HIGH 0
#endif
#ifndef PUMP_PIN
#define PUMP_PIN 5
#endif
#ifndef VALVE1_PIN
#define VALVE1_PIN 4
#endif
#if defined(CONFIG_IDF_TARGET_ESP32C3)  // C3: GPIO 11–17 belong to the flash
#define DEFAULT_V2 10
#define DEFAULT_START 6
#define DEFAULT_STOP 7
#else
#define DEFAULT_V2 14
#define DEFAULT_START 13
#define DEFAULT_STOP 12
#endif
#ifndef VALVE2_PIN
#define VALVE2_PIN DEFAULT_V2
#endif

// push buttons to GND (internal pull-up). An emergency stop belongs in the hardware, not here!
#ifndef START_PIN
#define START_PIN DEFAULT_START
#endif
#ifndef STOP_PIN
#define STOP_PIN DEFAULT_STOP
#endif

// times
#ifndef PRERUN_MS
#define PRERUN_MS 3000      // valve 1 opens before the pump runs
#endif
#ifndef RELIEF_MS
#define RELIEF_MS 3000      // pump off, valve 2 still open
#endif
#ifndef CIRCUIT1_MIN
#define CIRCUIT1_MIN 10     // start values, adjustable in HA
#endif
#ifndef CIRCUIT2_MIN
#define CIRCUIT2_MIN 10
#endif
