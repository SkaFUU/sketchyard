// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// Messhilfe für den Schlaf-Betrieb (A26b/H2): Ring im RTC-Speicher, je Aufwachen ein Eintrag mit Reset-
// und Weckgrund, Zeiten bis WLAN, Broker und Abgleich-Marke, Wachzeit und Merkern. Nur zum Messen:
// SY_SLEEP_DIAG 1 von Hand setzen (defines:). Standard 0, die App setzt es nie. Ohne Define ist
// SY_DIAG(…) leer – der Ausdruck wird nicht einmal übersetzt (test/sleepdiag_test.cpp prüft das).
// Im Ring stehen keine SSID, BSSID, MAC oder IP. Auslesen: beim nächsten Start (Reset, USB) mit
// verbundenem Serial die Zeilen "[I] diag …" (C3: Öffnen des USB-Ports ist ein Reset – Ring bleibt).
#ifndef SY_SLEEP_DIAG
#define SY_SLEEP_DIAG 0
#endif

#if SY_SLEEP_DIAG
#define SY_DIAG(...) \
  do {               \
    __VA_ARGS__;     \
  } while (0)
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#if defined(ESP8266)
#error "SY_SLEEP_DIAG: only ESP32 family (RTC_NOINIT memory)"
#endif
#if defined(ESP32)
#include <esp_attr.h>
#include <esp_sleep.h>
#include <esp_system.h>
#endif

