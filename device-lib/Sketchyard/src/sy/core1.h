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
#include <stdlib.h>
#include <string.h>

#if defined(ARDUINO_ARCH_ESP32)
#include <freertos/FreeRTOS.h>
#include <freertos/task.h>
#define SY_CORE1_ESP32 1
#elif defined(ARDUINO_ARCH_RP2040)
#include <pico/critical_section.h>
#include <pico/multicore.h>
#include <pico/mutex.h>
#include <hardware/sync.h>
#include "platform.h"  // BootState/F_SAFE_ONCE für SafeOnceHold
#if !defined(USE_TINYUSB) && !defined(NO_USB) && __has_include(<USB.h>)
#include <USB.h>  // USB.mutex (öffentlich) – nach dem Reset von Kern 1 freigeben
#define SY_CORE1_USB_MUTEX 1
#endif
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
#if defined(ESP8266) || defined(__AVR__)
// Fehler „redefinition of 'void setup1()'“ in deinem Sketch? setup1/loop1 gibt es auf diesem Board
// nicht (ein Kern, kein RTOS). Zwei Kerne: RP2040/RP2350 oder ESP32/S3.
inline void setup1() {}  // setup1/loop1 are not available on this board (one core, no RTOS)
inline void loop1() {}   // setup1/loop1 are not available on this board (one core, no RTOS)
#endif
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
/** Wert holen und auf 0 setzen in einem Schritt (Wunsch aus loop1 geht nicht verloren). */
inline uint8_t take(volatile uint8_t& x) { return __atomic_exchange_n(&x, (uint8_t)0, __ATOMIC_ACQ_REL); }
/** Wort/Zeiger lesen, den der andere Kern schreibt (Flags, Text-Zeiger). */
template <class T>
inline T acquire(const T& x) { return __atomic_load_n(&x, __ATOMIC_ACQUIRE); }
/** Wort/Zeiger schreiben, den der andere Kern ohne Sperre liest (Gegenstück zu acquire). */
template <class T>
inline void release(T& x, T v) { __atomic_store_n(&x, v, __ATOMIC_RELEASE); }
#else
inline uint32_t load(const volatile uint32_t& x) { return x; }
inline void store(volatile uint32_t& x, uint32_t v) { x = v; }
template <class T>
inline T acquire(const T& x) { return x; }
template <class T>
inline void release(T& x, T v) { x = v; }
inline uint8_t take(volatile uint8_t& x) {
  uint8_t v = x;
  x = 0;
  return v;
}
#endif

/** Bits setzen/löschen ohne verlorene Schreibzugriffe zwischen loop und loop1. */
template <class T>
inline void bits(T& v, T f, bool on) {
  Lock l;
  release(v, on ? (T)(v | f) : (T)(v & (T)~f));  // has() liest ohne Sperre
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
  if (!b || (int32_t)(now - b) < 0) return 0;  // noch keins, oder loop1 war nach dem Lesen von now dran
  return now - b;
}

// ---------- Freigabe: loop1 darf schalten/melden ----------
// Erst am Ende von node.begin() gesetzt, im Safe-Mode nie (RP2040/RP2350: Kern 1 läuft schon vor
// setup(); node.loop1() wartet bis hierher, im Safe-Mode wird Kern 1 angehalten). Vorher verwirft
// die Bibliothek Ausgabe-Wünsche aus loop1 (SyOutput an, HA-Entitäten).
inline volatile uint32_t& runningRef() {
  static volatile uint32_t r = 0;
  return r;
}
inline bool running() { return load(runningRef()) != 0; }

