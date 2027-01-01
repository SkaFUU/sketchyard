// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// EU868-Regeln (ETSI EN 300 220, ERC/REC 70-03 Anhang 1) und Sendezeit-Wächter – ohne Arduino-Abhängigkeit
// (Host-Test test/duty_test.cpp). Der Wächter verweigert ein Senden, das die erlaubte Sendezeit der letzten
// Stunde überschreiten würde; er rechnet vorsichtig (eine Minute zählt voll, bis sie aus dem Fenster fällt).
#include <stdint.h>

namespace sy {

/** Ein Teilband mit Grenzen in Hz, Sendezeit-Anteil in Promille und höchster Leistung (ERP) in dBm. */
struct Eu868Band {
  uint32_t lo, hi;
  uint16_t dutyPermille;
  int8_t maxDbm;
  const char* name;
};

/**
 * Teilband, in dem der ganze Kanal (Mitte ± Bandbreite/2) liegt – oder nullptr (dann nicht senden).
 * Bänder ohne Sendezeit-Grenze (LBT/AFA) unterstützt Sketchyard nicht: es gilt immer eine Grenze.
 */
inline const Eu868Band* eu868Band(uint32_t freqHz, uint32_t bwHz) {
  // gleiche Tabelle wie EU868 in server/src/blocks.ts (Test blocks.test.ts vergleicht beide)
  static const Eu868Band B[] = {
      {863000000, 865000000, 1, 14, "863-865 MHz (0.1 %)"},
      {865000000, 868000000, 10, 14, "865-868 MHz (1 %)"},
      {868000000, 868600000, 10, 14, "868.0-868.6 MHz (1 %)"},
      {868700000, 869200000, 1, 14, "868.7-869.2 MHz (0.1 %)"},
      {869400000, 869650000, 100, 27, "869.4-869.65 MHz (10 %)"},
      {869700000, 870000000, 10, 14, "869.7-870.0 MHz (1 %)"},
  };
  uint32_t half = bwHz / 2;
  if (freqHz < half) return nullptr;
  for (const Eu868Band& b : B)
    if (freqHz - half >= b.lo && freqHz + half <= b.hi) return &b;
  return nullptr;
}

/**
 * Stand des Sendezeit-Wächters über einen Neustart (ESP32: RTC-Speicher ohne Initialisierung, überlebt
 * Absturz, Watchdog und Neustart). Prüfsumme gegen Zufallsinhalt nach dem Einschalten.
 */
struct DutySnap {
  static constexpr uint32_t MAGIC = 0x5944434Cu;  // "LCDY" (ab 0.15: mit Zeitstempel)
  uint32_t magic;
  uint32_t bins[61];
  uint32_t cur;
  uint32_t inMs;   // beim Sichern schon vergangene Zeit der aktuellen Minute
  uint32_t rtcLo;  // RTC-Uhr beim Sichern (µs, läuft im Tiefschlaf weiter; 0 = unbekannt)
  uint32_t rtcHi;
  uint32_t sum;
  static uint32_t calc(const DutySnap& s) {
    uint32_t h = 2166136261u ^ s.magic ^ (s.cur * 0x9E3779B9u);
    for (uint32_t v : s.bins) h = (h ^ v) * 16777619u;
    h = (h ^ s.inMs) * 16777619u;
    h = (h ^ s.rtcLo) * 16777619u;
    h = (h ^ s.rtcHi) * 16777619u;
    return h;
  }
  bool valid() const { return magic == MAGIC && cur < 61 && sum == calc(*this); }
};

/**
 * Abstand der Abfragen in der Befehls-Reserve (A33): Abfragen belegen höchstens die halbe Reserve je Stunde
 * (der Rest bleibt für die Antworten auf Befehle), mindestens minMs. budgetMs = Budget je Stunde,
 * reservePct = Reserve in %, pollAirMs = Sendezeit einer Abfrage. Keine Reserve → nie (0xFFFFFFFF).
 */
inline uint32_t reservePollMs(uint32_t budgetMs, uint8_t reservePct, uint32_t pollAirMs, uint32_t minMs) {
  uint64_t half = (uint64_t)budgetMs * reservePct / 200;
  if (half <= pollAirMs) return 0xFFFFFFFFUL;
  // In jeder Stunde (gleitend) liegen höchstens 3600000 / ms + 1 Abfragen; mit (half − air) im Nenner sind das
  // höchstens half / air Abfragen → zusammen ≤ half. Aufrunden.
  uint64_t d = half - pollAirMs, ms = (3600000ULL * pollAirMs + d - 1) / d;
  return ms < minMs ? minMs : ms > 0xFFFFFFFFULL ? 0xFFFFFFFFUL : (uint32_t)ms;
}

/**
 * 1.1.3: So lange (ms) darf der letzte Uplink her sein, bis auch in der Befehls-Reserve eine Abfrage hinausmuss. Das
 * Gateway meldet nach offlineS ohne Uplink „offline“; bis dahin muss noch ein Schlaf (+5 %, die RTC-Uhr ist ungenau) samt
 * Wachzeit hineinpassen – auch wenn zwischendurch der Weckpin geweckt hat. Passt keiner mehr hinein: 60 s.
 */
inline uint32_t keepAliveMs(uint32_t offlineS, uint32_t sleepS, uint32_t awakeS) {
  uint64_t gap = (uint64_t)sleepS * 21 / 20 + awakeS + 100;
  uint64_t s = offlineS > gap ? offlineS - gap : 0;
  if (s < 60) s = 60;
  return s > 4000000 ? 4000000000UL : (uint32_t)(s * 1000);
}

/** 1.3: kürzester Abstand zyklischer Abfragen (ms), damit sie höchstens ein Viertel der Sendezeit brauchen. */
inline uint32_t cyclicPollMin(uint32_t budgetMs, uint32_t pollAirMs) {
  uint32_t q = budgetMs / 4;
  uint64_t ms = q ? (3600000ULL * pollAirMs + q - 1) / q : 0xFFFFFFFFULL;
  return ms > 86400000ULL ? 86400000UL : ms ? (uint32_t)ms : 1;
}
/** 1.3: Abstand jetzt: der längste aus Einstellung, Vorgabe des Gateways und Sendezeit. Antwortet das Gateway nicht
 *  (drei Abfragen hintereinander oder zuletzt ein Rahmen verloren), sechsmal so lang, mindestens 30 s. */
inline uint32_t cyclicPollMs(uint32_t setMs, uint8_t gwS, uint32_t minMs, uint8_t missed, bool gwAck) {
  uint32_t ms = setMs;
  if (gwS * 1000UL > ms) ms = gwS * 1000UL;
  if (minMs > ms) ms = minMs;
  if (missed >= 3 || !gwAck) ms = ms * 6 < 30000 ? 30000 : ms * 6;
  return ms;
}
/** 1.3, Gateway: kürzester Abstand je Gerät (s, 1..255), damit die Antworten an n Geräte höchstens 40 % der Sendezeit brauchen. */
inline uint8_t gatewayPollS(uint32_t budgetMs, uint32_t replyAirMs, uint32_t n) {
  uint32_t b = budgetMs / 5 * 2;
  uint64_t s = b ? (3600ULL * replyAirMs * (n ? n : 1) + b - 1) / b : 255;
  return s > 255 ? 255 : s ? (uint8_t)s : 1;
}

/** Sendezeit-Wächter: gleitendes Fenster (61 Minuten-Fächer), je Minute die belegte Sendezeit. */
class DutyCycle {
public:
  /** permille = erlaubter Anteil (100 = 10 %). */
  explicit DutyCycle(uint16_t permille = 100) { setLimit(permille); }
  void setLimit(uint16_t permille) { budgetMs_ = 3600UL * permille; }  // 3 600 000 ms × p/1000
  uint32_t budgetMs() const { return budgetMs_; }