namespace sy {
namespace diag {

static constexpr uint16_t NEVER = 0xFFFF;
enum : uint8_t {
  F_OPEN = 1,          // Aufwachen nicht bis zum Schlafengehen gekommen (Absturz, Brownout, Reset)
  F_SYNC_OK = 2,       // Abgleich-Marke kam zurück
  F_SYNC_TIMEOUT = 4,  // Abgleich-Marke kam nicht (2,5 s)
  F_FORCED = 8,        // Wachzeit-Grenze: Schlaf erzwungen
  F_NET_LOST = 16,     // WLAN war da und fiel weg
  F_BROKER_LOST = 32,  // Broker war verbunden und fiel weg
  F_DRAIN_FAIL = 64,   // letzte Bestätigung (PINGRESP) vor dem Schlaf kam nicht (beim ersten Versuch)
  F_RETRY = 128,       // deshalb einmal neu verbunden und alles erneut gesendet
};

struct Rec {
  uint16_t wake;             // Aufwachen seit dem Start (0 = Start)
  uint8_t reset, cause;      // esp_reset_reason(), esp_sleep_get_wakeup_cause() (Rohwerte)
  uint16_t msNet, msBroker;  // ms seit dem Booten bis WLAN bzw. Broker (NEVER = nie)
  uint16_t msSync;           // ms bis zum Ende des Abgleichs (Marke oder Zeitablauf)
  uint16_t awake10;          // Wachzeit bis zum Schlafengehen in 10 ms
  uint8_t flags, pubs;       // F_*, gesendete PUBLISH (bis 255)
  uint8_t conns, drain10;    // Broker-Verbindungen, Dauer des letzten drain() in 10 ms (bis 2,55 s)
};
static_assert(sizeof(Rec) == 16, "Rec 16 Bytes");

static constexpr uint16_t N = 64;
static constexpr uint32_t MAGIC = 0x53594431;  // "SYD1"
struct Ring {
  uint32_t magic;
  uint16_t head, count;
  uint32_t total;  // Einträge seit dem Leeren (älteste sind bei > N überschrieben)
  Rec r[N];
};

inline uint16_t ms16(uint32_t ms) { return ms >= NEVER ? (uint16_t)(NEVER - 1) : (uint16_t)ms; }
inline uint8_t u8(uint32_t v) { return v > 255 ? 255 : (uint8_t)v; }
/** ms → 10-ms-Schritte, aufgerundet (1 ms → 1, nicht 0), höchstens 255. */
inline uint8_t ten(uint32_t ms) { return u8((ms + 9) / 10); }
/** Zeitpunkt nur beim ersten Mal merken. */
inline void at(uint16_t& f, uint32_t ms) {
  if (f == NEVER) f = ms16(ms);
}

/** Neues Aufwachen: Eintrag anlegen. keep = false (Einschalten) oder kaputter Ring: vorher leeren. */
inline Rec& open(Ring& g, bool keep, uint16_t wake, uint8_t reset, uint8_t cause) {
  if (!keep || g.magic != MAGIC || g.head >= N || g.count > N) {
    memset(&g, 0, sizeof g);
    g.magic = MAGIC;
  }
  Rec& e = g.r[g.head];
  e = Rec{};
  e.wake = wake;
  e.reset = reset;
  e.cause = cause;
  e.msNet = e.msBroker = e.msSync = NEVER;
  e.flags = F_OPEN;
  g.head = (uint16_t)((g.head + 1) % N);
  if (g.count < N) g.count++;
  g.total++;
  return e;
}
/** Eintrag des laufenden Aufwachens (vor dem ersten open: ein Platzhalter, der nirgends landet). */
inline Rec& cur(Ring& g) {
  static Rec none;
  if (g.magic != MAGIC || !g.count || g.head >= N) return none;
  return g.r[(g.head + N - 1) % N];
}
/** i = 0: ältester Eintrag. */
inline const Rec* get(const Ring& g, uint16_t i) {
  if (g.magic != MAGIC || i >= g.count || g.head >= N) return nullptr;
  return &g.r[(g.head + N - g.count + i) % N];
}

inline void msText(char* b, size_t n, uint16_t v) {
  if (v == NEVER)
    snprintf(b, n, "-");
  else
    snprintf(b, n, "%u", (unsigned)v);
}
/** Eine Zeile, z. B. "[I] diag w12 rst8 wk4 net812 mqtt901 sync1040 awake1.37s pub9 conn1 drain30 S". */
inline int format(const Rec& e, char* b, size_t n) {
  char net[8], brk[8], syn[8], fl[8];
  msText(net, sizeof net, e.msNet);
  msText(brk, sizeof brk, e.msBroker);
  msText(syn, sizeof syn, e.msSync);
  const char* L = "OSTFNBDR";  // F_OPEN … F_RETRY
  size_t k = 0;
  for (int i = 0; i < 8; i++)
    if (e.flags & (1 << i)) fl[k++] = L[i];
  fl[k] = 0;
  return snprintf(b, n, "[I] diag w%u rst%u wk%u net%s mqtt%s sync%s awake%u.%02us pub%u conn%u drain%u %s", (unsigned)e.wake, (unsigned)e.reset,
                  (unsigned)e.cause, net, brk, syn, (unsigned)(e.awake10 / 100), (unsigned)(e.awake10 % 100), (unsigned)e.pubs, (unsigned)e.conns,
                  (unsigned)e.drain10 * 10, fl);
}
/** Ganzer Ring, ältester zuerst (out: println(const char*)). */
template <class Out>
inline void dump(const Ring& g, Out& out) {
  char b[128];
  snprintf(b, sizeof b, "[I] diag ring: %u entries, %lu since cleared", (unsigned)(g.magic == MAGIC ? g.count : 0), (unsigned long)(g.magic == MAGIC ? g.total : 0));
  out.println(b);
  for (uint16_t i = 0; const Rec* e = get(g, i); i++) {
    format(*e, b, sizeof b);
    out.println(b);
  }
}

#if defined(ESP32)
RTC_NOINIT_ATTR static Ring rtcRing;  // überlebt Tiefschlaf, Reset, Watchdog, Brownout – nicht das Einschalten
#else
static Ring rtcRing;  // Host-Test
#endif
inline Ring& ring() { return rtcRing; }
inline Rec& rec() { return cur(rtcRing); }
#if defined(ESP32)
inline void begin(uint16_t wake) {
  esp_reset_reason_t r = esp_reset_reason();
  open(rtcRing, r != ESP_RST_POWERON, wake, (uint8_t)r, (uint8_t)esp_sleep_get_wakeup_cause());
}
#endif

}  // namespace diag
}  // namespace sy
#else
#define SY_DIAG(...) \
  do {               \
  } while (0)
#endif
