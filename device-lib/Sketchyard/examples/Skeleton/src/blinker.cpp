#include "blinker.h"

Blinker::Blinker(uint8_t pin, unsigned long intervalMs) : pin_(pin), interval_(intervalMs) {}

void Blinker::begin() {
  pinMode(pin_, OUTPUT);
}

void Blinker::update() {
  // timing via millis() instead of delay() – the cycle keeps running
  if (millis() - last_ < interval_) return;
  last_ = millis();
  state_ = !state_;
  digitalWrite(pin_, state_ ? HIGH : LOW);
}
