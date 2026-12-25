// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// Plattform-Schicht: Speicher, der einen Reset überlebt, Reset-Grund, Watchdog, Neustart.
// RP2040/RP2350: Watchdog-Scratch 0–3 (4–7 nutzt Bootrom/SDK für watchdog_reboot).
// ESP8266: RTC-User-Speicher ab Block 64 (davor liegt der eboot-Befehl für OTA).
// ESP32: RTC_NOINIT-Variable (überlebt Resets, nicht Power-on).
#include <Arduino.h>
#include "boot.h"  // Merker, Reset-Gründe, Fehlstart-Zähler

// Sprache der Texte, die der Anwender sieht (HA-Entitätsnamen der Bibliothek, Hotspot-Seite):
// Englisch, mit -DSY_LANG_DE Deutsch (die App setzt das nach ihrer Gerätesprache). Logs immer Englisch.
#if defined(SY_LANG_DE)
#define SY_T(en, de) de
#else
#define SY_T(en, de) en
#endif

#if defined(ARDUINO_ARCH_RP2040)
#include <hardware/structs/watchdog.h>
#elif defined(ESP8266)
extern "C" {
#include <user_interface.h>
}
#elif defined(ESP32)
#include <esp_system.h>
#include <esp_task_wdt.h>
#include <esp_attr.h>
#include <esp_ota_ops.h>
#else
#error "Sketchyard: board not supported (RP2040/RP2350, ESP32, ESP8266)"
#endif

