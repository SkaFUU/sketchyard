#pragma once
// Pins and start values. Values from the device definition (parameters) take precedence.
#include <Arduino.h>
#if __has_include("../sketchyard_config.h")
#include "../sketchyard_config.h"
#endif

#ifndef FW_VERSION
#define FW_VERSION "0.0.0"
#endif

// output (relay for heating/fan)
#ifndef OUTPUT_PIN
#define OUTPUT_PIN 5
#endif
// ►► polarity: 0 = active LOW (most ready-made relay modules), 1 = active HIGH
#ifndef OUTPUT_ACTIVE_HIGH
#define OUTPUT_ACTIVE_HIGH 0
#endif

// 1 = temperature is simulated (runs without hardware), 0 = analog input MEASURE_PIN
#ifndef SIMULATION
#define SIMULATION 1
#endif
// analog input: transmitter 0…3.3 V = MEASURE_MIN…MEASURE_MAX °C
#ifndef MEASURE_PIN
#define MEASURE_PIN A0   // ESP8266 A0, Pico GP26, ESP32 GPIO36 / C3 GPIO0 (ESP32: only ADC1 pins with WiFi)
#endif
#ifndef MEASURE_MIN
#define MEASURE_MIN -20.0f
#endif
#ifndef MEASURE_MAX
#define MEASURE_MAX 80.0f
#endif

// start values – apply until HA delivers the stored values (or without network)
#ifndef START_SETPOINT
#define START_SETPOINT 20.0f
#endif
#ifndef START_HYSTERESIS
#define START_HYSTERESIS 1.0f
#endif
#ifndef START_MODE
#define START_MODE 1   // 0 = off, 1 = auto, 2 = manual on
#endif
