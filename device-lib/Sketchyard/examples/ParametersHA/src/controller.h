#pragma once
// Controller: on/off controller with hysteresis (heating). Parameters are public like in a function
// block; HA writes them via the callbacks in the main file.
#include "config.h"
#include <SketchyardPLC.h>
#include "output.h"

class Controller {
public:
  enum Mode : int8_t { Off = 0, Auto = 1, ManualOn = 2 };
  float setpoint = START_SETPOINT;
  float hysteresis = START_HYSTERESIS;
  Mode mode = (Mode)START_MODE;

  void begin();
  /** mqtt: connected to the broker (for "the parameters have arrived") */
  void update(bool mqtt);
  float actual() const { return actual_; }
  bool output() const { return on_; }
  bool ready() const { return ready_; }

private:
  Output relay_{OUTPUT_PIN, OUTPUT_ACTIVE_HIGH};
  float actual_ = 0;
  bool on_ = false, ready_ = false;
  uint32_t lastMeasure_ = 0;
  plc::TON afterConnect_, noNetwork_;
  void measure();
};