namespace sy {

static constexpr uint32_t MAGIC = 0x53590000;  // "SY" in den oberen 16 Bit


/**
 * Kennung dieser Firmware (16 Bit, nie 0). Die App setzt SY_FW_ID je Build (Hash über die Quellen);
 * ohne App (Arduino IDE) Übersetzungszeit. Merker einer anderen Firmware gelten nicht – z. B. ein
 * „Safe-Mode“-Befehl überlebt kein neues Flashen (USB oder OTA).
 */
inline uint32_t fwTag() {
#ifdef SY_FW_ID
  uint32_t t = ((uint32_t)(SY_FW_ID) ^ ((uint32_t)(SY_FW_ID) >> 16)) & 0xFFFFu;
#else
  uint32_t t = 0x5a5a;
  for (const char* s = __DATE__ " " __TIME__; *s; s++) t = ((t << 5) ^ (t >> 11) ^ (uint8_t)*s) & 0xFFFFu;
#endif
  return (t ? t : 1) << 16;
}

struct BootState {
  uint32_t magic;  // MAGIC | Prüfsumme der Stelle (16 Bit)
  uint32_t boots;  // Starts ohne „stabil“ dazwischen
  uint32_t mark;   // Adresse eines String-Literals: zuletzt erreichte Stelle
  uint32_t flags;
};

#if defined(ESP32)
RTC_NOINIT_ATTR static BootState rtcPersist;
#endif

// RP2040/RP2350: Sketchyard belegt watchdog scratch[0..3] (Startzähler, Marke, Flags); scratch[4..7]
// nutzt das Pico-SDK (watchdog_reboot / Bootrom-Sprung). Für Sketches ist KEIN Register frei – eigene
// Werte über einen Neustart: Variable mit __attribute__((section(".uninitialized_data"))) oder SyPersist.
inline void persistRead(BootState& p) {
#if defined(ARDUINO_ARCH_RP2040)
  p.magic = watchdog_hw->scratch[0];
  p.boots = watchdog_hw->scratch[1];
  p.mark = watchdog_hw->scratch[2];
  p.flags = watchdog_hw->scratch[3];
#elif defined(ESP8266)
  ESP.rtcUserMemoryRead(64, reinterpret_cast<uint32_t*>(&p), sizeof(p));
#elif defined(ESP32)
  p = rtcPersist;
#endif
}

inline void persistWrite(const BootState& p) {
#if defined(ARDUINO_ARCH_RP2040)
  watchdog_hw->scratch[0] = p.magic;
  watchdog_hw->scratch[1] = p.boots;
  watchdog_hw->scratch[2] = p.mark;
  watchdog_hw->scratch[3] = p.flags;
#elif defined(ESP8266)
  ESP.rtcUserMemoryWrite(64, reinterpret_cast<uint32_t*>(const_cast<BootState*>(&p)), sizeof(p));
#elif defined(ESP32)
  rtcPersist = p;
#endif
}

/** Nur das Feld „Stelle“ schreiben (wird oft aufgerufen, muss billig sein). */
inline void persistMark(uint32_t addr, uint16_t sum) {
#if defined(ARDUINO_ARCH_RP2040)
  watchdog_hw->scratch[2] = addr;
  watchdog_hw->scratch[0] = MAGIC | sum;
#elif defined(ESP8266)
  uint32_t m = MAGIC | sum;
  ESP.rtcUserMemoryWrite(64, &m, 4);       // Feld magic
  ESP.rtcUserMemoryWrite(64 + 2, &addr, 4);  // Feld mark
#elif defined(ESP32)
  rtcPersist.mark = addr;
  rtcPersist.magic = MAGIC | sum;
#endif
}

inline uint16_t checksum(const char* s) {
  uint16_t h = 0x5a5a;
  for (; *s; s++) h = (uint16_t)((h << 5) ^ (h >> 11) ^ (uint8_t)*s);
  return h;
}

/** Liegt die gespeicherte Adresse in Flash/RAM dieser Firmware? (Inhalt prüft die Prüfsumme) */
inline bool plausibleAddr(uint32_t a) {
#if defined(ARDUINO_ARCH_RP2040)
  return (a >= 0x10000000u && a < 0x14000000u) || (a >= 0x20000000u && a < 0x20090000u);
#elif defined(ESP8266)
  return (a >= 0x3FFE8000u && a < 0x40000000u) || (a >= 0x40200000u && a < 0x40400000u);
#elif defined(ESP32)
  return a >= 0x3C000000u && a < 0x50000000u;
#endif
}


inline Reset resetReason() {
#if defined(ARDUINO_ARCH_RP2040)
  switch (rp2040.getResetReason()) {
    case RP2040::PWRON_RESET: return Reset::PowerOn;
    case RP2040::WDT_RESET: return Reset::Watchdog;
    case RP2040::RUN_PIN_RESET: return Reset::Pin;
    case RP2040::SOFT_RESET: return Reset::Software;
    case RP2040::DEBUG_RESET: return Reset::Other;
    default: return Reset::Other;
  }
#elif defined(ESP8266)
  switch (ESP.getResetInfoPtr()->reason) {
    case REASON_DEFAULT_RST: return Reset::PowerOn;
    case REASON_WDT_RST:
    case REASON_SOFT_WDT_RST: return Reset::Watchdog;
    case REASON_EXCEPTION_RST: return Reset::Crash;
    case REASON_SOFT_RESTART: return Reset::Software;
    case REASON_EXT_SYS_RST: return Reset::Pin;
    case REASON_DEEP_SLEEP_AWAKE: return Reset::DeepSleep;
    default: return Reset::Other;
  }
#elif defined(ESP32)
  switch (esp_reset_reason()) {
    case ESP_RST_POWERON: return Reset::PowerOn;
    case ESP_RST_INT_WDT:
    case ESP_RST_TASK_WDT:
    case ESP_RST_WDT: return Reset::Watchdog;
    case ESP_RST_PANIC: return Reset::Crash;
    case ESP_RST_SW: return Reset::Software;
    case ESP_RST_EXT: return Reset::Pin;
    case ESP_RST_BROWNOUT: return Reset::Brownout;
    case ESP_RST_USB: return Reset::Usb;
    case ESP_RST_DEEPSLEEP: return Reset::DeepSleep;
    default: return Reset::Other;
  }
#endif
}

inline const char* resetText(Reset r) {
  switch (r) {
    // Werte für Log/Status (Englisch; die App übersetzt sie)
    case Reset::PowerOn: return "power on";
    case Reset::Watchdog: return "watchdog";
    case Reset::Crash: return "crash";
    case Reset::Software: return "restart";
    case Reset::Pin: return "reset button";
    case Reset::Brownout: return "brownout";
    case Reset::Usb: return "USB (flash/monitor)";
    case Reset::DeepSleep: return "deep sleep wake";
    default: return "other";
  }
}

inline void wdtBegin(uint32_t ms) {
#if defined(ARDUINO_ARCH_RP2040)
  rp2040.wdt_begin(ms > 8300 ? 8300 : ms);  // RP2040 kann max. ~8,3 s
#elif defined(ESP8266)
  (void)ms;  // eingebaut: Software-Watchdog ~3 s, Hardware ~8 s – loop() muss zurückkehren
  ESP.wdtEnable(0);
#elif defined(ESP32)
  esp_task_wdt_config_t cfg = {};
  cfg.timeout_ms = ms;
  cfg.idle_core_mask = 0;
  cfg.trigger_panic = true;
  if (esp_task_wdt_reconfigure(&cfg) != ESP_OK) esp_task_wdt_init(&cfg);
  enableLoopWDT();  // Arduino füttert ihn nach jedem loop()-Durchlauf
#endif
}

inline void wdtFeed() {
#if defined(ARDUINO_ARCH_RP2040)
  rp2040.wdt_reset();
#elif defined(ESP8266)
  ESP.wdtFeed();
#elif defined(ESP32)
  esp_task_wdt_reset();
#endif
}

/** MAC aus Text "02:00:00:00:00:01" (auch mit - oder ohne Trenner). false bei Fehler. */
inline bool macFrom(const char* s, uint8_t* m) {
  for (int i = 0; i < 6; i++) {
    unsigned v = 0;
    for (int k = 0; k < 2; k++, s++) {
      char c = *s;
      int d = c >= '0' && c <= '9' ? c - '0' : c >= 'a' && c <= 'f' ? c - 'a' + 10 : c >= 'A' && c <= 'F' ? c - 'A' + 10 : -1;
      if (d < 0) return false;
      v = v * 16 + d;
    }
    m[i] = (uint8_t)v;
    if (*s == ':' || *s == '-') s++;
  }
  return true;
}

inline void restart() {
#if defined(ARDUINO_ARCH_RP2040)
  rp2040.reboot();
#else
  ESP.restart();
#endif
  while (true) {
  }
}

inline uint32_t freeHeap() {
#if defined(ARDUINO_ARCH_RP2040)
  return rp2040.getFreeHeap();
#else
  return ESP.getFreeHeap();
#endif
}

/** Chip-Temperatur in °C (false = kann der Chip nicht, z. B. ESP8266). Grob (±5 °C), für Trends. */
inline bool chipTemp(float& c) {
#if defined(ARDUINO_ARCH_RP2040)
  c = analogReadTemp();
  return true;
#elif defined(ESP32) && SOC_TEMP_SENSOR_SUPPORTED  // C3, S2, S3, C6 … (klassischer ESP32 nicht)
  c = temperatureRead();
  return true;
#else
  (void)c;
  return false;
#endif
}

/** ESP32: neue Firmware als gut markieren (sonst Rücksprung auf die alte beim nächsten Reset). */
inline void markAppValid() {
#if defined(ESP32)
  esp_ota_img_states_t st;
  const esp_partition_t* run = esp_ota_get_running_partition();
  if (run && esp_ota_get_state_partition(run, &st) == ESP_OK && st == ESP_OTA_IMG_PENDING_VERIFY) esp_ota_mark_app_valid_cancel_rollback();
#endif
}

/** ESP32: laufende Firmware ist nach OTA noch zu prüfen (Bootloader mit App-Rollback). */
inline bool appPending() {
#if defined(ESP32)
  esp_ota_img_states_t st;
  const esp_partition_t* run = esp_ota_get_running_partition();
  return run && esp_ota_get_state_partition(run, &st) == ESP_OK && st == ESP_OTA_IMG_PENDING_VERIFY;
#else
  return false;
#endif
}

/** ESP32: neue Firmware verwerfen und mit der vorherigen neu starten. Kehrt nur zurück, wenn es keine
 *  vorherige gültige Firmware gibt (dann läuft die neue weiter). */
inline void rollbackNow() {
#if defined(ESP32)
  esp_ota_mark_app_invalid_rollback_and_reboot();
#endif
}

}  // namespace sy