  /** Sendezeit der letzten Stunde (ms) zum Zeitpunkt nowMs. */
  uint32_t usedMs(uint32_t nowMs) {
    roll(nowMs);
    uint32_t s = 0;
    for (uint32_t v : min_) s += v;
    return s;
  }
  /** Darf jetzt ein Paket mit airMs Sendezeit raus? */
  bool allowed(uint32_t airMs, uint32_t nowMs) { return budgetMs_ && usedMs(nowMs) + airMs <= budgetMs_; }
  /** Gesendetes Paket verbuchen. */
  void add(uint32_t airMs, uint32_t nowMs) {
    roll(nowMs);
    min_[cur_] += airMs;
  }
  /** Wartezeit (ms), bis airMs wieder passt (0 = sofort; 0xFFFFFFFF = nie, Paket zu lang). */
  uint32_t waitMs(uint32_t airMs, uint32_t nowMs) {
    if (airMs > budgetMs_) return 0xFFFFFFFFUL;
    uint32_t used = usedMs(nowMs);
    if (used + airMs <= budgetMs_) return 0;
    // älteste Minuten fallen nacheinander heraus
    uint32_t free = budgetMs_ - (used > budgetMs_ ? budgetMs_ : used), toEnd = 60000UL - (nowMs - minStart_);
    for (uint8_t k = 1; k < N; k++) {
      free += min_[(cur_ + k) % N];
      if (free >= airMs) return toEnd + (uint32_t)(k - 1) * 60000UL;
    }
    return 3600000UL;
  }
  /** Verbrauch in Promille des erlaubten Budgets (für die Diagnose „Sendezeit verbraucht“). */
  uint16_t usedPermilleOfBudget(uint32_t nowMs) {
    if (!budgetMs_) return 1000;
    uint32_t u = usedMs(nowMs);
    return (uint16_t)(u >= budgetMs_ ? 1000 : (uint64_t)u * 1000 / budgetMs_);
  }

