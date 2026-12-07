// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// Prüfung einer neuen Firmware nach OTA (LoRa-Gateway, ESP32) – ohne Arduino (Host-Test test/otaverify_test.cpp).
// Startet die Firmware im Zustand „noch zu prüfen“ (Bootloader mit App-Rollback), gilt sie erst als gut, wenn
// WLAN, MQTT und der Funk gleichzeitig laufen. Klappt das nicht innerhalb der Frist, geht es zurück auf die
// vorherige Firmware. Bis zur Freigabe nimmt das Gerät kein weiteres OTA an (sonst würde die Rückfall-Partition
// überschrieben).
#include <stdint.h>

namespace sy {

class OtaVerify {
public:
  enum Act : uint8_t { IDLE = 0, WAIT, VALID, ROLLBACK };

  /** pending = laufende Firmware ist noch zu prüfen; limitMs = Frist ab now. */
  void begin(bool pending, uint32_t now, uint32_t limitMs) {
    pending_ = pending, t0_ = now, limit_ = limitMs, missing_ = nullptr;
  }
  /** Einmal je Durchlauf. net/mqtt/radio = läuft gerade. VALID und ROLLBACK kommen je genau einmal. */
  Act step(uint32_t now, bool net, bool mqtt, bool radio) {
    if (!pending_) return IDLE;
    missing_ = !net ? "WiFi not connected" : !mqtt ? "MQTT broker not reached" : !radio ? "LoRa radio not ready" : nullptr;
    if (!missing_) {
      pending_ = false;
      return VALID;
    }
    if (now - t0_ >= limit_) {
      pending_ = false;
      return ROLLBACK;
    }
    return WAIT;
  }
  /** Noch in der Prüfung: kein OTA, nichts sonst darf die Firmware als gut markieren. */
  bool pending() const { return pending_; }
  /** Neustart „lange kein Netz“ zurückhalten: in der Prüfung entscheidet die Frist (mit Grund im Log),
   *  sonst käme der Netz-Neustart (SY_NET_RESTART_S) früher und ohne Grund. Befund Tischtest 2026-12-07. */
  bool holdNoNetRestart() const { return pending_; }
  /** Was zuletzt gefehlt hat (für das Log beim Rückfall), nullptr = nichts. */
  const char* missing() const { return missing_; }

private:
  bool pending_ = false;
  uint32_t t0_ = 0, limit_ = 0;
  const char* missing_ = nullptr;
};

}  // namespace sy
