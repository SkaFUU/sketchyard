#include "blinker.h"

Blinker::Blinker(uint8_t pin, unsigned long intervalMs) : pin_(pin), interval_(intervalMs) {}

void Blinker::begin() {
  pinMode(pin_, OUTPUT);
}

void Blinker::update() {
  // Zeit über millis() statt delay() – der Zyklus läuft weiter
  if (millis() - last_ < interval_) return;
  last_ = millis();
  state_ = !state_;
  digitalWrite(pin_, state_ ? HIGH : LOW);
}
