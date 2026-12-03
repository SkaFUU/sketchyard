#pragma once
// Startwerte. Werte aus der Gerätedefinition (Parameter) haben Vorrang.
// Pin, Sperrzeit und Sicherung des Zählerstands: Pin-Tabelle (Gerät → E/A), Zeile S0.
#include <Arduino.h>
#if __has_include("../sketchyard_config.h")
#include "../sketchyard_config.h"
#endif

// Impulse pro kWh – steht auf dem Zähler (z. B. „1000 imp/kWh“); in HA änderbar
#ifndef IMPULSE_PRO_KWH
#define IMPULSE_PRO_KWH 1000
#endif
// Wie oft an HA melden
#ifndef MELDE_S
#define MELDE_S 10
#endif
