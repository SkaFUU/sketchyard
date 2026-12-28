// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
#include "dns.h"
err_t tcpip_callback(void (*fn)(void*), void* arg);
