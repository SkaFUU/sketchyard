// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// Baustein sleep: Tiefschlaf zwischen den Meldungen (ESP32-Familie, ESP8266).
//  - Aufwachen per Timer (SY_SLEEP_S) und/oder Weck-Pin (ESP32: RTC-GPIO, C3: GPIO 0–5)
//  - ESP8266: Timer weckt über die Brücke GPIO16 (D0) → RST; ein Taster an RST weckt ebenfalls
//  - Ausgänge schlafen im Ruhepegel; ESP32 hält den Pegel fest (gpio_hold), ESP8266 kann das nicht
//  - kleiner Zustand im RTC-Speicher (überlebt den Tiefschlaf, nicht das Einschalten)
// Entscheidungen (wann schlafen, Befehle, Discovery) stehen testbar in sy/sleepcore.h.
#include <Arduino.h>
#include "sleepcore.h"
#include "platform.h"
#include "../SketchyardIO.h"
#if defined(ESP32)
#include <esp_sleep.h>
#include <driver/gpio.h>
#if SOC_RTCIO_INPUT_OUTPUT_SUPPORTED
#include <driver/rtc_io.h>
#endif
#endif

namespace sy {

struct SleepRtc {
  uint32_t magic;
  uint32_t discTag;  // Firmware, deren Discovery zuletzt vollständig gesendet wurde
  uint32_t wakes;    // Aufwachen seit dem letzten Start
  uint32_t discDone;  // A26b: so viele Entitäten (von vorn) haben ihre Discovery sicher gesendet, Rest fehlt noch
};
static constexpr uint32_t SLEEP_MAGIC = 0x534C5031;  // "SLP1"

#if defined(ESP32)
RTC_NOINIT_ATTR static SleepRtc rtcSleep;  // RTC-Speicher: bleibt im Tiefschlaf erhalten
#endif

inline void sleepRead(SleepRtc& s) {
#if defined(ESP8266)
  ESP.rtcUserMemoryRead(100, reinterpret_cast<uint32_t*>(&s), sizeof(s));  // Block 100–103 (64–67 Boot, 68–91 keep)
#elif defined(ESP32)
  s = rtcSleep;
#endif
}

inline void sleepWrite(const SleepRtc& s) {
#if defined(ESP8266)
  ESP.rtcUserMemoryWrite(100, reinterpret_cast<uint32_t*>(const_cast<SleepRtc*>(&s)), sizeof(s));
#elif defined(ESP32)
  rtcSleep = s;
#endif
}

/** Weckgrund aus dem Reset-Grund (und beim ESP32 der Weckquelle). */
inline Wake wakeCause(Reset r) {
  if (r != Reset::DeepSleep) return Wake::Start;
#if defined(ESP32)
  switch (esp_sleep_get_wakeup_cause()) {
    case ESP_SLEEP_WAKEUP_EXT0:
    case ESP_SLEEP_WAKEUP_EXT1:
    case ESP_SLEEP_WAKEUP_GPIO: return Wake::Pin;
    default: return Wake::Timer;
  }
#else
  return Wake::Timer;  // ESP8266: Timer und Taster an RST sehen gleich aus
#endif
}

/** Nach dem Aufwachen: festgehaltene Ausgänge (und beim C3/C6 den Weck-Pin) freigeben
 *  (ioBeginAll hat den Pegel schon gesetzt). */
inline void sleepHoldRelease(int wakePin = -1) {
#if defined(ESP32)
  for (IoItem* i = IoItem::first(); i; i = i->next()) {
    uint8_t hp[4];
    for (uint8_t k = 0, n = i->holdPins(hp); k < n; k++) gpio_hold_dis((gpio_num_t)hp[k]);  // Expander halten selbst
  }
#if !SOC_PM_SUPPORT_EXT0_WAKEUP && SOC_GPIO_SUPPORT_DEEPSLEEP_WAKEUP
  if (wakePin >= 0) gpio_hold_dis((gpio_num_t)wakePin);
#else
  (void)wakePin;
#endif
#if !SOC_GPIO_SUPPORT_HOLD_SINGLE_IO_IN_DSLP
  gpio_deep_sleep_hold_dis();
#endif
#else
  (void)wakePin;
#endif
}

/** Ausgänge in den Ruhepegel und (ESP32) dort festhalten, dann Tiefschlaf. Kehrt nie zurück.
 *  s = 0: nur Weck-Pin (ESP8266: nur RST). pin < 0: kein Weck-Pin. level: Pegel, der weckt. */
[[noreturn]] inline void deepSleep(uint32_t s, int pin, int level) {
  ioIdleAll();
#if defined(ESP32)
  for (IoItem* i = IoItem::first(); i; i = i->next()) {
    uint8_t hp[4];  // Ausgänge und Steuer-Pins (HX711 SCK high = aus); Expander-Kanäle: Chip hält den Pegel
    for (uint8_t k = 0, n = i->holdPins(hp); k < n; k++) gpio_hold_en((gpio_num_t)hp[k]);
  }
#if !SOC_GPIO_SUPPORT_HOLD_SINGLE_IO_IN_DSLP
  gpio_deep_sleep_hold_en();
#endif
  if (s) esp_sleep_enable_timer_wakeup((uint64_t)s * 1000000ULL);
  if (pin >= 0) {
#if SOC_PM_SUPPORT_EXT0_WAKEUP
    esp_sleep_enable_ext0_wakeup((gpio_num_t)pin, level ? 1 : 0);
#if SOC_RTCIO_INPUT_OUTPUT_SUPPORTED
    // Ruhepegel des Weck-Pins im Schlaf halten (externer Widerstand ist trotzdem besser)
    if (level) {
      rtc_gpio_pullup_dis((gpio_num_t)pin);
      rtc_gpio_pulldown_en((gpio_num_t)pin);
    } else {
      rtc_gpio_pulldown_dis((gpio_num_t)pin);
      rtc_gpio_pullup_en((gpio_num_t)pin);
    }
#endif
#elif SOC_GPIO_SUPPORT_DEEPSLEEP_WAKEUP
    // C3/C6: Pull gegen den Weck-Pegel setzen und im Schlaf festhalten (nach dem Aufwachen:
    // sleepHoldRelease). Wirkung im C3-Tiefschlaf NICHT nachgewiesen – im A20-Test wirkte ein
    // interner Pull dort nicht. Nötig ist ein externer Widerstand (Doku + Hinweis in der App).
    gpio_set_direction((gpio_num_t)pin, GPIO_MODE_INPUT);
    gpio_set_pull_mode((gpio_num_t)pin, level ? GPIO_PULLDOWN_ONLY : GPIO_PULLUP_ONLY);
    gpio_hold_en((gpio_num_t)pin);
    esp_deep_sleep_enable_gpio_wakeup(1ULL << pin, level ? ESP_GPIO_WAKEUP_GPIO_HIGH : ESP_GPIO_WAKEUP_GPIO_LOW);
#endif
  }
  Serial.flush();
  esp_deep_sleep_start();
#elif defined(ESP8266)
  (void)pin;
  (void)level;
  uint64_t us = (uint64_t)s * 1000000ULL;
  if (us > ESP.deepSleepMax()) us = ESP.deepSleepMax();  // ESP8266: höchstens ~3 h
  Serial.flush();
  ESP.deepSleep(us);  // 0 = bis RST
#endif
  while (true) {
  }
}

}  // namespace sy
