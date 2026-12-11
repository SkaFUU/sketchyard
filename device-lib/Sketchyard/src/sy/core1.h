// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// Zwei Kerne: setup1()/loop1() neben setup()/loop() (A32).
//
//   SyShared<float> mittel;                    // Wert, den beide Seiten lesen/schreiben
//   void setup1() { /* Pins für loop1 */ }
//   void loop1()  { node.loop1(); mittel.set(adcMittel()); }   // schnell messen
//   void loop()   { node.loop(); temp.setValue(mittel.get()); } // melden (HA, MQTT, Logs)
//
// RP2040/RP2350: arduino-pico startet setup1/loop1 selbst auf Kern 1 – parallel zu setup().
// ESP32/S3: Sketchyard startet nach node.begin() einen Task „loop1“ auf Kern 0 (das WLAN läuft dort
//   mit höherer Priorität weiter). C3/S2/C6/H2 haben einen Kern: loop1 läuft abwechselnd mit loop.
// ESP8266/AVR: kein loop1 (Sketchyard.h definiert dort leere setup1/loop1 → „redefinition“).
//
// Regel: HA, MQTT, Logs und Netz gehören in loop(). Aus loop1 sind trotzdem sicher:
//   - Entitäten setzen (setValue/setState, io.X.set()): der Wert gilt sofort, gesendet wird im
//     nächsten node.loop() (F_STATE + „deferred“).
//   - node.log(): landet in einem kleinen Ring, loop gibt ihn aus (voll → „n Zeilen verloren“).
//   - Ereignisse (HaEvent, Trigger, Tag) NICHT – dafür SyQueue nach loop schicken.
//   - interlock/setMaxOn werden nur in loop ausgewertet.
// Daten tauschen: SyShared<T> (kleine T, kurzer kritischer Abschnitt), SyQueue<T,N> (Ring ohne
// Sperre, genau ein Schreiber und ein Leser).
#include <Arduino.h>
#include <stdint.h>
#include <string.h>

#if defined(ARDUINO_ARCH_ESP32)
#include <freertos/FreeRTOS.h>
#include <freertos/task.h>
#define SY_CORE1_ESP32 1
#elif defined(ARDUINO_ARCH_RP2040)
#include <pico/critical_section.h>
#define SY_CORE1_RP 1
#elif !defined(ARDUINO)
#define SY_CORE1_HOST 1  // Host-Tests (test/core1_test.cpp)
#endif

#if defined(SY_CORE1_ESP32) || defined(SY_CORE1_RP)
#define SY_DUAL 1  // setup1()/loop1() möglich
extern void setup1() __attribute__((weak));
extern void loop1() __attribute__((weak));
#else
#define SY_DUAL 0
#endif

#ifndef SY_LOOP1_STACK
#define SY_LOOP1_STACK 8192  // ESP32: Stack des Tasks loop1 in Byte
#endif
#ifndef SY_LOOP1_WDT_S
#define SY_LOOP1_WDT_S 30  // loop1 (mit node.loop1()) so lange nicht gelaufen → Watchdog-Neustart; 0 = aus
#endif

