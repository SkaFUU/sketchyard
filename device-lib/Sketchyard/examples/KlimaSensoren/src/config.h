#pragma once
// Schwellen der Kellerlüftung. Werte aus der Gerätedefinition (Parameter) haben Vorrang.
// Pins und Fühler: Pin-Tabelle (Gerät → E/A).
#include <Arduino.h>
#if __has_include("../sketchyard_config.h")
#include "../sketchyard_config.h"
#endif

// Lüfter ein, wenn im Keller so viel mehr Wasser in der Luft ist als draußen (g/m³) …
#ifndef DIFF_EIN
#define DIFF_EIN 1.5f
#endif
// … und aus, wenn der Unterschied unter diesen Wert fällt
#ifndef DIFF_AUS
#define DIFF_AUS 0.5f
#endif
// nur lüften, wenn der Keller wirklich feucht ist (% rel.)
#ifndef KELLER_MIN_RH
#define KELLER_MIN_RH 60
#endif
// bei Frost nicht lüften (°C außen)
#ifndef AUSSEN_MIN_C
#define AUSSEN_MIN_C 3
#endif
// so oft prüfen (s)
#ifndef PRUEF_S
#define PRUEF_S 60
#endif
