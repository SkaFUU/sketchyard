#pragma once
// Start values. Values from the device definition (parameters) take precedence.
// Pin, lockout time and saving of the counter value: pin table (device → I/O), row S0.
#include <Arduino.h>
#if __has_include("../sketchyard_config.h")
#include "../sketchyard_config.h"
#endif

// pulses per kWh – printed on the meter (e.g. "1000 imp/kWh"); changeable in HA
#ifndef PULSES_PER_KWH
#define PULSES_PER_KWH 1000
#endif
// how often to report to HA
#ifndef REPORT_S
#define REPORT_S 10
#endif
