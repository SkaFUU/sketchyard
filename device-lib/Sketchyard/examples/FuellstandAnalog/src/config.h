#pragma once
// Startwerte der Kalibrierung (gelten, bis HA andere liefert). Werte aus der Gerätedefinition
// (Parameter) haben Vorrang. Pin, Filter und Messintervall: Pin-Tabelle (Gerät → E/A).
#include <Arduino.h>
#if __has_include("../sketchyard_config.h")
#include "../sketchyard_config.h"
#endif

// Rohwerte bei leerem und vollem Tank (0 … 4095, ESP8266 0 … 1023)
#ifndef ROH_LEER
#define ROH_LEER 0
#endif
#ifndef ROH_VOLL
#if defined(ESP8266)
#define ROH_VOLL 1023
#else
#define ROH_VOLL 4095
#endif
#endif
// Warnung im Log, wenn der Wert so viele Prozent über „voll“ liegt
#ifndef WARN_UEBER
#define WARN_UEBER 5
#endif