namespace sy {
namespace core1 {

// ---------- kritischer Abschnitt (eine Sperre für alles: Flags der Entitäten, SyShared) ----------
#if defined(SY_CORE1_ESP32)
inline portMUX_TYPE mux_ = portMUX_INITIALIZER_UNLOCKED;
struct Lock {
  Lock() { portENTER_CRITICAL_SAFE(&mux_); }
  ~Lock() { portEXIT_CRITICAL_SAFE(&mux_); }
};
#elif defined(SY_CORE1_RP)
struct RpCs {
  critical_section_t cs;  // vor der dynamischen Initialisierung mit 0 gefüllt
  RpCs() { init(); }
  void init() {
    if (!cs.spin_lock) critical_section_init(&cs);
  }
};
inline RpCs rpCs_;  // läuft vor main(), also bevor Kern 1 startet
struct Lock {
  Lock() {
    rpCs_.init();
    critical_section_enter_blocking(&rpCs_.cs);
  }
  ~Lock() { critical_section_exit(&rpCs_.cs); }
};
#elif defined(SY_CORE1_HOST)
inline bool hostLock_ = false;
struct Lock {
  Lock() {
    while (__atomic_test_and_set(&hostLock_, __ATOMIC_ACQUIRE)) {
    }
  }
  ~Lock() { __atomic_clear(&hostLock_, __ATOMIC_RELEASE); }
};
#else
struct Lock {  // ein Kern, kein loop1: nichts zu sperren
  Lock() {}
};
#endif

// ---------- atomare Zugriffe auf Wörter (Indizes, Zeitstempel, Merker) ----------
#if SY_DUAL || defined(SY_CORE1_HOST)
inline uint32_t load(const volatile uint32_t& x) { return __atomic_load_n(&x, __ATOMIC_ACQUIRE); }
inline void store(volatile uint32_t& x, uint32_t v) { __atomic_store_n(&x, v, __ATOMIC_RELEASE); }
#else
inline uint32_t load(const volatile uint32_t& x) { return x; }
inline void store(volatile uint32_t& x, uint32_t v) { x = v; }
#endif

/** Bits setzen/löschen ohne verlorene Schreibzugriffe zwischen loop und loop1. */
template <class T>
inline void bits(T& v, T f, bool on) {
  Lock l;
  v = on ? (T)(v | f) : (T)(v & (T)~f);
}

// ---------- läuft der Aufruf in loop1? ----------
#if defined(SY_CORE1_ESP32)
inline TaskHandle_t& task() {
  static TaskHandle_t h = nullptr;
  return h;
}
inline bool inLoop1() {
  TaskHandle_t t = task();
  return t && !xPortInIsrContext() && xTaskGetCurrentTaskHandle() == t;
}
#elif defined(SY_CORE1_RP)
inline bool inLoop1() { return get_core_num() == 1; }
#elif defined(SY_CORE1_HOST)
inline thread_local bool hostInLoop1 = false;  // Test setzt das im „loop1“-Thread
inline bool inLoop1() { return hostInLoop1; }
#else
inline bool inLoop1() { return false; }
#endif

// ---------- Zustände aus loop1: im nächsten node.loop() senden ----------
inline volatile uint32_t& deferredRef() {
  static volatile uint32_t d = 0;
  return d;
}
/** Aus loop1: F_STATE ist gesetzt, ha soll die Entitäten erneut durchgehen. */
inline void defer() { store(deferredRef(), 1); }
inline bool deferredPending() { return load(deferredRef()) != 0; }
/** loop: Merker holen und löschen (danach gesetzte F_STATE führen zu einem neuen Merker). */
inline bool takeDeferred() {
  if (!deferredPending()) return false;
#if SY_DUAL || defined(SY_CORE1_HOST)
  return __atomic_exchange_n(&deferredRef(), 0u, __ATOMIC_ACQ_REL) != 0;
#else
  deferredRef() = 0;
  return true;
#endif
}

// ---------- Lebenszeichen von loop1 (Watchdog-Kopplung) ----------
inline volatile uint32_t& beatRef() {
  static volatile uint32_t b = 0;
  return b;
}
/** loop1 ist gerade gelaufen (node.loop1(); beim ESP32 auch der Task nach jedem loop1()). */
inline void beat() {
  uint32_t t = millis();
  store(beatRef(), t ? t : 1);  // 0 = noch nie
}
/** Millisekunden seit dem letzten Lebenszeichen; 0 = noch keins (Kopplung noch nicht aktiv). */
inline uint32_t sinceBeat(uint32_t now) {
  uint32_t b = load(beatRef());
  return b ? now - b : 0;
}

// ---------- ESP32: Task loop1 ----------
#if defined(SY_CORE1_ESP32)
inline void run(void*) {
  if (setup1) setup1();
  if (!loop1) {
    vTaskDelete(nullptr);
    return;
  }
  uint32_t y = millis();
  for (;;) {
    loop1();
    beat();
    // Leerlauf-Task und niedrige Prioritäten dürfen spätestens alle 20 ms einmal laufen
    if (millis() - y >= 20) {
      vTaskDelay(1);
      y = millis();
    } else {
      taskYIELD();
    }
  }
}
/** Am Ende von node.begin(): Task starten, wenn der Sketch setup1() oder loop1() hat. */
inline void start() {
  if ((!setup1 && !loop1) || task()) return;
#if !defined(CONFIG_FREERTOS_UNICORE) && defined(portNUM_PROCESSORS) && portNUM_PROCESSORS > 1
  xTaskCreatePinnedToCore(run, "loop1", SY_LOOP1_STACK, nullptr, 1, &task(), 0);
#else
  xTaskCreate(run, "loop1", SY_LOOP1_STACK, nullptr, 1, &task());  // ein Kern: abwechselnd mit loop
#endif
}
inline bool used() { return setup1 || loop1; }
#elif defined(SY_CORE1_RP)
inline void start() {}  // arduino-pico startet Kern 1 selbst
inline bool used() { return setup1 || loop1; }
#else
inline void start() {}
inline bool used() { return false; }
#endif

}  // namespace core1
}  // namespace sy

