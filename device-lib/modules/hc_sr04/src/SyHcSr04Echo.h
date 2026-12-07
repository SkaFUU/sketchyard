// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// Echo state of the HC-SR04 shared with the interrupt. Independent of the sketch configuration,
// so the ESP32 interrupt can live in its own translation unit (SyHcSr04Isr.cpp).
#include <Arduino.h>

namespace sy {

/** Echo state shared with the interrupt; layout independent of the sketch configuration. */
struct EchoPulse {
  volatile uint32_t rise = 0, width = 0;
  volatile bool high = false, done = false;
  uint8_t pin = 0;
};

#if defined(ESP32)
// ESP32: defined in SyHcSr04Isr.cpp (an inline IRAM function in a header can fail to link on Xtensa).
// IRAM_ATTR only at the definition: twice gives two different sections (warning).
void echoIsr(void* p);
#else
#if defined(ESP8266)
inline void IRAM_ATTR echoIsr(void* p)
#else
inline void echoIsr(void* p)
#endif
{
  EchoPulse* e = static_cast<EchoPulse*>(p);
  uint32_t t = micros();
  if (digitalRead(e->pin)) {
    e->rise = t;
    e->high = true;
  } else if (e->high) {
    e->width = t - e->rise;
    e->high = false;
    e->done = true;
  }
}
#endif

}  // namespace sy
