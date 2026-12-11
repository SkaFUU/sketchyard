#pragma once
// Start values. Values from the device definition (parameters) take precedence.
#include <Arduino.h>
#if __has_include("../sketchyard_config.h")
#include "../sketchyard_config.h"
#endif

// analog input (potentiometer or sensor 0 … 3.3 V)
#ifndef SENSOR_PIN
#define SENSOR_PIN A0
#endif
// one sample every … µs on the second core (1000 = 1 kHz)
#ifndef SAMPLE_US
#define SAMPLE_US 1000
#endif
// how often to report to HA
#ifndef REPORT_S
#define REPORT_S 10
#endif