/**
 * Wert, den loop und loop1 gemeinsam nutzen. T muss trivial kopierbar sein (Zahlen, structs ohne
 * Zeiger/String). Zugriffe sperren kurz die Interrupts – gedacht für kleine T (unter 64 Byte).
 */
template <class T>
class SyShared {
  static_assert(__is_trivially_copyable(T), "SyShared<T>: T must be trivially copyable (no String, no pointers to heap)");

public:
  SyShared() : v_() {}
  explicit SyShared(const T& v) : v_(v) {}
  void set(const T& v) {
    sy::core1::Lock l;
    v_ = v;
  }
  T get() const {
    sy::core1::Lock l;
    return v_;
  }
  /** Lesen und ändern ohne Lücke dazwischen, z. B. update([](long& n) { n++; }). Kurz halten! */
  template <class F>
  void update(F f) {
    sy::core1::Lock l;
    f(v_);
  }

private:
  T v_;
};

/**
 * Ring für Ereignisse/Messwerte von genau EINEM Schreiber zu genau EINEM Leser (z. B. loop1 → loop),
 * ohne Sperre. push() gibt false zurück, wenn der Ring voll ist (dropped() zählt das).
 */
template <class T, uint16_t N>
class SyQueue {
  static_assert(N > 0, "SyQueue<T, N>: N must be at least 1");

public:
  bool push(const T& v) {
    uint32_t h = sy::core1::load(head_);
    uint32_t n = next(h);
    if (n == sy::core1::load(tail_)) {
      sy::core1::store(dropped_, sy::core1::load(dropped_) + 1);
      return false;
    }
    buf_[h] = v;
    sy::core1::store(head_, n);  // erst jetzt sieht der Leser den Eintrag
    return true;
  }
  bool pop(T& v) {
    uint32_t t = sy::core1::load(tail_);
    if (t == sy::core1::load(head_)) return false;
    v = buf_[t];
    sy::core1::store(tail_, next(t));  // erst jetzt darf der Schreiber den Platz neu belegen
    return true;
  }
  bool empty() const { return sy::core1::load(head_) == sy::core1::load(tail_); }
  uint16_t size() const {
    uint32_t h = sy::core1::load(head_), t = sy::core1::load(tail_);
    return (uint16_t)(h >= t ? h - t : h + N + 1 - t);
  }
  static constexpr uint16_t capacity() { return N; }
  /** Wie oft push() wegen vollem Ring nichts annahm (seit dem Start). */
  uint32_t dropped() const { return sy::core1::load(dropped_); }

private:
  static uint32_t next(uint32_t i) { return i == N ? 0 : i + 1; }
  T buf_[N + 1];
  volatile uint32_t head_ = 0, tail_ = 0, dropped_ = 0;
};
