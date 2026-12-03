#pragma once
// Pins, Zeiten und Startwerte an einer Stelle (wie eine Symboltabelle).
// Werte je Gerät kommen aus der Gerätedefinition (Parameter → sketchyard_config.h, wird beim
// Bauen erzeugt). Was dort fehlt, bekommt hier einen Standardwert.
#include <Arduino.h>
#if __has_include("../sketchyard_config.h")
#include "../sketchyard_config.h"
#endif

#ifndef FW_VERSION
#define FW_VERSION "0.0.0"
#endif

// Status-LED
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

// Taster gegen GND (interner Pull-up)
#ifndef TASTER_PIN
#define TASTER_PIN 4
#endif
#ifndef ENTPRELL_MS
#define ENTPRELL_MS 30
#endif
