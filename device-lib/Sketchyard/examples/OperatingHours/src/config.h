#pragma once
// Start values. Values from the device definition (parameters) take precedence.
// Pin of the running signal: pin table (device → I/O), row RUNNING.
// How often changes are saved to flash: device → Blocks → "Persist variables" (default 60 s).
#include <Arduino.h>
#if __has_include("../sketchyard_config.h")
#include "../sketchyard_config.h"
#endif

// service interval in operating hours
#ifndef SERVICE_EVERY_H
#define SERVICE_EVERY_H 250
#endif
