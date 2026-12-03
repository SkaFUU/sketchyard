#pragma once
// Startwerte. Werte aus der Gerätedefinition (Parameter) haben Vorrang.
// Fühler und Fensterantriebe: Pin-Tabelle (Gerät → E/A).
#include <Arduino.h>
#if __has_include("../sketchyard_config.h")
#include "../sketchyard_config.h"
#endif

// Lüften ab (°C) – gilt, bis HA den gespeicherten Sollwert liefert
#ifndef SOLL_START
#define SOLL_START 26.0f
#endif
// Abstand zwischen „auf“ und „zu“ (K)
#ifndef HYSTERESE
#define HYSTERESE 2.0f
#endif
// so oft prüfen (s)
#ifndef PRUEF_S
#define PRUEF_S 30
#endif
