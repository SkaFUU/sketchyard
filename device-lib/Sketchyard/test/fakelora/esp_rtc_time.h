// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
#include "Arduino.h"
inline uint64_t esp_rtc_get_time_us() { return 1000000ull + fakeNow * 1000ull; }
