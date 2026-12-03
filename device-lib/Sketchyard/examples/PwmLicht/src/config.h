#pragma once
// Dimm-Verhalten. Werte aus der Gerätedefinition (Parameter) haben Vorrang.
// Pins, PWM-Frequenz und Startverhalten: Pin-Tabelle (Gerät → E/A).
#include <Arduino.h>
#if __has_include("../sketchyard_config.h")
#include "../sketchyard_config.h"
#endif

// beim Halten alle SCHRITT_MS um SCHRITT_PCT heller/dunkler (4 % / 150 ms → ganz hoch in ~4 s)
#ifndef SCHRITT_PCT
#define SCHRITT_PCT 4
#endif
#ifndef SCHRITT_MS
#define SCHRITT_MS 150
#endif
// dunkler als das geht es mit dem Taster nicht (ganz aus: kurz drücken)
#ifndef MIN_PCT
#define MIN_PCT 5
#endif
