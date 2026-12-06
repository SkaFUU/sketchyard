// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
// Host-Test für ha.h/mqtt.h: das kleine Fake-Arduino plus Print, delay, ltoa/ultoa.
#pragma once
#include "../fake/Arduino.h"
#include <stddef.h>
#include <stdlib.h>

inline void delay(uint32_t ms) { fakeNow += ms; }

inline char* ltoa(long v, char* b, int base) {
  (void)base;
  sprintf(b, "%ld", v);
  return b;
}
inline char* ultoa(unsigned long v, char* b, int base) {
  (void)base;
  sprintf(b, "%lu", v);
  return b;
}

class Print {
public:
  virtual ~Print() {}
  virtual size_t write(uint8_t b) = 0;
  virtual size_t write(const uint8_t* b, size_t n) {
    size_t k = 0;
    while (k < n && write(b[k])) k++;
    return k;
  }
};
