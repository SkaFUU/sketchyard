// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// LoRa + Tiefschlaf (A26): Stand des Funkgeräts im RTC-Speicher – ohne Arduino-Abhängigkeit (Host-Test
// test/lorasleep_test.cpp). Inhalt: Zähler, Gateway-Epochen, Befehlsnummern, Diagnose (CoreSnap), Zeitpunkt
// der letzten Diagnose und die zuletzt empfangenen Befehlswerte (Ha, z. B. Schalter „an“), weil es über Funk
// kein retained gibt.
//
// Sicherheit (Nonce): Der Stand gilt NUR beim Aufwachen aus dem Tiefschlaf und nur einmal – take() macht ihn
// sofort ungültig. Ein Absturz oder Neustart später in diesem Wachzyklus findet also keinen alten Zählerstand
// (sonst würde ein Zähler doppelt benutzt); dann gilt wie bisher die Reservierung im Flash.
#include <stddef.h>
#include <stdint.h>
#include <string.h>
#include "loracore.h"

#ifndef SY_LORA_SLEEP_STATE
#define SY_LORA_SLEEP_STATE 256  // Bytes für Befehlswerte (Ha) über den Schlaf
#endif

namespace sy {
namespace lora {

struct SleepBlock {
  static constexpr uint32_t MAGIC = 0x534C5953u;  // "SYLS"
  uint32_t magic;
  uint32_t tag;  // Firmware-Kennung (anderer Sketch geflasht → ungültig)
  CoreSnap core;
  uint32_t diagLo, diagHi;  // RTC-Uhr (µs) der letzten Diagnose, 0 = keine
  uint32_t pollLo, pollHi;  // 1.1.3: ebenso der letzten Abfrage in der Befehls-Reserve
  uint32_t upLo, upHi;      // 1.1.3: ebenso des letzten Uplinks
  float snr;
  int8_t rssi;
  uint8_t pad;
  uint16_t haLen;
  uint8_t ha[SY_LORA_SLEEP_STATE];
  uint32_t sum;

  uint32_t calc() const {
    const uint8_t* p = reinterpret_cast<const uint8_t*>(this);
    uint32_t h = 2166136261u;
    for (size_t i = 0; i < offsetof(SleepBlock, sum); i++) h = (h ^ p[i]) * 16777619u;
    return h;
  }
  /** Leeren (vor dem Füllen: definierte Füllbytes für die Prüfsumme). */
  void clear() { memset(this, 0, sizeof *this); }
  /** Nach dem Füllen: gültig machen. */
  void seal(uint32_t fwTag) {
    magic = MAGIC, tag = fwTag;
    sum = calc();
  }
  bool valid(uint32_t fwTag) const { return magic == MAGIC && tag == fwTag && haLen <= sizeof ha && sum == calc(); }
  uint64_t diagUs() const { return (uint64_t)diagHi << 32 | diagLo; }
  void setDiagUs(uint64_t us) { diagLo = (uint32_t)us, diagHi = (uint32_t)(us >> 32); }
  uint64_t pollUs() const { return (uint64_t)pollHi << 32 | pollLo; }
  void setPollUs(uint64_t us) { pollLo = (uint32_t)us, pollHi = (uint32_t)(us >> 32); }
  uint64_t upUs() const { return (uint64_t)upHi << 32 | upLo; }
  void setUpUs(uint64_t us) { upLo = (uint32_t)us, upHi = (uint32_t)(us >> 32); }
};

/**
 * Beim Start: Stand aus dem RTC-Speicher holen. Nur nach Tiefschlaf und mit passender Firmware; der Block im
 * RTC-Speicher wird in jedem Fall ungültig gemacht (einmal benutzbar). true = out gefüllt.
 */
inline bool sleepTake(SleepBlock& rtc, bool fromDeepSleep, uint32_t fwTag, SleepBlock& out) {
  bool ok = fromDeepSleep && rtc.valid(fwTag);
  if (ok) memcpy(&out, &rtc, sizeof out);
  rtc.magic = 0;
  return ok;
}

/**
 * 1.1.3: Discovery-Fortschritt über Funk. „Gesendet“ heißt für sy::Ha nur „in der Warteschlange“; was dort beim
 * Schlafengehen noch steht, ist verloren. sent = Entitäten, deren Discovery Ha abgegeben hat (in Reihenfolge),
 * allSent = alle samt Liste (dev/ents). safe: davon wirklich hinaus (nur vorwärts), all: nichts davon wartet mehr.
 * Solange ein Rahmen in Arbeit ist, bleibt der letzte Stand.
 */
template <class C>
inline void discProgress(const C& core, uint16_t sent, bool allSent, uint16_t& safe, bool& all) {
  if (!core.settled()) return;
  uint16_t q = core.queuedEnding("/config");
  if (sent > q && (uint16_t)(sent - q) > safe) safe = (uint16_t)(sent - q);
  all = allSent && !q && !core.queuedEnding("/ents");
}

}  // namespace lora
}  // namespace sy
