// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
#define HSPI 1
struct SPIClass {
  explicit SPIClass(int) {}
  void begin(int, int, int, int) {}
};
