#pragma once
// Pins und Startwerte. Werte aus der Gerätedefinition (Parameter) haben Vorrang.
#include <Arduino.h>
#if __has_include("../sketchyard_config.h")
#include "../sketchyard_config.h"
#endif

#ifndef FW_VERSION
#define FW_VERSION "0.0.0"
#endif

#ifndef RELAIS_PIN
#define RELAIS_PIN 5
#endif
// ►► Polarität: 0 = aktiv LOW (die meisten fertigen Relaismodule), 1 = aktiv HIGH
#ifndef RELAIS_AKTIV_HIGH
#define RELAIS_AKTIV_HIGH 0
#endif
// Zustand nach dem Einschalten, bis HA den gespeicherten Zustand liefert
#ifndef RELAIS_START
#define RELAIS_START false
#endif

// Taster vor Ort gegen GND (interner Pull-up)
#ifndef TASTER_PIN
#define TASTER_PIN 4
#endif
