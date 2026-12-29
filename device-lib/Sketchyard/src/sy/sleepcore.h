// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// Baustein sleep: Entscheidungen ohne Arduino-Abhängigkeit (Host-Test test/sleep_test.cpp).
// Die Plattform (Schlafen, Wecken, RTC) steht in sy/sleep.h.
#include <stdint.h>

namespace sy {

/** Warum das Gerät läuft: Start (Einschalten, Reset, Flashen), Timer, Weck-Pin. */
enum class Wake : uint8_t { Start = 0, Timer = 1, Pin = 2 };

inline const char* wakeText(Wake w) {
  switch (w) {
    case Wake::Timer: return "timer";
    case Wake::Pin: return "pin";
    default: return "start";
  }
}

/**
 * Befehl aus HA übernehmen? „Letzte Änderung gewinnt“:
 *  - ein live empfangener Befehl ist neuer als alles am Gerät → übernehmen;
 *  - ein retained Befehl lag schon beim Abonnieren am Broker (kam, während das Gerät schlief).
 *    Hat das Gerät den Wert seit dem letzten Abgleich selbst geändert, ist das neuer → verwerfen.
 * In beiden Fällen löscht das Gerät das retained Befehls-Topic danach (leere Nachricht, retained).
 */
inline bool cmdApply(bool retained, bool localChange) { return !(retained && localChange); }

/** Eingaben für die Entscheidung „jetzt schlafen?“ (alle Zeiten in ms seit dem Aufwachen). */
struct SleepIn {
  uint32_t awakeMs = 0;     // wach seit
  uint32_t capMs = 0;       // höchstens so lange wach je Aufwachen (danach schläft es trotzdem)
  bool userDone = false;    // Sketch hat node.sleepWhenDone() aufgerufen
  bool netUp = false;       // Broker verbunden
  bool synced = false;      // retained Befehle/Wiederherstellen dieser Verbindung abgearbeitet
  bool sendBusy = false;    // Discovery/Zustände/Logs noch nicht gesendet
  bool stay = false;        // „Wach bleiben“ gesetzt (Server für OTA oder Schalter in HA)
  uint32_t stayMs = 0;      // seit wann „Wach bleiben“ gilt
  uint32_t stayCapMs = 0;   // harte Grenze für „Wach bleiben“
  bool otaBusy = false;     // OTA läuft gerade
};

enum class SleepGo : uint8_t {
  No = 0,           // weiter wach
  Yes = 1,          // fertig → schlafen
  Forced = 2,       // Wachzeit-Grenze erreicht → schlafen, auch wenn nicht alles gesendet ist
  StayExpired = 3,  // „Wach bleiben“ zu lange → Merker löschen (dann gilt wieder die normale Regel)
};

inline SleepGo sleepDecide(const SleepIn& s) {
  if (s.otaBusy) return SleepGo::No;
  if (s.stay) return s.stayMs >= s.stayCapMs ? SleepGo::StayExpired : SleepGo::No;
  if (s.awakeMs >= s.capMs) return SleepGo::Forced;
  if (!s.userDone || !s.netUp || !s.synced || s.sendBusy) return SleepGo::No;
  return SleepGo::Yes;
}

/** A26b/F1: Vor dem Schlaf kam die Bestätigung des Brokers nicht (drain). Einmal neu verbinden und alles
 *  erneut senden – nur wenn die Verbindung vorher stand (ohne Broker gibt es nichts zu wiederholen), nicht
 *  beim erzwungenen Schlaf (Wachzeit-Grenze) und höchstens einmal je Aufwachen. */
inline bool sleepRetry(bool drained, bool wasUp, bool mayRetry, bool retried) { return !drained && wasUp && mayRetry && !retried; }

/** Automatisches expire_after für Sensoren: zwei verpasste Meldungen + 1 min Reserve (max. 65535 s). */
inline uint16_t autoExpire(uint32_t intervalS) {
  if (!intervalS) return 0;  // nur Weck-Pin: kein festes Intervall
  uint32_t e = intervalS * 2 + 60;
  return e > 65535u ? 65535u : (uint16_t)e;
}

/** Discovery senden? Bei jedem Start (Einschalten, Reset, Flashen) und wenn die Firmware eine andere
 *  ist als die, deren Discovery zuletzt vollständig gesendet wurde. Beim Aufwachen sonst nicht:
 *  die Discovery-Nachrichten liegen retained am Broker. */
inline bool needDiscovery(Wake w, uint32_t sentTag, uint32_t fwTag) { return w == Wake::Start || sentTag != fwTag; }

/** A26b (H3): Wachzeit-Grenze in s. Beim Start gilt die lange Grenze, bis das Netz einmal da war UND die
 *  Discovery ganz gesendet ist (über LoRa dauert sie wegen der Sendezeit-Regeln oft länger als awakeS). */
inline uint32_t awakeCapS(Wake w, bool netSeen, bool discPending, uint32_t startS, uint32_t awakeS) {
  return w == Wake::Start && (!netSeen || discPending) ? startS : awakeS;
}

/** A26b/N3: Discovery-Fortschritt vor dem Schlaf ins RTC übernehmen – nur wenn der Broker alles bestätigt
 *  hat (ohne LoRa: drain/Pong ok; LoRa: Warteschlange abgearbeitet). Sonst bleibt der alte Stand und das
 *  nächste Aufwachen sendet ab dort erneut. allSent: alle Discovery-Nachrichten gesendet → Firmware merken
 *  (tag = fw) und Zwischenstand löschen; sonst Zwischenstand nur vorwärts (safe = sicher gesendete Anzahl). */
inline void discCommit(uint32_t& tag, uint32_t& done, bool confirmed, bool allSent, uint32_t safe, uint32_t fw) {
  if (!confirmed) return;
  if (allSent) {
    tag = fw;
    done = 0;
  } else if (safe > done) {
    done = safe;
  }
}

/** 1.1.1: Discovery auf Befehl von vorn. Vergisst „fertig“ und den Zwischenstand: reicht die Wachzeit nicht für
 *  die ganze Runde, setzt das nächste Aufwachen sie fort (vorher blieb der Rest bis zum nächsten Start aus).
 *  safe gehört zur alten Runde und darf den neuen Zwischenstand nicht anheben. fwTag() ist nie 0. */
inline void discRestart(uint32_t& tag, uint32_t& done, uint16_t& safe) { tag = done = 0, safe = 0; }

}  // namespace sy
