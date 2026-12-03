#pragma once
// Pins und Startwerte. Werte aus der Gerätedefinition (Parameter) haben Vorrang.
#include <Arduino.h>
#if __has_include("../sketchyard_config.h")
#include "../sketchyard_config.h"
#endif

#ifndef FW_VERSION
#define FW_VERSION "0.0.0"
#endif

// S0-Eingang (S0+ an den Pin, S0− an GND; interner Pull-up)
#ifndef S0_PIN
#define S0_PIN 4
#endif
// Impulse pro kWh – steht auf dem Zähler (z. B. „1000 imp/kWh“); in HA änderbar
#ifndef IMPULSE_PRO_KWH
#define IMPULSE_PRO_KWH 1000
#endif
// Nach einem Impuls so lange nichts zählen (S0-Impuls ist ≥ 30 ms lang)
#ifndef S0_SPERR_MS
#define S0_SPERR_MS 50
#endif
// Wie oft an HA melden
#ifndef MELDE_S
#define MELDE_S 10
#endif
