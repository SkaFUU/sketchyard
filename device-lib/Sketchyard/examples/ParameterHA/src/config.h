#pragma once
// Pins und Startwerte. Werte aus der Gerätedefinition (Parameter) haben Vorrang.
#include <Arduino.h>
#if __has_include("../sketchyard_config.h")
#include "../sketchyard_config.h"
#endif

#ifndef FW_VERSION
#define FW_VERSION "0.0.0"
#endif

// Ausgang (Relais für Heizung/Lüfter)
#ifndef AUSGANG_PIN
#define AUSGANG_PIN 5
#endif
// ►► Polarität: 0 = aktiv LOW (die meisten fertigen Relaismodule), 1 = aktiv HIGH
#ifndef AUSGANG_AKTIV_HIGH
#define AUSGANG_AKTIV_HIGH 0
#endif

// 1 = Temperatur wird simuliert (läuft ohne Hardware), 0 = Analogeingang MESS_PIN
#ifndef SIMULATION
#define SIMULATION 1
#endif
// Analogeingang: Messumformer 0…3,3 V = MESS_MIN…MESS_MAX °C
#ifndef MESS_PIN
#define MESS_PIN A0   // ESP8266 A0, Pico GP26, ESP32 GPIO36 / C3 GPIO0 (ESP32: nur ADC1-Pins mit WLAN)
#endif
#ifndef MESS_MIN
#define MESS_MIN -20.0f
#endif
#ifndef MESS_MAX
#define MESS_MAX 80.0f
#endif

// Startwerte – gelten, bis HA die gespeicherten Werte liefert (bzw. ohne Netzwerk)
#ifndef START_SOLLWERT
#define START_SOLLWERT 20.0f
#endif
#ifndef START_HYSTERESE
#define START_HYSTERESE 1.0f
#endif
#ifndef START_ART
#define START_ART 1   // 0 = Aus, 1 = Automatik, 2 = Hand ein
#endif
