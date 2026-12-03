#pragma once
// Blinker: lässt eine LED im Takt blinken – blockiert nie.
#include "config.h"

class Blinker {
public:
  Blinker(uint8_t pin, unsigned long intervalMs);
  void begin();   // einmal in setup()
  void update();  // in jedem loop()-Durchlauf

private:
  uint8_t pin_;
  unsigned long interval_;
  bool state_ = false;
  unsigned long last_ = 0;
};
