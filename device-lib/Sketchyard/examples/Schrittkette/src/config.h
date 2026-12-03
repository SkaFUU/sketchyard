#pragma once
// Pins und Zeiten. Werte aus der Gerätedefinition (Parameter) haben Vorrang.
#include <Arduino.h>
#if __has_include("../sketchyard_config.h")
#include "../sketchyard_config.h"
#endif

#ifndef FW_VERSION
#define FW_VERSION "0.0.0"
#endif

// Ausgänge (Relais)
// ►► Polarität: 0 = aktiv LOW (die meisten fertigen Relaismodule), 1 = aktiv HIGH
#ifndef AUSGANG_AKTIV_HIGH
#define AUSGANG_AKTIV_HIGH 0
#endif
#ifndef PUMPE_PIN
#define PUMPE_PIN 5
#endif
#ifndef VENTIL1_PIN
#define VENTIL1_PIN 4
#endif
#if defined(CONFIG_IDF_TARGET_ESP32C3)  // C3: GPIO 11–17 gehören dem Flash
#define STD_V2 10
#define STD_START 6
#define STD_STOPP 7
#else
#define STD_V2 14
#define STD_START 13
#define STD_STOPP 12
#endif
#ifndef VENTIL2_PIN
#define VENTIL2_PIN STD_V2
#endif

// Taster gegen GND (interner Pull-up). Not-Aus gehört in die Hardware, nicht hierher!
#ifndef START_PIN
#define START_PIN STD_START
#endif
#ifndef STOPP_PIN
#define STOPP_PIN STD_STOPP
#endif

// Zeiten
#ifndef VORLAUF_MS
#define VORLAUF_MS 3000     // Ventil 1 öffnet, bevor die Pumpe läuft
#endif
#ifndef DRUCKABBAU_MS
#define DRUCKABBAU_MS 3000  // Pumpe aus, Ventil 2 noch offen
#endif
#ifndef KREIS1_MIN
#define KREIS1_MIN 10       // Startwerte, in HA einstellbar
#endif
#ifndef KREIS2_MIN
#define KREIS2_MIN 10
#endif
