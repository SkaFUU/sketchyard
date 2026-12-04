#pragma once
// Irrigation as a step sequence – structured like in a PLC (sequential function chart):
//   1. Transitions: condition met → next step (switch over the active step)
//   2. Actions: outputs depend ONLY on the active step (one place, no setting/resetting all over
//      the code)
//   3. Step time: plc::TON, runs from entering the step
#include "config.h"
#include <SketchyardPLC.h>
#include "output.h"

class Irrigation {
public:
  enum Step : uint8_t { Idle, Prerun, Circuit1, Circuit2, PressureRelief };
  uint32_t time1Ms = (uint32_t)CIRCUIT1_MIN * 60000UL;
  uint32_t time2Ms = (uint32_t)CIRCUIT2_MIN * 60000UL;

  void begin();
  /** start: start command (the edge is formed here), stop: has priority, back to idle at once */
  void update(bool start, bool stop);
  Step step() const { return s_; }
  const char* text() const;
  /** remaining time of the active step in seconds */
  uint32_t remainingS() const { return timer_.Q ? 0 : (timer_.PT - timer_.ET) / 1000; }

private:
  Step s_ = Idle;
  bool entered_ = true;  // step just entered → reset the step time
  plc::TON timer_;
  plc::R_TRIG startEdge_;
  Output pump_{PUMP_PIN, OUTPUT_ACTIVE_HIGH};
  Output valve1_{VALVE1_PIN, OUTPUT_ACTIVE_HIGH};
  Output valve2_{VALVE2_PIN, OUTPUT_ACTIVE_HIGH};
  void next(Step n) {
    s_ = n;
    entered_ = true;
  }
  void actions();
};
