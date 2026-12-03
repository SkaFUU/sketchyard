#pragma once
// Pins und Zeiten. Werte aus der Gerätedefinition (Parameter) haben Vorrang.
#include <Arduino.h>
#if __has_include("../sketchyard_config.h")
#include "../sketchyard_config.h"
#endif

#ifndef FW_VERSION
#define FW_VERSION "0.0.0"
#endif

// Taster gegen GND (interner Pull-up)
#ifndef TASTER1_PIN
#define TASTER1_PIN 4
#endif
#ifndef TASTER2_PIN
#define TASTER2_PIN 5
#endif

// Board-LED leuchtet, solange ein Taster gedrückt ist
#ifndef LED_PIN
#ifdef LED_BUILTIN
#define LED_PIN LED_BUILTIN
#else
#define LED_PIN 2
#endif
#endif

#ifndef LANG_MS
#define LANG_MS 500   // ab dieser Dauer gilt ein Druck als lang
#endif
#ifndef PAUSE_MS
#define PAUSE_MS 400  // max. Pause zwischen den Drücken eines Doppel-/Dreifachdrucks
#endif
