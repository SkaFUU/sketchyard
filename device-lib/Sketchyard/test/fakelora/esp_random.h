// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
#include <stdint.h>
inline uint32_t esp_random() {
  static uint32_t r = 0x1F2E3D4Cu;
  return r = r * 1664525u + 1013904223u;
}
