// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// Schneller WLAN-Wiederanschluss nach dem Tiefschlaf (A26b/F3): Kanal und BSSID des zuletzt verbundenen AP
// liegen nur im RTC-Speicher (überlebt Tiefschlaf und Reset, nicht das Einschalten) – nie im Flash/NVS,
// nie im Log. Beim Aufwachen direkt dorthin verbinden statt erst alle Kanäle abzusuchen (~6 s am C3).
// Klappt das nicht in kurzer Zeit, wird der Eintrag gelöscht und normal gesucht.
// Ein Eintrag gilt nur für dieselben Zugangsdaten (Prüfwert über den WLAN-Namen, nicht der Name selbst).
#include <stddef.h>
#include <stdint.h>
#include <string.h>

namespace sy {
namespace wfast {

static constexpr uint32_t MAGIC = 0x53594631;  // "SYF1"

struct Rec {
  uint32_t magic;
  uint32_t tag;  // Prüfwert über den WLAN-Namen
  uint8_t bssid[6];
  uint8_t ch, ci;  // Kanal, Index der Zugangsdaten
  uint32_t sum;
};

inline uint32_t fnv(const void* p, size_t n, uint32_t h = 2166136261u) {
  const uint8_t* b = static_cast<const uint8_t*>(p);
  for (size_t i = 0; i < n; i++) h = (h ^ b[i]) * 16777619u;
  return h;
}
inline uint32_t tagOf(const char* ssid) { return fnv(ssid, ssid ? strlen(ssid) : 0) | 1; }
inline uint32_t sumOf(const Rec& r) { return fnv(&r, offsetof(Rec, sum)) ^ 0xA5A5A5A5u; }

inline void clear(Rec& r) { memset(&r, 0, sizeof r); }
inline void save(Rec& r, const char* ssid, uint8_t ci, uint8_t ch, const uint8_t* bssid) {
  clear(r);
  if (!bssid || ch < 1 || ch > 14) return;
  r.magic = MAGIC;
  r.tag = tagOf(ssid);
  memcpy(r.bssid, bssid, 6);
  r.ch = ch;
  r.ci = ci;
  r.sum = sumOf(r);
}
/** Gültig für diese Zugangsdaten? (Einschalten: RTC-Inhalt zufällig → Magic/Prüfsumme falsch) */
inline bool valid(const Rec& r, const char* ssid, uint8_t ci) {
  return r.magic == MAGIC && r.sum == sumOf(r) && r.ch >= 1 && r.ch <= 14 && r.ci == ci && r.tag == tagOf(ssid) && ssid && *ssid;
}

}  // namespace wfast
}  // namespace sy
