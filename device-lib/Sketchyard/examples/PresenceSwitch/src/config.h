#pragma once
// Start values. Values from the device definition (parameters) take precedence.
#include <Arduino.h>
#if __has_include("../sketchyard_config.h")
#include "../sketchyard_config.h"
#endif

#ifndef FW_VERSION
#define FW_VERSION "0.0.0"
#endif

// start values - apply until Home Assistant delivers the stored values (or without network)
#ifndef START_RUN_ON_S
#define START_RUN_ON_S 60   // run-on time in s (5 ... 1800)
#endif
#ifndef START_MODE
#define START_MODE 0        // 0 = auto, 1 = on, 2 = off
#endif
