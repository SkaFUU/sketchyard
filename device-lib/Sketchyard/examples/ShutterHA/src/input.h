#pragma once
// Input: digital input to GND, debounced, with edges – like TON + R_TRIG in a PLC.
#include "config.h"
#include <SketchyardPLC.h>

class Input {
public:
  Input(uint8_t pin, uint32_t debounceMs) : pin_(pin), ms_(debounceMs) {}
  void begin() { pinMode(pin_, INPUT_PULLUP); }
  void update() {
    bool raw = digitalRead(pin_) == LOW;  // pressed = LOW (pull-up)
    bool on = on_(raw, ms_);              // "on" only after ms_ stable
    bool off = off_(!raw, ms_);           // "off" only after ms_ stable
    if (on) state_ = true;
    if (off) state_ = false;
    rising_ = rt_(state_);
    falling_ = ft_(state_);
  }
  bool is() const { return state_; }            // debounced state
  bool rising() const { return rising_; }       // for one pass after pressing
  bool falling() const { return falling_; }     // for one pass after releasing

private:
  uint8_t pin_;
  uint32_t ms_;
  plc::TON on_, off_;
  plc::R_TRIG rt_;
  plc::F_TRIG ft_;
  bool state_ = false, rising_ = false, falling_ = false;
};
