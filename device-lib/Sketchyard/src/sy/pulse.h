// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// Pulse counter state shared with the interrupt. Its layout does not depend on the sketch
// configuration, so the ISR can live in its own translation unit (sy_pulse_isr.cpp).
#include <Arduino.h>

namespace sy {

struct PulseCount {
  volatile uint32_t n = 0, at = 0, gap = 0;
  volatile bool seen = false;
  uint16_t lock = 0;
};

#if defined(ESP32)
// ESP32: defined in sy_pulse_isr.cpp. An inline IRAM function in a header can fail to link on
// Xtensa ("dangerous relocation: l32r: literal placed after use"). IRAM_ATTR only on the definition:
// each IRAM_ATTR gets its own section (.iram1.N), twice gives -Wattributes.
void pulseIsr(void* p);
#else
#if defined(ESP8266)
inline void IRAM_ATTR pulseIsr(void* p)
#else
inline void pulseIsr(void* p)
#endif
{
  PulseCount* c = static_cast<PulseCount*>(p);
  uint32_t t = millis();
  if (c->seen && t - c->at < c->lock) return;
  c->gap = t - c->at;
  c->at = t;
  c->seen = true;
  c->n = c->n + 1;
}
#endif

}  // namespace sy
