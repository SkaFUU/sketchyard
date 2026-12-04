#pragma once
// Blinker: blinks an LED at a fixed rate – never blocks.
#include "config.h"

class Blinker {
public:
  Blinker(uint8_t pin, unsigned long intervalMs);
  void begin();   // once in setup()
  void update();  // in every loop() pass

private:
  uint8_t pin_;
  unsigned long interval_;
  bool state_ = false;
  unsigned long last_ = 0;
};
