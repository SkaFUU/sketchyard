// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// Schneller WLAN-Wiederanschluss nach dem Tiefschlaf (A26b/F3, F4): Kanal und BSSID des zuletzt verbundenen AP
// liegen nur im RTC-Speicher (überlebt Tiefschlaf und Reset, nicht das Einschalten) – nie im Flash/NVS,
// nie im Log. Beim Aufwachen direkt dorthin verbinden statt erst alle Kanäle abzusuchen (~6 s am C3).
// Ein Eintrag gilt nur für dieselbe Firmware (Kennung, auch nach OTA) und dieselben Zugangsdaten (Prüfwert
// über den WLAN-Namen, nicht der Name selbst). Magic und Prüfsumme verwerfen Zufallsinhalt nach dem Einschalten.
// F4: Klappt der direkte Anschluss nicht, beim nächsten Aufwachen normal suchen; nach FAILS_MAX
// Fehlschlägen in Folge SKIP_LONG Aufwachen lang gar nicht (ein „veralteter“ AP kostet sonst jedes Mal Zeit).
#include <stddef.h>
#include <stdint.h>
#include <string.h>

namespace sy {
namespace wfast {

static constexpr uint32_t MAGIC = 0x53594632;  // "SYF2" (Aufbau mit Firmware-Kennung und Zähler)
static constexpr uint8_t FAILS_MAX = 2;
static constexpr uint8_t SKIP_LONG = 20;

struct Rec {
  uint32_t magic;
  uint32_t fw;   // Firmware-Kennung (sy::fwTag)
  uint32_t tag;  // Prüfwert über den WLAN-Namen; 0 = kein AP gespeichert
  uint8_t bssid[6];
  uint8_t ch, ci;     // Kanal, Index der Zugangsdaten
  uint8_t fails;      // gescheiterte Direktanschlüsse in Folge
  uint8_t skip;       // so viele Aufwachen noch ohne Direktanschluss
  uint8_t pad[2];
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
inline void seal(Rec& r, uint32_t fw) {
  r.magic = MAGIC;
  r.fw = fw;
  r.sum = sumOf(r);
}
/** Kopf gültig (Magic, Prüfsumme, diese Firmware)? Sonst ist alles verworfen. */
inline bool headOk(const Rec& r, uint32_t fw) { return r.magic == MAGIC && r.fw == fw && r.sum == sumOf(r); }
/** Gespeicherter AP passt zu diesen Zugangsdaten? */
inline bool apOk(const Rec& r, const char* ssid, uint8_t ci) {
  return r.tag && r.ch >= 1 && r.ch <= 14 && r.ci == ci && ssid && *ssid && r.tag == tagOf(ssid);
}
inline bool valid(const Rec& r, const char* ssid, uint8_t ci, uint32_t fw) { return headOk(r, fw) && apOk(r, ssid, ci); }

/** Beim Aufwachen: direkt anschließen? Zählt die Pause herunter; ungültiger Kopf → Eintrag leeren. */
inline bool use(Rec& r, const char* ssid, uint8_t ci, uint32_t fw) {
  if (!headOk(r, fw)) {
    clear(r);
    seal(r, fw);
    return false;
  }
  if (r.skip) {
    r.skip--;
    seal(r, fw);
    return false;
  }
  return apOk(r, ssid, ci);
}
/** Verbunden (direkt oder nach der Suche): AP merken. direct = über den Direktanschluss → Zähler zurück. */
inline void connected(Rec& r, const char* ssid, uint8_t ci, uint8_t ch, const uint8_t* bssid, bool direct, uint32_t fw) {
  if (!headOk(r, fw)) clear(r);
  if (direct) r.fails = 0;
  if (!bssid || ch < 1 || ch > 14 || !ssid || !*ssid) {
    r.tag = 0;
    memset(r.bssid, 0, 6);
    r.ch = 0;
  } else {
    r.tag = tagOf(ssid);
    memcpy(r.bssid, bssid, 6);
    r.ch = ch;
    r.ci = ci;
  }
  seal(r, fw);
}
/** Direktanschluss gescheitert: AP verwerfen, nächstes Aufwachen normal suchen, nach FAILS_MAX länger nicht. */
inline void failed(Rec& r, uint32_t fw) {
  if (!headOk(r, fw)) clear(r);
  r.tag = 0;
  memset(r.bssid, 0, 6);
  r.ch = 0;
  if (++r.fails >= FAILS_MAX) {
    r.fails = 0;
    r.skip = SKIP_LONG;
  } else
    r.skip = 1;
  seal(r, fw);
}

}  // namespace wfast
}  // namespace sy
