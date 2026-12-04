#pragma once
// Output: digital output (relay, contactor, valve) with selectable polarity.
//   active LOW  = relay pulls in at LOW (most ready-made relay modules)
//   active HIGH = relay pulls in at HIGH (transistor stage, solid-state relay)
// begin() FIRST writes the idle level and THEN switches to output – the relay does not twitch at
// start. Until then the pin is an input (high impedance) – a module stays off then as well.
#include <Arduino.h>
#if defined(ESP32)
#include <driver/gpio.h>
#elif defined(ARDUINO_ARCH_RP2040)
#include <hardware/gpio.h>
#endif

class Output {
public:
  Output(uint8_t pin, bool activeHigh) : pin_(pin), high_(activeHigh) {}
  void begin(bool on = false) {
    on_ = on;
#if defined(ESP32)
    gpio_set_level((gpio_num_t)pin_, level(on) == HIGH ? 1 : 0);  // preset the level
    pinMode(pin_, OUTPUT);                                         // does not change the level
#elif defined(ARDUINO_ARCH_RP2040)
    pinMode(pin_, INPUT);          // pinMode(OUTPUT) would briefly output LOW
    digitalWrite(pin_, level(on));
    gpio_set_dir(pin_, true);      // drive only now
#else
    digitalWrite(pin_, level(on));
    pinMode(pin_, OUTPUT);
#endif
  }
  void set(bool on) {
    on_ = on;
    digitalWrite(pin_, level(on));
  }
  bool is() const { return on_; }

private:
  uint8_t pin_;
  bool high_, on_ = false;
  decltype(HIGH) level(bool on) const { return on == high_ ? HIGH : LOW; }
};
