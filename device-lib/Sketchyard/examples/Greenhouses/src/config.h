#pragma once
// Start values. Values from the device definition (parameters) take precedence.
// Sensors and window drives: pin table (device → I/O).
#include <Arduino.h>
#if __has_include("../sketchyard_config.h")
#include "../sketchyard_config.h"
#endif

// ventilate from (°C) – applies until HA delivers the stored setpoint
#ifndef SETPOINT_START
#define SETPOINT_START 26.0f
#endif
// gap between "open" and "closed" (K)
#ifndef HYSTERESIS
#define HYSTERESIS 2.0f
#endif
// check this often (s)
#ifndef CHECK_S
#define CHECK_S 30
#endif
