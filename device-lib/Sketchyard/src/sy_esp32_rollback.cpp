// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
// ESP32: Neue Firmware nach OTA nicht sofort als gut markieren. Sketchyard markiert sie erst, wenn
// sie SY_STABLE_S Sekunden mit Netzwerk läuft – stürzt sie vorher ab, startet der Bootloader wieder
// die vorherige Firmware (App-Rollback). LoRa-Gateway: strenger, siehe sy/otaverify.h.
#if defined(ESP32)
extern "C" bool verifyRollbackLater() {
  return true;
}
#endif
