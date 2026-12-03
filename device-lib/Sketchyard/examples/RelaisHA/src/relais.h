#pragma once
// Relais: ein Ausgang mit wählbarer Polarität. Der Zustand gehört dem Modul.
#include "config.h"

class Relais {
public:
  Relais(uint8_t pin, bool aktivHigh) : pin_(pin), high_(aktivHigh) {}
  void begin(bool start) {
    pinMode(pin_, OUTPUT);
    setze(start);  // sofort danach (µs) – zu kurz, als dass ein Relais anzieht
  }
  void setze(bool ein) {
    ein_ = ein;
    digitalWrite(pin_, ein == high_ ? HIGH : LOW);
  }
  bool ist() const { return ein_; }

private:
  uint8_t pin_;
  bool high_, ein_ = false;
};
