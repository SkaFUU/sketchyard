// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
// Host-Test: Namensauflösung, deren Antwort der Test bestimmt.
#pragma once
#include <stdint.h>
typedef int err_t;
#define ERR_OK 0
#define ERR_MEM -1
#define ERR_INPROGRESS -5
#define ERR_ARG -16
struct ip_addr_t {
  uint32_t addr;
};
#define ip_2_ip4(a) (a)
typedef void (*dns_found_callback)(const char*, const ip_addr_t*, void*);
err_t dns_gethostbyname(const char* host, ip_addr_t* a, dns_found_callback cb, void* arg);
