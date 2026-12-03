#pragma once
// Pins und Zeiten. Werte aus der Gerätedefinition (Parameter) haben Vorrang.
#include <Arduino.h>
#if __has_include("../sketchyard_config.h")
#include "../sketchyard_config.h"
#endif

#ifndef FW_VERSION
#define FW_VERSION "0.0.0"
#endif

// Motor-Relais. Elektrisch zusätzlich verriegeln (Wechsler-Schaltung)!
#ifndef AUF_PIN
#define AUF_PIN 5
#endif
#ifndef AB_PIN
#define AB_PIN 4
#endif
// ►► Polarität der Motor-Relais: 0 = aktiv LOW (die meisten fertigen Relaismodule), 1 = aktiv HIGH
#ifndef MOTOR_AKTIV_HIGH
#define MOTOR_AKTIV_HIGH 0
#endif

// Taster vor Ort gegen GND (interner Pull-up)
#if defined(CONFIG_IDF_TARGET_ESP32C3)  // C3: GPIO 11–17 gehören dem Flash
#define TASTER_STD_AUF 6
#define TASTER_STD_AB 7
#else
#define TASTER_STD_AUF 14
#define TASTER_STD_AB 13
#endif
#ifndef TASTER_AUF_PIN
#define TASTER_AUF_PIN TASTER_STD_AUF
#endif
#ifndef TASTER_AB_PIN
#define TASTER_AB_PIN TASTER_STD_AB
#endif

// Zeit von ganz zu bis ganz auf (stoppen und messen)
#ifndef LAUFZEIT_MS
#define LAUFZEIT_MS 20000
#endif
// Zeit, bis die Lamellen von zu auf offen gedreht sind; 0 = Rollladen ohne Lamellen
#ifndef WENDEZEIT_MS
#define WENDEZEIT_MS 1500
#endif
// Pause beim Richtungswechsel (schont Motor und Relais)
#ifndef UMSCHALT_MS
#define UMSCHALT_MS 500
#endif
