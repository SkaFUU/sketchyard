// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// Fehlstart-Zähler für den Safe-Mode – ohne Arduino-Abhängigkeit (Host-Test test/boot_test.cpp).
#include <stdint.h>

namespace sy {

enum Flag : uint32_t {
  F_OTA_DONE = 1,      // neue Firmware per OTA → Zähler zurück
  F_FORCE_NORMAL = 2,  // Befehl „normal starten“
  F_FORCE_SAFE = 4,    // Befehl „Safe-Mode“
  F_CLEAN = 8,         // gewollter Neustart (Befehl) → kein Fehlstart, Zähler zurück
  F_KEEP = 16,         // Neustart ohne Netz → kein Fehlstart, Zähler bleibt (Safe-Mode bleibt)
  F_SAFE_ONCE = 32,    // RP: Kern 1 hielt malloc/lwIP beim Anhalten → Neustart, nur der nächste Start im Safe-Mode
  F_MASK = 0xFFFF,     // obere 16 Bit von flags: Kennung der Firmware, die sie geschrieben hat
};

enum class Reset : uint8_t { PowerOn, Watchdog, Crash, Software, Pin, Brownout, Usb, Other, DeepSleep };

/**
 * Zählt dieser Reset-Grund als Start (möglicher Fehlstart)? Monitor öffnen (USB) und Reset-Taste nur
 * dort nicht, wo der Chip den Grund sicher meldet (ESP32-Familie); sonst zählen sie wie bisher.
 * Aufwachen aus dem Tiefschlaf (Baustein sleep) ist nie ein Fehlstart – ESP32 und ESP8266 melden es sicher.
 */
inline bool resetCounts(Reset r, bool reliablePinUsb) {
  if (r == Reset::DeepSleep) return false;
  return !(reliablePinUsb && (r == Reset::Usb || r == Reset::Pin));
}

/** Zählerstand für diesen Start aus dem gespeicherten Stand und den Merkern des letzten Neustarts. */
inline uint32_t nextBoots(uint32_t boots, uint32_t flags, bool counts) {
  if (flags & (F_OTA_DONE | F_FORCE_NORMAL | F_CLEAN)) boots = 0;
  if (counts && !(flags & F_KEEP) && boots < 1000) boots++;
  return boots;
}

/** Safe-Mode bei diesem Zählerstand? */
inline bool safeByBoots(uint32_t boots, uint32_t limit) { return boots > limit; }

}  // namespace sy
