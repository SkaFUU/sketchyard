// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
// ESP32: interrupt of the pulse counter (SyPulse) in its own translation unit – see sy/pulse.h.
#if defined(ESP32)
#include "sy/pulse.h"

namespace sy {

void IRAM_ATTR pulseIsr(void* p) {
  PulseCount* c = static_cast<PulseCount*>(p);
  uint32_t t = millis();
  if (c->seen && t - c->at < c->lock) return;
  c->gap = t - c->at;
  c->at = t;
  c->seen = true;
  c->n = c->n + 1;
}

}  // namespace sy
#endif
