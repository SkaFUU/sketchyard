#pragma once
// Thresholds of the basement ventilation. Values from the device definition (parameters) take precedence.
// Pins and sensors: pin table (device → I/O).
#include <Arduino.h>
#if __has_include("../sketchyard_config.h")
#include "../sketchyard_config.h"
#endif

// fan on when the basement air holds this much more water than outside (g/m³) …
#ifndef DIFF_ON
#define DIFF_ON 1.5f
#endif
// … and off when the difference falls below this value
#ifndef DIFF_OFF
#define DIFF_OFF 0.5f
#endif
// only ventilate if the basement is really damp (% rel.)
#ifndef BASEMENT_MIN_RH
#define BASEMENT_MIN_RH 60
#endif
// no ventilation when freezing (°C outdoor)
#ifndef OUTDOOR_MIN_C
#define OUTDOOR_MIN_C 3
#endif
// check this often (s)
#ifndef CHECK_S
#define CHECK_S 60
#endif