/** Ereignisse (HaEvent, Trigger, Tag) aus loop1 – nicht gesendet, gezählt (loop1Service warnt). */
inline volatile uint32_t& eventDrops() {
  static volatile uint32_t n = 0;
  return n;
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
/** Am Ende von node.begin(): Task starten, wenn der Sketch setup1() oder loop1() hat.
 *  false = Task ließ sich nicht anlegen (kein Speicher). */
inline bool start() {
  if ((!setup1 && !loop1) || task()) return true;
  BaseType_t ok;
#if !defined(CONFIG_FREERTOS_UNICORE) && defined(portNUM_PROCESSORS) && portNUM_PROCESSORS > 1
  ok = xTaskCreatePinnedToCore(run, "loop1", SY_LOOP1_STACK, nullptr, 1, &task(), 0);
#else
  ok = xTaskCreate(run, "loop1", SY_LOOP1_STACK, nullptr, 1, &task());  // ein Kern: abwechselnd mit loop
#endif
  return ok == pdPASS;
}
inline bool used() { return setup1 || loop1; }
#elif defined(SY_CORE1_RP)
inline bool start() { return true; }  // arduino-pico startet Kern 1 selbst (vor setup())
inline bool used() { return setup1 || loop1; }

// ---------- RP: Kern 1 im Safe-Mode anhalten ----------
// Kern 1 läuft schon vor setup(). Im Safe-Mode muss er stehen, sonst wird ein Absturz in loop1 zum
// Boot-Loop. Nicht einfach multicore_reset_core1(): arduino-pico hält beim Flash-Schreiben (OTA,
// EEPROM, LittleFS) den anderen Kern über die FIFO-/Doorbell-IRQ an und wartet, bis er steht – ein
// Kern im Reset antwortet nie, OTA hinge. Darum parkt Kern 1 mit aktiver IRQ.
inline volatile uint32_t& haltRef() {
  static volatile uint32_t h = 0;
  return h;
}
inline volatile uint32_t& parkedRef() {
  static volatile uint32_t p = 0;
  return p;
}
/** Kern 1 bleibt hier stehen; die IRQ (Flash-Schreiben auf Kern 0) wird weiter bedient. */
[[noreturn]] inline void park() {
  store(parkedRef(), 1);
  for (;;) __wfi();
}
[[noreturn]] inline void parkEntry() {
#if defined(PICO_RP2350)
  // Handler hängt schon (main1() hat ihn vor setup1 eingetragen); nach dem Reset nur die IRQ auf
  // diesem Kern wieder einschalten – ein zweites irq_add_shared_handler kann den Platz sprengen.
  irq_set_enabled(multicore_doorbell_irq_num(_MFIFO::_doorbell), true);
#else
  rp2040.fifo.registerCore();  // wie main1() in arduino-pico: exklusiver FIFO-IRQ für idleOtherCore()
#endif
  park();
}
}  // namespace core1
}  // namespace sy
// newlib-Sperren aus arduino-pico (lock.cpp); Namen ohne C++-Verzierung
extern recursive_mutex_t syMallocMutex_ __asm__("__lock___malloc_recursive_mutex");
extern recursive_mutex_t sySfpMutex_ __asm__("__lock___sfp_recursive_mutex");
extern recursive_mutex_t syEnvMutex_ __asm__("__lock___env_recursive_mutex");
// lwIP-Sperre (lwip_wrap.cpp); schwach: ohne Netz-Bibliothek nicht mitgelinkt → Adresse 0
extern recursive_mutex_t syLwipMutex_ __asm__("__lwipMutex") __attribute__((weak));
// alle auto_init_mutex/auto_init_recursive_mutex (Linker-Skript, pico_sync)
extern lock_core_t syMutexArrayStart_ __asm__("__mutex_array_start");
extern lock_core_t syMutexArrayEnd_ __asm__("__mutex_array_end");
namespace sy {
namespace core1 {
static_assert(sizeof(mutex_t) == sizeof(recursive_mutex_t), "mutex array: mutex_t and recursive_mutex_t differ in size");

/** Besitzer „Kern 1“ → frei. Bei mutex_t liegt enter_count im Füllbyte (gleiche Größe, s. o.). */
inline void freeIfCore1(recursive_mutex_t* m) {
  if (m && m->owner == (lock_owner_id_t)1) {
    m->enter_count = 0;
    m->owner = LOCK_INVALID_OWNER_ID;
  }
}
/** Nach dem Reset von Kern 1 (er steht): Sperren freigeben, die er dabei gehalten hat. */
inline void freeCore1Locks() {
  // Spinlocks: RP2040 in Hardware (SIO), RP2350 in Software (_sw_spin_locks im RAM, Erratum E2).
  // Kern 0 hält hier nur unsere (unter Lock, Interrupts aus) – alle anderen gesetzten hielt Kern 1.
  uint32_t ours = spin_lock_get_num(rpCs_.cs.spin_lock);
  for (uint32_t i = 0; i < NUM_SPIN_LOCKS; i++) {
    spin_lock_t* s = spin_lock_instance(i);
    if (i != ours && is_spin_locked(s)) spin_unlock_unsafe(s);
  }
  // alle statischen Mutexe (malloc/stdio/env, ADC, PIO, IRQ …) und lwIP
  for (lock_core_t* l = &syMutexArrayStart_; l < &syMutexArrayEnd_; l = &reinterpret_cast<recursive_mutex_t*>(l)[1].core)
    freeIfCore1(reinterpret_cast<recursive_mutex_t*>(l));
  freeIfCore1(&syLwipMutex_);
#if defined(SY_CORE1_USB_MUTEX)
  freeIfCore1(reinterpret_cast<recursive_mutex_t*>(&USB.mutex));  // Serial (USB) aus loop1
#endif
  // Nicht erreichbar (private Glieder in arduino-pico): SerialUART _mutex/_fifoMutex, SerialPIO _mutex,
  // _MFIFO _idleMutex. Hielt Kern 1 eine davon, bleibt diese Schnittstelle bis zum Neustart stumm.
}

/** Ergebnis von halt(). */
enum class Halt : uint8_t {
  None,     // kein loop1
  Parked,   // node.loop1() hat selbst geparkt
  Reset,    // Kern 1 hart zurückgesetzt, Sperren gelöst
  Restart,  // Kern 1 hielt malloc/lwIP und gab sie nicht frei → Neustart nötig (Heap/lwIP evtl. halb geändert)
};
/** Sperre holen, bevor Kern 1 zurückgesetzt wird: dann steckt er sicher nicht in malloc/lwIP. */
inline bool grab(recursive_mutex_t* m) {
  if (!m || !recursive_mutex_is_initialized(m)) return true;  // gibt es nicht / nie benutzt
  return recursive_mutex_enter_timeout_ms(m, 200);
}
/** Safe-Mode (Kern 0, in begin()): erst höflich – node.loop1() parkt selbst –, nach waitMs hart:
 *  lwIP-, stdio-, env- und malloc-Sperre holen (Reihenfolge wie im Code, der sie verschachtelt),
 *  Reset, von Kern 1 gehaltene Sperren lösen, Neustart in park().
 *  Hält Kern 1 malloc oder lwIP länger als 200 ms, wäre ein Reset mitten in der Änderung → Restart:
 *  der Aufrufer startet neu (Safe-Mode bleibt). anyway = trotzdem zurücksetzen (zweiter Versuch). */
inline Halt halt(bool anyway = false, uint32_t waitMs = 2000) {
  if (!used()) return Halt::None;
  store(haltRef(), 1);
  uint32_t t = millis();
  while (!load(parkedRef()) && millis() - t < waitMs) delay(1);
  if (load(parkedRef())) return Halt::Parked;
  recursive_mutex_t* lw = &syLwipMutex_;
  recursive_mutex_t* order[] = {lw, &sySfpMutex_, &syEnvMutex_, &syMallocMutex_};
  bool got[4];
  bool bad = false;
  for (int i = 0; i < 4; i++) {
    got[i] = grab(order[i]);
    if (!got[i] && (order[i] == lw || order[i] == &syMallocMutex_)) bad = true;
  }
  if (bad && !anyway) {
    for (int i = 3; i >= 0; i--)
      if (got[i] && order[i] && recursive_mutex_is_initialized(order[i])) recursive_mutex_exit(order[i]);
    return Halt::Restart;  // Kern 1 läuft weiter; Neustart folgt sofort
  }
  {
    Lock l;  // Kern 1 steckt so sicher nicht in unserem kritischen Abschnitt
    multicore_reset_core1();
    freeCore1Locks();
  }
  for (int i = 3; i >= 0; i--)
    if (got[i] && order[i] && recursive_mutex_is_initialized(order[i])) recursive_mutex_exit(order[i]);
  rp2040.fifo.clear();
  multicore_launch_core1(parkEntry);
  t = millis();
  while (!load(parkedRef()) && millis() - t < 100) delay(1);
  return Halt::Reset;
}
inline bool halted() { return load(haltRef()) != 0; }

// ---------- Start nach „Kern 1 in malloc“ (F_SAFE_ONCE): Kern 1 gleich beim ersten malloc stoppen ----------
// Läuft vor main(), also bevor Kern 1 startet: Kern 0 hält die malloc-Sperre (rekursiv – Kern 0
// darf weiter malloc). Kern 1 bleibt beim ersten malloc stehen, mit gesperrten Interrupts – er
// könnte idleOtherCore() nicht beantworten, ein Flash-Schreiben auf Kern 0 (LittleFS, EEPROM, OTA)
// hinge. Darum hält begin() ihn ganz am Anfang an (haltHeld), noch vor der Pin-Tabelle.
struct SafeOnceHold {
  bool on = false;
  SafeOnceHold() {
#if !defined(__FREERTOS)
    BootState p;
    persistRead(p);
    if ((p.magic & 0xFFFF0000u) == MAGIC && (p.flags & F_SAFE_ONCE) && (p.flags & ~(uint32_t)F_MASK) == fwTag() &&
        recursive_mutex_is_initialized(&syMallocMutex_)) {
      recursive_mutex_enter_blocking(&syMallocMutex_);
      on = true;
    }
#endif
  }
  void release() {
    if (on) {
      on = false;
      recursive_mutex_exit(&syMallocMutex_);
    }
  }
};
inline SafeOnceHold safeOnceHold_;
/** begin(), ganz am Anfang: hielt der Konstruktor die Sperre, Kern 1 anhalten und freigeben.
 *  held = dieser Start ist der F_SAFE_ONCE-Start. */
inline Halt haltHeld(bool& held) {
  held = safeOnceHold_.on;
  if (!held) return Halt::None;
  Halt h = used() ? halt(true, 20) : Halt::None;
  safeOnceHold_.release();
  return h;
}
#else
inline bool start() { return true; }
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

#ifndef SY_LOOP1_OLD_TEXTS
#define SY_LOOP1_OLD_TEXTS 16  // getauschte Text-Puffer, bis loop sie freigibt
#endif
#ifndef SY_LOOP1_LOG_N
#define SY_LOOP1_LOG_N 8  // Log-Zeilen aus loop1, bis loop sie ausgibt
#endif

namespace sy {
namespace core1 {

// ---------- Texte aus loop1 (HaSensor speichert jeden Wert als Text) ----------
// loop liest den alten Puffer vielleicht gerade (Senden). Darum aus loop1: neuer Puffer, Zeiger
// tauschen, den alten erst im nächsten Ha::loop() freigeben – dort liest loop sicher keinen mehr.
inline SyQueue<char*, SY_LOOP1_OLD_TEXTS>& oldTexts() {
  static SyQueue<char*, SY_LOOP1_OLD_TEXTS> q;
  return q;
}
/** Verworfene Werte aus loop1 (nur loop1 zählt hoch, loop1Service meldet die Differenz). */
inline volatile uint32_t& textDrops() {
  static volatile uint32_t n = 0;
  return n;
}
/** Aus loop1 statt realloc. false = nicht übernommen (kein Speicher, oder loop gibt seit
 *  SY_LOOP1_OLD_TEXTS Änderungen nichts frei – dann läuft loop gerade nicht); gezählt in textDrops(). */
inline bool swapText(char*& dst, const char* src, size_t n) {
  auto& q = oldTexts();
  char* p = q.size() < q.capacity() ? static_cast<char*>(malloc(n)) : nullptr;  // ein Schreiber: Platz bleibt
  if (!p) {
    store(textDrops(), load(textDrops()) + 1);
    return false;
  }
  memcpy(p, src, n);
  char* old;
  {
    Lock l;
    old = dst;
    release(dst, p);  // states() liest ohne Sperre
  }
  if (old) q.push(old);
  return true;
}
/** loop (Anfang von Ha::loop): alte Text-Puffer aus loop1 freigeben. */
inline void freeOldTexts() {
#if SY_DUAL || defined(SY_CORE1_HOST)
  char* p;
  while (oldTexts().pop(p)) free(p);
#endif
}

// ---------- Logs aus loop1 ----------
struct LogLine {
  char lvl;
  char text[119];
};
inline SyQueue<LogLine, SY_LOOP1_LOG_N>& logs() {
  static SyQueue<LogLine, SY_LOOP1_LOG_N> q;
  return q;
}
/** Aus loop1: Zeile vormerken (voll → nur gezählt, logs().dropped()). */
inline void queueLog(char lvl, const char* text) {
  LogLine l;
  l.lvl = lvl;
  strncpy(l.text, text, sizeof(l.text) - 1);
  l.text[sizeof(l.text) - 1] = 0;
  logs().push(l);
}

}  // namespace core1
}  // namespace sy