  /** Stand sichern (nach jedem add). rtcUs = Uhr, die Neustart und Tiefschlaf überdauert (0 = keine). */
  void save(DutySnap& s, uint32_t nowMs, uint64_t rtcUs = 0) {
    roll(nowMs);
    s.magic = DutySnap::MAGIC;
    for (uint8_t i = 0; i < N; i++) s.bins[i] = min_[i];
    s.cur = cur_;
    s.inMs = nowMs - minStart_;
    s.rtcLo = (uint32_t)rtcUs, s.rtcHi = (uint32_t)(rtcUs >> 32);
    s.sum = DutySnap::calc(s);
  }
  /**
   * Stand nach Neustart oder Tiefschlaf übernehmen (false = ungültig, Wächter bleibt leer). Die Zeit seit
   * dem Sichern zieht der Wächter nur ab, wenn beide RTC-Zeiten bekannt sind und die Uhr weiterlief
   * (sonst vorsichtig: keine Zeit vergangen). Ohne das füllte ein schlafendes Gerät das Budget nie wieder
   * auf (jedes Aufwachen begänne dieselbe Minute neu).
   */
  bool load(const DutySnap& s, uint32_t nowMs, uint64_t rtcUs = 0) {
    if (!s.valid() || s.inMs >= 60000UL) return false;
    for (uint8_t i = 0; i < N; i++) min_[i] = s.bins[i];
    cur_ = (uint8_t)s.cur;
    uint64_t then = (uint64_t)s.rtcHi << 32 | s.rtcLo;
    uint64_t gone = rtcUs && then && rtcUs > then ? (rtcUs - then) / 1000 : 0;
    if (gone > 2ULL * 3600000ULL) gone = 2ULL * 3600000ULL;  // mehr als das Fenster: alles vorbei
    minStart_ = nowMs - s.inMs - (uint32_t)gone;              // überlaufsicher wie millis()
    started_ = true;
    roll(nowMs);
    return true;
  }

private:
  // aktuelle Minute + 60 vorige: ein Paket zählt mindestens eine volle Stunde lang
  static constexpr uint8_t N = 61;
  uint32_t budgetMs_ = 0;
  uint32_t min_[N] = {};
  uint8_t cur_ = 0;
  uint32_t minStart_ = 0;
  bool started_ = false;

  void roll(uint32_t nowMs) {
    if (!started_) {
      started_ = true;
      minStart_ = nowMs;
      return;
    }
    uint32_t el = nowMs - minStart_;  // überlaufsicher (millis)
    if (el < 60000UL) return;
    uint32_t steps = el / 60000UL;
    if (steps >= N) {
      for (uint32_t& v : min_) v = 0;
    } else {
      for (uint32_t i = 0; i < steps; i++) {
        cur_ = (uint8_t)((cur_ + 1) % N);
        min_[cur_] = 0;
      }
    }
    minStart_ += steps * 60000UL;
  }
};

}  // namespace sy
