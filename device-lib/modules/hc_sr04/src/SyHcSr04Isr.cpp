// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
// ESP32: interrupt of the HC-SR04 echo (SyHcSr04) in its own translation unit – see SyHcSr04Echo.h.
#if defined(ESP32)
#include "SyHcSr04Echo.h"

namespace sy {

void IRAM_ATTR echoIsr(void* p) {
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

}  // namespace sy
#endif
