// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// Werte, die Neustart, Absturz, OTA und Stromausfall überleben (z. B. Zählerstände).
//  1. RAM, der einen Reset übersteht: ESP32 RTC_NOINIT, ESP8266 RTC-User-Speicher (Block 68–91,
//     64–67 nutzt platform.h), RP2040/RP2350 .uninitialized_data. Gilt nach jedem Reset ohne
//     Stromausfall und nur für dieselbe Firmware: die Prüfsumme enthält Schlüssel, Wert und die
//     Firmware-Kennung SY_FW_ID (zufälliger Inhalt nach dem Einschalten oder ein Update → Flash).
//  2. Flash: ESP32 NVS (Preferences, Namensraum "sy"), ESP8266/RP2040 LittleFS-Datei /sy/<id>.
//     Formatiert wird nur ein unbenutzter Bereich (alles 0xFF, neues Board). Liegt dort etwas
//     anderes (SPIFFS, fremde Daten) oder hat das Board kein Dateisystem, gibt es nur Stufe 1 –
//     dann warnt node.begin() im Log.
// Schlüssel: Hash des Namens. Höchstens KEEP_SLOTS Werte.
#include <Arduino.h>
#if defined(ESP32)
#include <esp_attr.h>
#include <Preferences.h>
#elif defined(ESP8266)
extern "C" {
#include <user_interface.h>
}
#include <LittleFS.h>
#include <flash_hal.h>
#elif defined(ARDUINO_ARCH_RP2040)
#include <LittleFS.h>
extern uint8_t _FS_start;  // Dateisystem-Bereich (Linker-Skript des Cores)
extern uint8_t _FS_end;
#endif

