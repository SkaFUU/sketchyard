#pragma once
// Pins and times. Values from the device definition (parameters) take precedence.
#include <Arduino.h>
#if __has_include("../sketchyard_config.h")
#include "../sketchyard_config.h"
#endif

#ifndef FW_VERSION
#define FW_VERSION "0.0.0"
#endif

// motor relays. Interlock them electrically as well (change-over wiring)!
#ifndef UP_PIN
#define UP_PIN 5
#endif
#ifndef DOWN_PIN
#define DOWN_PIN 4
#endif
// ►► polarity of the motor relays: 0 = active LOW (most ready-made relay modules), 1 = active HIGH
#ifndef MOTOR_ACTIVE_HIGH
#define MOTOR_ACTIVE_HIGH 0
#endif

// push buttons on site to GND (internal pull-up)
#if defined(CONFIG_IDF_TARGET_ESP32C3)  // C3: GPIO 11–17 belong to the flash
#define BUTTON_DEFAULT_UP 6
#define BUTTON_DEFAULT_DOWN 7
#else
#define BUTTON_DEFAULT_UP 14
#define BUTTON_DEFAULT_DOWN 13
#endif
#ifndef BUTTON_UP_PIN
#define BUTTON_UP_PIN BUTTON_DEFAULT_UP
#endif
#ifndef BUTTON_DOWN_PIN
#define BUTTON_DOWN_PIN BUTTON_DEFAULT_DOWN
#endif

// time from fully closed to fully open (stop and measure)
#ifndef RUN_TIME_MS
#define RUN_TIME_MS 20000
#endif
// time until the slats have turned from closed to open; 0 = shutter without slats
#ifndef TILT_TIME_MS
#define TILT_TIME_MS 1500
#endif
// pause when changing direction (protects motor and relays)
#ifndef CHANGEOVER_MS
#define CHANGEOVER_MS 500
#endif
