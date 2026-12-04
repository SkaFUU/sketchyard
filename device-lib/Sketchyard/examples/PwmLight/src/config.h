#pragma once
// Dimming behaviour. Values from the device definition (parameters) take precedence.
// Pins, PWM frequency and start behaviour: pin table (device → I/O).
#include <Arduino.h>
#if __has_include("../sketchyard_config.h")
#include "../sketchyard_config.h"
#endif

// while holding, every STEP_MS STEP_PCT brighter/darker (4 % / 150 ms → all the way up in ~4 s)
#ifndef STEP_PCT
#define STEP_PCT 4
#endif
#ifndef STEP_MS
#define STEP_MS 150
#endif
// the button does not dim darker than this (fully off: short press)
#ifndef MIN_PCT
#define MIN_PCT 5
#endif
