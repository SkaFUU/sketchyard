// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
// Host-Test: Flash bleibt über „Neustarts“ des Prüfstands erhalten.
#pragma once
#include <stdint.h>
#include <map>
#include <string>
inline std::map<std::string, uint32_t> fakeNvs;
struct Preferences {
  bool begin(const char*, bool) { return true; }
  uint32_t getULong(const char* k, uint32_t d) { return fakeNvs.count(k) ? fakeNvs[k] : d; }
  size_t putULong(const char* k, uint32_t v) { return fakeNvs[k] = v, 4; }
  bool remove(const char* k) { return fakeNvs.erase(k) > 0; }
};
