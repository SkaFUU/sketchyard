#pragma once
// Pins, times and start values in one place (like a symbol table).
// Per-device values come from the device definition (parameters → sketchyard_config.h,
// generated when building). Anything missing there gets a default value here.
#include <Arduino.h>
#if __has_include("../sketchyard_config.h")
#include "../sketchyard_config.h"
#endif

#ifndef FW_VERSION
#define FW_VERSION "0.0.0"
#endif

// status LED
#ifndef LED_PIN
#ifdef LED_BUILTIN
#define LED_PIN LED_BUILTIN
#else
#define LED_PIN 2
#endif
#endif
#ifndef BLINK_MS
#define BLINK_MS 1000
#endif

// push button to GND (internal pull-up)
#ifndef BUTTON_PIN
#define BUTTON_PIN 4
#endif
#ifndef DEBOUNCE_MS
#define DEBOUNCE_MS 30
#endif