namespace sy {

static constexpr uint8_t KEEP_SLOTS = 8;

struct KeepSlot {
  uint32_t tag;  // Hash des Schlüssels
  uint32_t val;
  uint32_t chk;  // ~(tag ^ val ^ Magic)
};
// Kennung der Firmware (die App setzt SY_FW_ID je Build): RAM-Werte einer anderen Firmware gelten
// nicht – nach einem Update kommt der Stand aus dem Flash (dort vor dem OTA-Update gesichert).
#ifdef SY_FW_ID
static constexpr uint32_t KEEP_MAGIC = 0x4B45u ^ (uint32_t)(SY_FW_ID);
#else
static constexpr uint32_t KEEP_MAGIC = 0x4B45u;
#endif

inline uint32_t keepHash(const char* s) {
  uint32_t h = 2166136261u;  // FNV-1a
  for (; *s; s++) h = (h ^ (uint8_t)*s) * 16777619u;
  return h ? h : 1;
}
inline uint32_t keepChk(const KeepSlot& k) { return ~(k.tag ^ k.val ^ KEEP_MAGIC); }

#if defined(ESP32)
inline KeepSlot* keepRam() {
  static RTC_NOINIT_ATTR KeepSlot s[KEEP_SLOTS];
  return s;
}
#elif defined(ARDUINO_ARCH_RP2040)
inline KeepSlot* keepRam() {
  static KeepSlot s[KEEP_SLOTS] __attribute__((section(".uninitialized_data.sy_keep")));
  return s;
}
#elif defined(ESP8266)
inline KeepSlot* keepRam() {
  static KeepSlot s[KEEP_SLOTS];  // Kopie; echter Speicher im RTC (lesen/schreiben über rtcUserMemory)
  return s;
}
#endif

#if defined(ESP32) || defined(ARDUINO_ARCH_RP2040) || defined(ESP8266)
#define SY_KEEP 1
/** Anzahl gehaltener Werte (SyKeep, SyPulse::setKeep) – mehr als KEEP_SLOTS: node.begin() warnt. */
inline uint8_t& keepUsers() {
  static uint8_t n = 0;
  return n;
}
inline void keepRamRead(uint8_t i, KeepSlot& k) {
#if defined(ESP8266)
  ESP.rtcUserMemoryRead(68 + i * 3, reinterpret_cast<uint32_t*>(&k), sizeof(k));
#else
  k = keepRam()[i];
#endif
}
inline void keepRamWrite(uint8_t i, const KeepSlot& k) {
#if defined(ESP8266)
  ESP.rtcUserMemoryWrite(68 + i * 3, reinterpret_cast<uint32_t*>(const_cast<KeepSlot*>(&k)), sizeof(k));
#else
  keepRam()[i] = k;
#endif
}

/** Wert aus dem Reset-festen RAM (true = gefunden). */
inline bool keepRamGet(uint32_t tag, uint32_t& v) {
  for (uint8_t i = 0; i < KEEP_SLOTS; i++) {
    KeepSlot k;
    keepRamRead(i, k);
    if (k.tag == tag && k.chk == keepChk(k)) {
      v = k.val;
      return true;
    }
  }
  return false;
}
inline void keepRamSet(uint32_t tag, uint32_t v) {
  int8_t freeSlot = -1;
  for (uint8_t i = 0; i < KEEP_SLOTS; i++) {
    KeepSlot k;
    keepRamRead(i, k);
    bool valid = k.chk == keepChk(k);
    if (valid && k.tag == tag) {
      freeSlot = i;
      break;
    }
    if (!valid && freeSlot < 0) freeSlot = i;
  }
  if (freeSlot < 0) return;  // alle belegt (mehr als KEEP_SLOTS Werte)
  KeepSlot k{tag, v, 0};
  k.chk = keepChk(k);
  keepRamWrite(freeSlot, k);
}

// ---------- Flash ----------
#if defined(ESP32)
inline bool keepFlashGet(uint32_t tag, uint32_t& v) {
  Preferences p;
  if (!p.begin("sy", true)) return false;
  char key[12];
  snprintf(key, sizeof(key), "k%08lx", (unsigned long)tag);
  bool ok = p.isKey(key);
  if (ok) v = p.getUInt(key, 0);
  p.end();
  return ok;
}
inline bool keepFlashSet(uint32_t tag, uint32_t v) {
  Preferences p;
  if (!p.begin("sy", false)) return false;
  char key[12];
  snprintf(key, sizeof(key), "k%08lx", (unsigned long)tag);
  bool ok = p.putUInt(key, v) == sizeof(uint32_t);
  p.end();
  return ok;
}
#else
/**
 * Ist der Dateisystem-Bereich unbenutzt (die ersten beiden Blöcke alle 0xFF, wie nach dem Löschen)? Nur dann
 * darf Sketchyard formatieren – es geht nichts verloren. Ein fremdes Dateisystem (SPIFFS, Daten des
 * Anwenders) bleibt unangetastet.
 */
inline bool keepFsBlank() {
#if defined(ESP8266)
  // die beiden ersten Blöcke (Superblock und Kopie; Blockgröße je nach Layout 4 oder 8 KB)
  const uint32_t len = 2 * FS_PHYS_BLOCK;
  if (FS_PHYS_SIZE < len) return false;
  uint32_t buf[64];
  for (uint32_t off = 0; off < len; off += sizeof(buf)) {
    if (flash_hal_read(FS_PHYS_ADDR + off, sizeof(buf), reinterpret_cast<uint8_t*>(buf)) != FLASH_HAL_OK) return false;
    for (uint32_t w : buf)
      if (w != 0xFFFFFFFFu) return false;
  }
  return true;
#else
  if (&_FS_end - &_FS_start < 8192) return false;
  const uint32_t* p = reinterpret_cast<const uint32_t*>(&_FS_start);  // im Adressraum eingeblendet (XIP)
  for (uint32_t i = 0; i < 8192 / 4; i++)
    if (p[i] != 0xFFFFFFFFu) return false;
  return true;
#endif
}
/** 0 = kein Dateisystem, 1 = eingehängt, 2 = leerer Bereich, eben formatiert */
inline int8_t& keepFsState() {
  static int8_t s = -1;
  return s;
}
inline bool keepFs() {
  int8_t& up = keepFsState();
  if (up < 0) {
#if defined(ESP8266)
    LittleFSConfig cfg;
    cfg.setAutoFormat(false);  // nie fremde Daten formatieren – Daten des Anwenders bleiben
    LittleFS.setConfig(cfg);
#else
    LittleFS.setConfig(LittleFSConfig(false));
#endif
    up = LittleFS.begin() ? 1 : 0;
    // Neues Board: Bereich noch nie benutzt → formatieren ist verlustfrei (sonst gäbe es nur den
    // RAM, und der gilt nach einem Update nicht)
    if (!up && keepFsBlank() && LittleFS.format()) up = LittleFS.begin() ? 2 : 0;
    // Standard wiederherstellen: OTA beim Pico (Updater) und eigener Code dürfen wie bisher
    // selbst formatieren – nur Sketchyard tut es nie.
#if defined(ESP8266)
    LittleFSConfig def;
    LittleFS.setConfig(def);
#else
    LittleFS.setConfig(LittleFSConfig());
#endif
  }
  return up == 1;
}
inline void keepPath(char* b, size_t n, uint32_t tag) { snprintf(b, n, "/sy/%08lx", (unsigned long)tag); }
inline bool keepFlashGet(uint32_t tag, uint32_t& v) {
  if (!keepFs()) return false;
  char path[20];
  keepPath(path, sizeof(path), tag);
  File f = LittleFS.open(path, "r");
  if (!f) return false;
  uint32_t d[2] = {0, 0};
  bool ok = f.read(reinterpret_cast<uint8_t*>(d), sizeof(d)) == sizeof(d) && d[1] == ~d[0];
  f.close();
  if (ok) v = d[0];
  return ok;
}
inline bool keepFlashSet(uint32_t tag, uint32_t v) {
  if (!keepFs()) return false;
  if (!LittleFS.exists("/sy")) LittleFS.mkdir("/sy");
  char path[20];
  keepPath(path, sizeof(path), tag);
  File f = LittleFS.open(path, "w");
  if (!f) return false;
  uint32_t d[2] = {v, ~v};
  bool ok = f.write(reinterpret_cast<const uint8_t*>(d), sizeof(d)) == sizeof(d);
  f.close();
  return ok;
}
#endif
#else
#define SY_KEEP 0
#endif

}  // namespace sy
