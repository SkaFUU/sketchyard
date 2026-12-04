#pragma once
// Pins and times. Values from the device definition (parameters) take precedence.
#include <Arduino.h>
#if __has_include("../sketchyard_config.h")
#include "../sketchyard_config.h"
#endif

#ifndef FW_VERSION
#define FW_VERSION "0.0.0"
#endif

// push buttons to GND (internal pull-up)
#ifndef BUTTON1_PIN
#define BUTTON1_PIN 4
#endif
#ifndef BUTTON2_PIN
#define BUTTON2_PIN 5
#endif

// the board LED is lit while a button is pressed
#ifndef LED_PIN
#ifdef LED_BUILTIN
#define LED_PIN LED_BUILTIN
#else
#define LED_PIN 2
#endif
#endif

#ifndef LONG_MS
#define LONG_MS 500  // a press this long or longer counts as long
#endif
#ifndef GAP_MS
#define GAP_MS 400   // max. gap between the presses of a double/triple press
#endif
