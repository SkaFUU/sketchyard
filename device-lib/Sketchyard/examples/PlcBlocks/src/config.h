#pragma once
// Start values. Values from the device definition (parameters) take precedence.
// Pins: pin table (device → I/O), rows LEVEL, FLOAT, PART, PUMP, LAMP.
#include <Arduino.h>
#if __has_include("../sketchyard_config.h")
#include "../sketchyard_config.h"
#endif

// pump on from this level (%) …
#ifndef PUMP_ON_PCT
#define PUMP_ON_PCT 80
#endif
// … and off again at this level (%)
#ifndef PUMP_OFF_PCT
#define PUMP_OFF_PCT 20
#endif
// float switch must be on this long before it counts as overflow (ms)
#ifndef OVERFLOW_MS
#define OVERFLOW_MS 3000
#endif
// pieces per batch – changeable in HA
#ifndef BATCH_SIZE
#define BATCH_SIZE 50
#endif
