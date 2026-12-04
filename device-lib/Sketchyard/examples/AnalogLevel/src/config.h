#pragma once
// Start values of the calibration (apply until HA delivers others). Values from the device
// definition (parameters) take precedence. Pin, filter and measuring interval: pin table (device → I/O).
#include <Arduino.h>
#if __has_include("../sketchyard_config.h")
#include "../sketchyard_config.h"
#endif

// raw values with an empty and a full tank (0 … 4095, ESP8266 0 … 1023)
#ifndef RAW_EMPTY
#define RAW_EMPTY 0
#endif
#ifndef RAW_FULL
#if defined(ESP8266)
#define RAW_FULL 1023
#else
#define RAW_FULL 4095
#endif
#endif
// warning in the log when the value is this many percent above "full"
#ifndef WARN_ABOVE
#define WARN_ABOVE 5
#endif
