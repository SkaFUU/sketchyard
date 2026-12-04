// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
// Host-Test Akku-Kennlinie (sy/battery.h).
//   g++ -std=gnu++17 -Wall -Wextra -I../src battery_test.cpp -o /tmp/battery_test && /tmp/battery_test
#include <math.h>
#include <stdio.h>
#include "sy/battery.h"

static int fails = 0, checks = 0;
#define CHECK(c)                                            \
  do {                                                      \
    checks++;                                               \
    if (!(c)) {                                             \
      fails++;                                              \
      printf("FEHLER %s:%d: %s\n", __FILE__, __LINE__, #c); \
    }                                                       \
  } while (0)

int main() {
  using sy::liionPercent;
  CHECK(liionPercent(4.25f) == 100 && liionPercent(4.20f) == 100);
  CHECK(liionPercent(3.0f) == 0 && liionPercent(3.30f) == 0 && liionPercent(NAN) == 0 && liionPercent(-1) == 0);
  CHECK(fabsf(liionPercent(3.81f) - 50) < 0.01f);
  CHECK(fabsf(liionPercent(4.04f) - 85) < 0.01f);  // Mitte zwischen 4,00 und 4,08
  // monoton steigend
  float last = -1;
  bool mono = true;
  for (float v = 3.2f; v <= 4.3f; v += 0.005f) {
    float p = liionPercent(v);
    mono = mono && p >= last && p >= 0 && p <= 100;
    last = p;
  }
  CHECK(mono);
  printf("%d Prüfungen, %d Fehler\n", checks, fails);
  return fails ? 1 : 0;
}
