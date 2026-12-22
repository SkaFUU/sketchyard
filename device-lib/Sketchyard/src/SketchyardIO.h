// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// Pin-Tabelle (E/A) – die Bausteine hinter  io.NAME  (Sketchyard, MIT).
//
// Die App erzeugt aus der Pin-Tabelle des Geräts die Datei sketchyard_io.h (Konstanten + Objekte).
// Man muss diese Klassen nicht selbst anlegen; von Hand geht es aber genauso:
//   SyRelay pumpe(15);            // aktiv LOW, Start AUS
//   SyButton taster(14);          // Pull-up, gedrückt = LOW, 30 ms entprellt
//   void setup() { node.begin(); }                    // setzt alle Ruhepegel zuerst
//   void loop()  { node.loop(); if (taster.clicked()) pumpe.toggle(); }
// Ohne die übrigen Bausteine: io.begin() in setup(), io.loop() am Anfang von loop().
//
// Sicherheit (gilt für alle Ausgänge):
//  - Ruhepegel wird geschrieben, BEVOR der Pin Ausgang wird – kein Zucken beim Start. Vor
//    node.begin() (Bootloader, Start des Chips) steuert die Firmware den Pin noch nicht: kritische
//    Ausgänge zusätzlich mit Pull-Widerstand auf den Ruhepegel ziehen.
//  - Verriegelung (z. B. Rollo auf/ab): nie beide an, Umschaltpause, auch bei schnellen Befehlen.
//  - Laufzeitbegrenzung: Ausgang geht nach der eingestellten Zeit selbst aus.
//  - OTA-Update und Safe-Mode: alle Ausgänge im Ruhepegel.
#include <Arduino.h>
#include <stdint.h>
#include "sy/core1.h"  // loop1: verriegelte Ausgänge schaltet node.loop()
#if defined(ESP32)
#include <driver/gpio.h>
#elif defined(ARDUINO_ARCH_RP2040)
#include <hardware/gpio.h>
#endif
#ifndef SY_HA
#define SY_HA 0
#endif
#if SY_HA
#include "sy/mqtt.h"
#include "sy/ha.h"
#endif
#include "SketchyardPLC.h"
#include "sy/keep.h"
#include "sy/persist.h"  // SyPersist<T>: dauerhafte Variablen (laden/sichern mit den IO-Zyklen)
#include "sy/pulse.h"

// analogReadMilliVolts() (werkskalibriert) gibt es nur im ESP32-Core
#ifndef SY_ADC_MV
#if defined(ESP32)
#define SY_ADC_MV 1
#else
#define SY_ADC_MV 0
#endif
#endif

#if defined(ESP8266) || defined(ESP32)
#define SY_IO_ISR IRAM_ATTR
#else
#define SY_IO_ISR
#endif

class SyPwm;

namespace sy {

/**
 * Port-Expander (PCF8574 …): stellt Kanäle für Eingänge, Taster, Ausgänge und Relais bereit.
 * Eigene Liste (kein IoItem); ioBeginAll/ioLoopAll/ioIdleAll rufen start/poll/flush.
 *
 * Für E1 (A32) – Regel für alle Expander-Typen:
 *   io.X.set()/on()/off() auf einem Expander-Kanal schreibt NUR den Pegel des Kanals in den
 *   Schattenspeicher (ein Byte je Kanal, atomar) und setzt das Dirty-Flag. Es läuft dabei KEIN I2C.
 *   Der Bus wird ausschließlich aus loop()/setup() bedient: ioLoopAll → poll() (schreibt, wenn
 *   dirty, dann liest es), ioBeginAll und ioIdleAll → flush(). Darum darf set() auch aus einem
 *   anderen Kontext kommen (Timer-Callback, zweiter Kern), ohne den Bus zu stören; geschrieben
 *   wird dann im nächsten loop(). Kein I2C in einer ISR, auch nicht in abgeleiteten Klassen.
 *   Kein Lese-Ändern-Schreiben auf einem gemeinsamen Byte: jeder Kanal hat sein eigenes Byte,
 *   loop() setzt erst dirty zurück und baut dann das Port-Byte – ein set() dazwischen setzt
 *   dirty erneut und geht nicht verloren.
 * Neue Typen (MCP23017, PCF8575 …): von Expander ableiten, start/poll/writePort umsetzen; der
 * Code der Zeilen (SyOutput, SyInput …) bleibt unverändert.
 */
class Expander {
public:
  static constexpr uint8_t MAX_CH = 16;
  explicit Expander(uint8_t channels) : n_(channels > MAX_CH ? MAX_CH : channels) {
    for (uint8_t i = 0; i < MAX_CH; i++) lvl_[i] = 1;
    next_ = first();
    first() = this;
  }
  static Expander*& first() {
    static Expander* f = nullptr;
    return f;
  }
  Expander* next() const { return next_; }
  uint8_t channels() const { return n_; }

  /** Kanal als Ausgang mit Startpegel (ab dem nächsten flush). idleHigh: Pegel „aus“ (Erweiterungsboard:
   *  sicherer Zustand bei Verbindungsverlust; I2C-Expander brauchen ihn nicht). */
  virtual void chOutput(uint8_t ch, bool high, bool idleHigh) {
    (void)idleHigh;
    if (ch >= n_) return;
    out_ |= (uint16_t)1 << ch;
    chWrite(ch, high);
  }
  /** Kanal als Eingang (Pull-up des Expanders, falls er einen hat; pull: 0 aus, 1 Pull-up). */
  virtual void chInput(uint8_t ch, uint8_t pull) {
    (void)pull;
    if (ch >= n_) return;
    out_ &= (uint16_t)~((uint16_t)1 << ch);
    chWrite(ch, true);
  }
  /** Pegel eines Ausgangs-Kanals: nur Schattenspeicher + dirty, kein I2C (siehe oben). */
  virtual void chWrite(uint8_t ch, bool high) {
    if (ch >= n_) return;
    __atomic_store_n(&lvl_[ch], (uint8_t)(high ? 1 : 0), __ATOMIC_RELAXED);
    __atomic_store_n(&dirty_, (uint8_t)1, __ATOMIC_RELEASE);
  }
  /** Zuletzt gelesener Pegel am Kanal (aus poll()). */
  virtual bool chRead(uint8_t ch) const { return ch < n_ && ((in_ >> ch) & 1); }

  // A34: Funktionen über Ein/Aus hinaus (nur das Erweiterungsboard; I2C-Expander: ohne Wirkung).
  // Gleiche Regel: nur Schattenspeicher + dirty, Busverkehr ausschließlich aus loop().
  // Modi = sy::ext::Mode (extproto.h; hier nicht eingebunden, weil dessen Namen wie LED/READ mit
  // #define im Sketch kollidieren könnten – sy/extboard.h prüft die Werte per static_assert).
  static constexpr uint8_t EXT_PWM = 3, EXT_ADC = 4;
  /** Kanal anmelden (Modus/a/b wie sy::ext::Mode, aus begin() der Zeile). false = kann dieser Expander nicht. */
  virtual bool chMode(uint8_t ch, uint8_t mode, uint8_t a, uint8_t b) {
    (void)ch, (void)mode, (void)a, (void)b;
    return false;
  }
  /** Stellwert 0..255 (PWM) bzw. Winkel 0..180 (Servo). */
  virtual void chPut(uint8_t ch, uint8_t v) { (void)ch, (void)v; }
  /** Messwert (ADC 0..1023; DS18B20: int16 in 1/100 °C). */
  virtual uint16_t chValue(uint8_t ch) const {
    (void)ch;
    return 0;
  }
  /** Erweiterungsboard (Stepper, LED-Streifen: sy/extboard.h) oder nullptr. */
  virtual class ExtBoard* asExt() { return nullptr; }
  /** Antwortet der Chip (letzter Zugriff ok)? */
  bool online() const { return ok_; }

  /** Bus und Chip einrichten, Eingänge erstmals lesen (ioBeginAll, vor den Zeilen). */
  virtual void start() = 0;
  /** Jeder Zyklus (ioLoopAll, vor den Zeilen): schreiben, wenn dirty; Eingänge lesen. */
  virtual void poll(uint32_t now) = 0;
  /** Geänderte Ausgänge sofort schreiben (nach begin/idle der Zeilen). Nur aus setup()/loop(). */
  void flush() {
    if (!__atomic_load_n(&dirty_, __ATOMIC_ACQUIRE)) return;
    __atomic_store_n(&dirty_, (uint8_t)0, __ATOMIC_RELAXED);  // zuerst zurücksetzen (siehe oben)
    if (!writePort()) __atomic_store_n(&dirty_, (uint8_t)1, __ATOMIC_RELAXED);  // später erneut
  }

protected:
  /** Port schreiben (aus level()/isOut()); false = Chip antwortet nicht. */
  virtual bool writePort() = 0;
  bool level(uint8_t ch) const { return __atomic_load_n(&lvl_[ch], __ATOMIC_ACQUIRE) != 0; }
  bool isOut(uint8_t ch) const { return (out_ >> ch) & 1; }
  void markDirty() { __atomic_store_n(&dirty_, (uint8_t)1, __ATOMIC_RELEASE); }
  /** Erweiterungsboard: mehr als MAX_CH Kanäle, eigener Schattenspeicher (lvl_/out_/in_ unbenutzt). */
  struct Big {};
  Expander(uint8_t channels, Big) : n_(channels) {
    for (uint8_t i = 0; i < MAX_CH; i++) lvl_[i] = 1;
    next_ = first();
    first() = this;
  }
  uint8_t n_;
  uint16_t out_ = 0, in_ = 0xFFFF;
  bool ok_ = false;

private:
  uint8_t lvl_[MAX_CH];
  uint8_t dirty_ = 0;
  Expander* next_;
};

}  // namespace sy

/** Pin einer Zeile: GPIO (wie bisher, z. B. SyOutput led(2)) oder Kanal eines Port-Expanders
 *  (SyOutput led(SyPin(&exp, 0))). */
struct SyPin {
  constexpr SyPin(uint8_t gpio) : ex(nullptr), n(gpio) {}
  constexpr SyPin(sy::Expander* e, uint8_t ch) : ex(e), n(ch) {}
  sy::Expander* ex;
  uint8_t n;
};

namespace sy {

/** Gemeinsame Basis aller Pins der Tabelle. Jedes Objekt meldet sich selbst an (statische Liste). */
class IoItem {
public:
  explicit IoItem(uint8_t pin) : pin_(pin) {
    next_ = first();
    first() = this;
  }
  explicit IoItem(SyPin p) : IoItem(p.n) { ex_ = p.ex; }
  static IoItem*& first() {
    static IoItem* f = nullptr;
    return f;
  }
  IoItem* next() const { return next_; }
  /** GPIO – bei einem Expander-Kanal (expander() != nullptr) die Kanalnummer. */
  uint8_t pin() const { return pin_; }
  Expander* expander() const { return ex_; }
  /** Pin einrichten – Ausgänge zuerst mit Ruhepegel. */
  virtual void begin() = 0;
  /** Einmal pro Zyklus (node.loop()/io.loop()), vor dem eigenen Code. */
  virtual void update(uint32_t now) { (void)now; }
  /** Ausgänge sofort in den Ruhepegel (OTA-Update, Safe-Mode). */
  virtual void idle() {}
  virtual bool isOutput() const { return false; }
  /** GPIOs, die im Tiefschlaf ihren Pegel halten sollen (ESP32 gpio_hold; ESP8266 kann das nicht).
   *  Schreibt höchstens 4 Pins nach p und liefert die Anzahl. Standard: der Pin eines Ausgangs
   *  (Expander-Kanäle hält der Chip selbst); Module mit Steuer-Pins (HX711: SCK) überschreiben. */
  virtual uint8_t holdPins(uint8_t* p) const {
    if (!isOutput() || ex_) return 0;
    p[0] = pin_;
    return 1;
  }
  virtual ::SyPwm* asPwm() { return nullptr; }
  /** Werte sichern (vor OTA-Update und Neustart). */
  virtual void save() {}

protected:
  uint8_t pin_;
  Expander* ex_ = nullptr;

  // Digitale Ein-/Ausgänge: GPIO oder Expander-Kanal (Zeilen-Code bleibt gleich)
  void pinOutput(bool high, bool idleHigh);
  void pinInput(uint8_t pull);
  void pinWrite(bool high) {
    if (ex_) ex_->chWrite(pin_, high);
    else digitalWrite(pin_, high ? HIGH : LOW);
  }
  bool pinRead() const { return ex_ ? ex_->chRead(pin_) : digitalRead(pin_) == HIGH; }

private:
  IoItem* next_;
};

/** Meldungen der Pin-Tabelle ins Log (Sketchyard.h hängt node.log an; ohne Sketchyard.h: keine Ausgabe). */
using IoNoteFn = void (*)(const char*);
inline IoNoteFn& ioNote() {
  static IoNoteFn f = nullptr;
  return f;
}
inline void ioNoteSend(const char* m) {
  if (ioNote()) ioNote()(m);
}

inline bool& ioStarted() {
  static bool s = false;
  return s;
}
inline void ioBeginAll() {
  if (ioStarted()) return;
  ioStarted() = true;
  persistBeginAll();  // dauerhafte Variablen vor dem ersten Zyklus lesen
  // Expander zuerst (alles Eingang/aus schreiben, DANN lesen – alte Latches nach dem Umflashen),
  // dann die Zeilen, dann deren Ruhepegel in einem Zug schreiben
  for (Expander* e = Expander::first(); e; e = e->next()) e->start();
  for (IoItem* i = IoItem::first(); i; i = i->next()) i->begin();
  for (Expander* e = Expander::first(); e; e = e->next()) e->flush();
}
inline void ioLoopAll() {
  if (!ioStarted()) return;
  uint32_t now = millis();
  for (Expander* e = Expander::first(); e; e = e->next()) e->poll(now);
  for (IoItem* i = IoItem::first(); i; i = i->next()) i->update(now);
  persistLoopAll(now);
}
inline void ioIdleAll() {
  for (IoItem* i = IoItem::first(); i; i = i->next()) i->idle();
  if (ioStarted())
    for (Expander* e = Expander::first(); e; e = e->next()) e->flush();
}
inline void ioSaveAll() {
  persistSaveAll();  // geänderte dauerhafte Variablen sofort in den Flash
  if (!ioStarted()) return;
  for (IoItem* i = IoItem::first(); i; i = i->next()) i->save();
}

/** Ausgang mit Pegel vorbelegen und erst dann treiben (kein kurzer LOW-/HIGH-Impuls). */
inline void outputWithLevel(uint8_t pin, bool high) {
#if defined(ESP32)
  gpio_set_level((gpio_num_t)pin, high ? 1 : 0);  // Pegel vormerken
  pinMode(pin, OUTPUT);                           // ändert den Pegel nicht
#elif defined(ARDUINO_ARCH_RP2040)
  pinMode(pin, INPUT);  // pinMode(OUTPUT) würde kurz LOW ausgeben (gpio_init)
  digitalWrite(pin, high ? HIGH : LOW);
  gpio_set_dir(pin, true);  // erst jetzt treiben
#else
  digitalWrite(pin, high ? HIGH : LOW);
  pinMode(pin, OUTPUT);
#endif
}

inline void inputWithPull(uint8_t pin, uint8_t pull) {
#if defined(ESP8266)
  if (pin == 16) {
    pinMode(pin, pull == 2 ? INPUT_PULLDOWN_16 : INPUT);
    return;
  }
#endif
#if defined(INPUT_PULLDOWN) || defined(ESP32) || defined(ARDUINO_ARCH_RP2040)
  pinMode(pin, pull == 1 ? INPUT_PULLUP : pull == 2 ? INPUT_PULLDOWN : INPUT);
#else
  pinMode(pin, pull == 1 ? INPUT_PULLUP : INPUT);
#endif
}

inline void IoItem::pinOutput(bool high, bool idleHigh) {
  if (ex_) ex_->chOutput(pin_, high, idleHigh);
  else outputWithLevel(pin_, high);
}
inline void IoItem::pinInput(uint8_t pull) {
  if (ex_) ex_->chInput(pin_, pull);  // Pull-up des Expanders; Pull-down gibt es dort nicht (prüft die App)
  else inputWithPull(pin_, pull);
}

}  // namespace sy

enum class SyPull : uint8_t { None = 0, Up = 1, Down = 2 };
enum class SyStart : uint8_t { Off = 0, On = 1, Restore = 2 };

// ======================= Ausgänge =======================

/** Digitalausgang (Schütz, Ventil, LED …). activeHigh=false: „an“ = LOW (die meisten Relaismodule). */
class SyOutput : public sy::IoItem {
public:
  /** pin: GPIO oder Expander-Kanal (SyPin(&exp, 0)). */
  SyOutput(SyPin pin, bool activeHigh = false, SyStart start = SyStart::Off) : IoItem(pin), high_(activeHigh), start_(start) {}

  void on() { set(true); }
  void off() { set(false); }
  void toggle() { set(!(on_ || pending_)); }
  /** Schalten. Mit Verriegelung geht der Partner sofort aus; dieser Ausgang kommt nach der Pause. */
  void set(bool v) {
    if (sy::core1::inLoop1() && !sy::core1::running()) return;  // vor begin()-Ende / Safe-Mode: verworfen
    if ((lock_ || maxOn_) && sy::core1::inLoop1()) {
      // Verriegelung/Laufzeitgrenze nur in loop: Wunsch vormerken, node.loop() schaltet (aus: sofort
      // und dort noch einmal) – so stimmen Pause und Einschaltzeit für die Grenze
      req1_ = v ? 1 : 2;
      if (!v) write(false);
      return;
    }
    if (!v) {
      pending_ = false;
      write(false);
      return;
    }
    if (on_) return;
    if (lock_) {
      if (lock_->on_ || lock_->pending_) lock_->set(false);
      pending_ = true;
      tryPending(millis());
      return;
    }
    write(true);
  }
  /** Tatsächlicher Zustand am Pin (true = an). */
  bool isOn() const { return on_; }
  bool value() const { return on_; }
  operator bool() const { return on_; }
  /** Wartet auf das Ende der Umschaltpause (Verriegelung). */
  bool isPending() const { return pending_; }
  /** Wie lange schon an (ms), 0 wenn aus. */
  uint32_t onTime() const { return on_ ? millis() - onAt_ : 0; }
  /** Durch die Laufzeitbegrenzung abgeschaltet (bleibt true bis zum nächsten Einschalten). */
  bool timedOut() const { return timedOut_; }

  /** Gegenseitige Verriegelung: nie beide an, dazwischen pauseMs Pause (gilt für beide). */
  void interlock(SyOutput& other, uint16_t pauseMs) {
    lock_ = &other;
    pause_ = pauseMs;
    other.lock_ = this;
    other.pause_ = pauseMs;
  }
  /** Laufzeitbegrenzung: nach ms Millisekunden selbst aus (0 = keine). */
  void setMaxOn(uint32_t ms) { maxOn_ = ms; }
  /** Name für Logs/HA (nur String-Literale). */
  void setName(const char* n) { name_ = n; }
  const char* name() const { return name_; }

#if SY_HA
  /** HA-Schalter koppeln: Befehle aus HA schalten den Ausgang, HA sieht den echten Zustand. */
  void attach(HaSwitch& s) {
    ha_ = &s;
    s.onCommand(&SyOutput::haCmd);
    if (start_ == SyStart::Restore) s.setRestore(true);
  }
#endif

  void begin() override {
    bool v = start_ == SyStart::On;
    pinOutput(level(v), level(false));
    on_ = v;
    onAt_ = millis();
    offAt_ = millis() - 0x10000UL;  // Pause gilt beim Start als abgelaufen
#if SY_HA
    if (ha_) ha_->setCurrentState(on_);
#endif
  }
  void update(uint32_t now) override {
    if (uint8_t r = sy::core1::take(req1_)) set(r == 1);  // aus loop1 (verriegelter Ausgang)
    if (pending_) tryPending(now);
    if (on_ && maxOn_ && now - onAt_ >= maxOn_) {
      write(false);
      timedOut_ = true;
    }
  }
  void idle() override {
    pending_ = false;
    write(false);
  }

protected:
  bool high_;
  SyStart start_;
  bool on_ = false, pending_ = false, timedOut_ = false;
  volatile uint8_t req1_ = 0;  // Wunsch aus loop1 bei Verriegelung/Laufzeitgrenze: 1 an, 2 aus
  uint16_t pause_ = 0;
  uint32_t onAt_ = 0, offAt_ = 0, maxOn_ = 0;
  SyOutput* lock_ = nullptr;
  const char* name_ = nullptr;
#if SY_HA
  HaSwitch* ha_ = nullptr;
  static void haCmd(bool state, HaSwitch* sender) {
    for (sy::IoItem* i = sy::IoItem::first(); i; i = i->next()) {
      SyOutput* o = static_cast<SyOutput*>(i);
      if (i->isOutput() && o->ha_ == sender) {
        o->set(state);
        sender->setState(o->on_);  // echter Zustand (bei Verriegelung erst nach der Pause „an“)
        return;
      }
    }
  }
#endif

  bool level(bool v) const { return v == high_; }
  void write(bool v) {
    if (v == on_) return;
    if (v) {
      onAt_ = millis();
      timedOut_ = false;
    } else
      offAt_ = millis();
    on_ = v;
    pinWrite(level(v));
#if SY_HA
    if (ha_) ha_->setState(on_);
#endif
  }
  void tryPending(uint32_t now) {
    if (lock_ && (lock_->on_ || now - lock_->offAt_ < pause_)) return;
    pending_ = false;
    write(true);
  }

public:
  bool isOutput() const override { return true; }
};

/** Relais – ein Ausgang (gleiche Funktionen), in der Tabelle mit HA-Schalter als Vorschlag. */
class SyRelay : public SyOutput {
public:
  using SyOutput::SyOutput;
};

/** PWM-Ausgang (Dimmer, Lüfter, Ventil 0–100 %). Frequenz gilt bei RP2040/ESP8266 für alle PWM-Pins. */
class SyPwm : public sy::IoItem {
public:
  static constexpr uint16_t RANGE = 1000;  // 0,1 %-Schritte
  /** pin: GPIO oder Kanal des Erweiterungsboards (SyPin(&ext, 5)). Dort ist PWM immer aktiv high
   *  (sicherer Zustand = 0 %), activeHigh und freqHz gelten nicht – die App erlaubt nur aktiv high. */
  SyPwm(SyPin pin, bool activeHigh = false, uint32_t freqHz = 1000, SyStart start = SyStart::Off, float startPct = 100)
      : IoItem(pin), high_(activeHigh), freq_(freqHz), start_(start), last_(startPct > 0 ? startPct : 100) {}

  /** Stellwert 0–100 %. */
  void set(float pct) {
    if (pct < 0) pct = 0;
    if (pct > 100) pct = 100;
    if (pct > 0) last_ = pct;
    if (pct == pct_ && started_) return;
    pct_ = pct;
    out();
#if SY_HA
    report();
#endif
  }
  void on() { set(last_); }
  void off() { set(0); }
  void toggle() { set(pct_ > 0 ? 0 : last_); }
  float value() const { return pct_; }
  bool isOn() const { return pct_ > 0; }
  operator bool() const { return pct_ > 0; }

#if SY_HA
  /** HA-Zahl 0–100 %. */
  void attach(HaNumber& n) {
    num_ = &n;
    n.setMin(0);
    n.setMax(100);
    n.setStep(1);
    n.setUnit("%");
    n.onCommand(&SyPwm::numCmd);
    if (start_ == SyStart::Restore) n.setRestore(true);
  }
  /** HA-Licht mit Helligkeit. */
  void attach(HaLight& l) {
    light_ = &l;
    l.onStateCommand(&SyPwm::lightState);
    l.onBrightnessCommand(&SyPwm::lightBri);
    if (start_ == SyStart::Restore) l.setRestore(true);
  }
#endif

  void begin() override {
    if (ex_) {
      ex_->chMode(pin_, sy::Expander::EXT_PWM, 0, 0);
    } else {
      sy::outputWithLevel(pin_, !high_);  // Ruhepegel = aus
#if defined(ESP32)
    analogWriteResolution(pin_, 10);
    analogWriteFrequency(pin_, freq_);
#elif defined(ESP8266) || defined(ARDUINO_ARCH_RP2040)
    analogWriteRange(RANGE);
    analogWriteFreq(freq_);
#endif
    }
    started_ = true;
    pct_ = 0;
    if (start_ == SyStart::On) set(last_);
#if SY_HA
    if (num_) num_->setCurrentState(pct_);
    if (light_) {
      light_->setCurrentState(pct_ > 0);
      light_->setCurrentBrightness((uint8_t)(last_ * 255 / 100 + 0.5f));
    }
#endif
  }
  void idle() override {
    pct_ = 0;
    out();
  }

protected:
  bool high_;
  uint32_t freq_;
  SyStart start_;
  float pct_ = 0, last_;
  bool started_ = false;

  void out() {
    if (!started_) return;
    uint32_t duty = (uint32_t)(pct_ * RANGE / 100 + 0.5f);
    if (ex_) return ex_->chPut(pin_, (uint8_t)((duty * 255 + RANGE / 2) / RANGE));
    if (!high_) duty = RANGE - duty;
#if defined(ESP32)
    analogWrite(pin_, duty * 1023 / RANGE);
#else
    analogWrite(pin_, duty);
#endif
  }
#if SY_HA
  HaNumber* num_ = nullptr;
  HaLight* light_ = nullptr;
  void report() {
    if (num_) num_->setState(pct_);
    if (light_) {
      light_->setState(pct_ > 0);
      if (pct_ > 0) light_->setBrightness((uint8_t)(pct_ * 255 / 100 + 0.5f));
    }
  }
  template <class E>
  static SyPwm* find(E* e) {
    for (sy::IoItem* i = sy::IoItem::first(); i; i = i->next())
      if (SyPwm* p = i->asPwm())
        if ((void*)p->num_ == (void*)e || (void*)p->light_ == (void*)e) return p;
    return nullptr;
  }
  static void numCmd(float v, HaNumber* s) {
    if (SyPwm* p = find(s)) {
      p->set(v);
      s->setState(p->pct_);
    }
  }
  static void lightState(bool on, HaLight* s) {
    if (SyPwm* p = find(s)) {
      if (on) p->on();
      else p->off();
      s->setState(p->pct_ > 0);
    }
  }
  static void lightBri(uint8_t b, HaLight* s) {
    if (SyPwm* p = find(s)) {
      p->set(b * 100.0f / 255);
      s->setBrightness(b);
      s->setState(p->pct_ > 0);
    }
  }
#endif

public:
  SyPwm* asPwm() override { return this; }
};

// ======================= Eingänge =======================

/** Digitaleingang, entprellt, mit Flanken. invert=true: „ein“ bei LOW (Kontakt gegen GND). */
class SyInput : public sy::IoItem {
public:
  /** pin: GPIO oder Expander-Kanal (SyPin(&exp, 3)). */
  SyInput(SyPin pin, SyPull pull = SyPull::Up, bool invert = true, uint16_t debounceMs = 30) : IoItem(pin), pull_(pull), inv_(invert), deb_(debounceMs) {}

  /** Entprellter Zustand (true = ein/gedrückt). */
  bool isOn() const { return st_; }
  bool value() const { return st_; }
  bool pressed() const { return st_; }
  operator bool() const { return st_; }
  /** Einen Zyklus lang true nach dem Einschalten / Ausschalten (wie R_TRIG / F_TRIG). */
  bool rose() const { return rose_; }
  bool fell() const { return fell_; }
  /** Unentprellt, direkt vom Pin (Expander: Stand des letzten Lesens im Zyklus). */
  bool raw() const { return pinRead() != inv_; }
  /** Wie lange schon im aktuellen Zustand (ms). */
  uint32_t stateTime() const { return millis() - since_; }

#if SY_HA
  void attach(HaBinarySensor& b) { bin_ = &b; }
#endif

  void begin() override {
    pinInput((uint8_t)pull_);
    rawSt_ = st_ = raw();
    rawAt_ = since_ = millis();
#if SY_HA
    if (bin_) bin_->setCurrentState(st_);
#endif
  }
  void update(uint32_t now) override {
    bool r = raw();
    if (r != rawSt_) {
      rawSt_ = r;
      rawAt_ = now;
    }
    rose_ = fell_ = false;
    if (rawSt_ != st_ && now - rawAt_ >= deb_) {
      st_ = rawSt_;
      since_ = now;
      if (st_) rose_ = true;
      else fell_ = true;
#if SY_HA
      if (bin_) bin_->setState(st_);
#endif
    }
  }

protected:
  SyPull pull_;
  bool inv_;
  uint16_t deb_;
  bool st_ = false, rawSt_ = false, rose_ = false, fell_ = false;
  uint32_t rawAt_ = 0, since_ = 0;
#if SY_HA
  HaBinarySensor* bin_ = nullptr;
#endif
};

/** Taster: kurz, lang, doppelt. Ereignisse sind genau einen Zyklus lang true. */
class SyButton : public SyInput {
public:
  SyButton(SyPin pin, SyPull pull = SyPull::Up, bool invert = true, uint16_t debounceMs = 30, uint16_t longMs = 500, uint16_t multiMs = 400)
      : SyInput(pin, pull, invert, debounceMs), long_(longMs), multi_(multiMs) {}

  /** Kurzer Druck (einfach), kommt nach dem Loslassen + Wartezeit auf einen zweiten Druck. */
  bool clicked() const { return clicked_; }
  /** Doppelklick. */
  bool doubleClicked() const { return double_; }
  /** Lang gedrückt: einmal, sobald die Zeit erreicht ist. */
  bool longPressed() const { return longEv_; }
  /** Wird gerade lang gehalten. */
  bool isLong() const { return st_ && isLong_; }
  /** Anzahl kurzer Drücke der letzten Serie (bei clicked()/doubleClicked()). */
  uint8_t presses() const { return presses_; }

#if SY_HA
  /** HA-Tastenereignisse (gedrückt, doppelt, gehalten …). */
  void attach(HaButtonEvent& e) {
    ev_ = &e;
    e.setDebounce(0);  // ist schon entprellt
    e.setLongPressTime(long_);
    e.setMultiPressWindow(multi_);
  }
#endif

  void update(uint32_t now) override {
    SyInput::update(now);
    clicked_ = double_ = longEv_ = false;
    if (rose_) {
      downAt_ = now;
      isLong_ = false;
    }
    if (st_ && !isLong_ && now - downAt_ >= long_) {
      isLong_ = true;
      longEv_ = true;
      count_ = 0;  // eine Serie mit langem Druck ist kein Klick
    }
    if (fell_) {
      if (!isLong_) {
        count_++;
        upAt_ = now;
      }
      isLong_ = false;
    }
    if (!st_ && count_ && now - upAt_ >= multi_) {
      presses_ = count_;
      if (count_ == 1) clicked_ = true;
      else if (count_ == 2) double_ = true;
      count_ = 0;
    }
#if SY_HA
    if (ev_) ev_->update(st_);
#endif
  }

protected:
  uint16_t long_, multi_;
  uint8_t count_ = 0, presses_ = 0;
  bool clicked_ = false, double_ = false, longEv_ = false, isLong_ = false;
  uint32_t downAt_ = 0, upAt_ = 0;
#if SY_HA
  HaButtonEvent* ev_ = nullptr;
#endif
};

/** Analogeingang mit Skalierung (Rohwert → Messwert) und Filter. */
class SyAnalog : public sy::IoItem {
public:
#if defined(ESP8266)
  static constexpr int RAW_MAX = 1023;
#else
  static constexpr int RAW_MAX = 4095;  // RP2040/RP2350, ESP32: 12 Bit
#endif
  /** inMin/inMax: Rohwerte, outMin/outMax: Messwerte; filter 0 = aus … 0,9 = stark geglättet.
   *  pin: GPIO oder A-Pin des Erweiterungsboards (SyPin(&ext, 14)) – dort Rohwert 0..1023 (10 Bit). */
  SyAnalog(SyPin pin, float inMin = 0, float inMax = RAW_MAX, float outMin = 0, float outMax = RAW_MAX, float filter = 0, uint16_t intervalMs = 200)
      : IoItem(pin), inMin_(inMin), inMax_(inMax), outMin_(outMin), outMax_(outMax), filter_(filter), every_(intervalMs) {}

  /** Skalierter, gefilterter Messwert. */
  float value() const { return val_; }
  operator float() const { return val_; }
  /** Letzter Rohwert (0 … RAW_MAX; mit setMillivolts() die Pin-Spannung in mV). */
  int raw() const { return raw_; }
  /**
   * ESP32: Pin-Spannung in Millivolt lesen (werkskalibriert, linear) statt des Rohwerts – die Skalierung
   * rechnet dann ab mV. Vor begin() aufrufen. Auf anderen Boards ohne Wirkung.
   */
  void setMillivolts(bool on = true) { mv_ = on; }
  /** Nachkommastellen für die Meldung an HA (Änderungen darunter werden nicht gesendet). */
  void setPrecision(int8_t p) { prec_ = p; }
  /** Höchstens alle s Sekunden an HA melden (Standard 10). */
  void setReportInterval(uint16_t s) { reportS_ = s; }
  /** Skalierung zur Laufzeit ändern (Kalibrierung, z. B. aus HA-Zahlen). Der Filter läuft weiter. */
  void setScale(float inMin, float inMax, float outMin, float outMax) {
    inMin_ = inMin;
    inMax_ = inMax;
    outMin_ = outMin;
    outMax_ = outMax;
    val_ = scaled(raw_);
  }

#if SY_HA
  void attach(HaSensor& s) { sens_ = &s; }
#endif

  void begin() override {
    if (ex_) {
      ex_->chMode(pin_, sy::Expander::EXT_ADC, 0, EXT_CYCLE_S);  // Board meldet ab 4 Zählwerten Änderung und alle 5 s
    } else {
#if defined(ESP32) || defined(ARDUINO_ARCH_RP2040)
      analogReadResolution(12);
#endif
      pinMode(pin_, INPUT);
    }
    sample();
    val_ = scaled(raw_);
  }
  void update(uint32_t now) override {
    if (now - last_ < every_) return;
    last_ = now;
    sample();
    float v = scaled(raw_);
    val_ = filter_ > 0 ? val_ * filter_ + v * (1 - filter_) : v;
#if SY_HA
    if (sens_ && (!reported_ || now - reportAt_ >= reportS_ * 1000UL)) {
      float r = rounded(val_);
      if (!reported_ || r != lastRep_) {
        sens_->setValue(r);
        lastRep_ = r;
        reported_ = true;
      }
      reportAt_ = now;
    }
#endif
  }

protected:
  float inMin_, inMax_, outMin_, outMax_, filter_;
  uint16_t every_, reportS_ = 10;
  int8_t prec_ = 2;
  int raw_ = 0;
  float val_ = 0, lastRep_ = 0;
  uint32_t last_ = 0, reportAt_ = 0;
  bool reported_ = false;
  bool mv_ = false;
#if SY_HA
  HaSensor* sens_ = nullptr;
#endif
  static constexpr uint8_t EXT_CYCLE_S = 5;
  void sample() {
    if (ex_) {
      raw_ = ex_->chValue(pin_);
      return;
    }
#if SY_ADC_MV
    raw_ = mv_ ? (int)analogReadMilliVolts(pin_) : analogRead(pin_);
#else
    raw_ = analogRead(pin_);
#endif
  }
  float scaled(int r) const { return inMax_ == inMin_ ? outMin_ : outMin_ + (r - inMin_) * (outMax_ - outMin_) / (inMax_ - inMin_); }
  float rounded(float v) const {
    float f = 1;
    for (int8_t i = 0; i < prec_; i++) f *= 10;
    long n = (long)(v * f + (v < 0 ? -0.5f : 0.5f));
    return n / f;
  }
};

/** Impulszähler (S0-Stromzähler, Wasserzähler mit Reed-Kontakt) per Interrupt. */
class SyPulse : public sy::IoItem {
public:
  /** perUnit: Impulse je Einheit (z. B. 1000 imp/kWh); lockoutMs: Sperrzeit gegen Prellen. */
  SyPulse(uint8_t pin, SyPull pull = SyPull::Up, bool invert = true, uint16_t lockoutMs = 30, float perUnit = 1)
      : IoItem(pin), pull_(pull), inv_(invert), per_(perUnit > 0 ? perUnit : 1) {
    c_.lock = lockoutMs;
  }

  /** Impulse seit dem Start (plus gesetzter Startwert). */
  uint32_t count() const {
    noInterrupts();
    uint32_t n = c_.n;
    interrupts();
    return n + base_;
  }
  /** Zählerstand in der Einheit (count / perUnit). */
  float total() const { return count() / per_; }
  operator float() const { return total(); }
  float value() const { return total(); }
  /** Zählerstand setzen (z. B. Stand vom echten Zähler ablesen). Wird sofort gesichert. */
  void setTotal(float t) {
    noInterrupts();
    c_.n = 0;
    interrupts();
    base_ = (uint32_t)(t * per_ + 0.5f);
    keepNow(true);
  }
  /** Zählerstand neustart-, OTA- und stromausfallfest halten (Schlüssel: eindeutiger Name).
   *  Sicherung im Flash alle saveMin Minuten (bei Änderung), vor OTA und Neustart;
   *  dazwischen im Reset-festen RAM (Absturz, Watchdog). */
  void setKeep(const char* key, uint16_t saveMin = 10) {
#if SY_KEEP
    if (!tag_) sy::keepUsers()++;
    tag_ = sy::keepHash(key);
#else
    (void)key;
#endif
    saveMs_ = saveMin * 60000UL;
  }
  /** Woher der Zählerstand beim Start kam: 0 neu, 1 RAM (Neustart), 2 Flash. */
  uint8_t restoredFrom() const { return from_; }
  /** Rate in Einheit pro Stunde aus dem Abstand der letzten Impulse (z. B. kWh/h = kW);
   *  ohne neue Impulse fällt sie ab, nach 5 min 0. */
  float perHour() const {
    noInterrupts();
    uint32_t gap = c_.gap, lastAt = c_.at, n = c_.n;
    interrupts();
    if (n < 2) return 0;
    uint32_t since = millis() - lastAt;
    if (since > 300000UL) return 0;
    uint32_t ms = since > gap ? since : gap;
    return ms ? 3600000.0f / ms / per_ : 0;
  }
  void setPrecision(int8_t p) { prec_ = p; }

#if SY_HA
  /** HA-Sensor (state_class total_increasing). */
  void attach(HaSensor& s) {
    sens_ = &s;
    s.setStateClass("total_increasing");
  }
#endif

  void begin() override {
#if SY_KEEP
    if (tag_) {
      uint32_t v;
      if (sy::keepRamGet(tag_, v)) from_ = 1;
      else if (sy::keepFlashGet(tag_, v)) from_ = 2;
      if (from_) base_ = v;
      ramVal_ = flashVal_ = base_;
      // aus dem RAM: im Flash kann ein älterer Stand stehen → beim ersten Zyklus einmal sichern
      if (from_ == 1) flashVal_ = sy::keepFlashGet(tag_, v) ? v : ~base_;
      flashDue_ = flashVal_ != base_;
      flashAt_ = millis();
    }
#endif
    sy::inputWithPull(pin_, (uint8_t)pull_);
#if defined(ARDUINO_ARCH_RP2040)
    attachInterruptParam(digitalPinToInterrupt(pin_), &sy::pulseIsr, inv_ ? FALLING : RISING, &c_);
#elif defined(ESP8266) || defined(ESP32)
    attachInterruptArg(digitalPinToInterrupt(pin_), &sy::pulseIsr, &c_, inv_ ? FALLING : RISING);
#endif
  }
  void save() override { keepNow(true); }
  void update(uint32_t now) override {
    keepNow(flashDue_ || (saveMs_ && now - flashAt_ >= saveMs_));
    flashDue_ = false;
#if SY_HA
    if (!sens_) return;
    uint32_t c = count();
    if (c != reported_ || !sent_) {
      if (sent_ && now - reportAt_ < 5000) return;  // höchstens alle 5 s
      sens_->setValue(total());
      reported_ = c;
      reportAt_ = now;
      sent_ = true;
    }
#else
    (void)now;
#endif
  }

  /** Für Tests und eigene Quellen: einen Impuls zählen (beachtet die Sperrzeit). */
  void pulse() { sy::pulseIsr(&c_); }

protected:
  SyPull pull_;
  bool inv_;
  float per_;
  int8_t prec_ = 3;
  uint32_t base_ = 0;
  sy::PulseCount c_;
  uint32_t tag_ = 0, saveMs_ = 0, ramVal_ = 0, flashVal_ = 0, flashAt_ = 0;
  uint8_t from_ = 0;
  bool flashDue_ = false;
  /** RAM bei jeder Änderung, Flash nur wenn flash=true und geändert. */
  void keepNow(bool flash) {
#if SY_KEEP
    if (!tag_) return;
    uint32_t c = count();
    if (c != ramVal_) {
      sy::keepRamSet(tag_, c);
      ramVal_ = c;
    }
    if (flash) {
      flashAt_ = millis();
      if (c != flashVal_ && sy::keepFlashSet(tag_, c)) flashVal_ = c;
    }
#else
    (void)flash;
#endif
  }
#if SY_HA
  HaSensor* sens_ = nullptr;
  uint32_t reported_ = 0, reportAt_ = 0;
  bool sent_ = false;
#endif
};

/**
 * Hält eine Ganzzahl (z. B. plc::CTU::CV) über Neustart, Absturz, OTA und Stromausfall – gleiche Regel wie
 * SyPulse::setKeep: im Reset-festen RAM bei jeder Änderung, im Flash höchstens alle saveMin Minuten (nur wenn
 * geändert) und vor OTA-Update und Neustart. Der Wert wird in node.begin()/io.begin() zurückgeholt.
 *   plc::CTU stueck;  SyKeep stueckKeep(stueck.CV, "stueck");
 * Nur ESP32/ESP8266/RP2040 (auf anderen Boards ohne Wirkung). Schlüssel: eindeutiger Name, höchstens 8 Werte
 * zusammen mit den Impulszählern.
 */
class SyKeep : public sy::IoItem {
public:
  SyKeep(int32_t& value, const char* key, uint16_t saveMin = 10) : IoItem(0xFF), v_(value), saveMs_(saveMin * 60000UL) {
#if SY_KEEP
    tag_ = sy::keepHash(key);
    sy::keepUsers()++;
#else
    (void)key;
#endif
  }
  /** Woher der Wert beim Start kam: 0 neu, 1 RAM (Neustart), 2 Flash. */
  uint8_t restoredFrom() const { return from_; }

  void begin() override {
#if SY_KEEP
    uint32_t v;
    if (sy::keepRamGet(tag_, v)) from_ = 1;
    else if (sy::keepFlashGet(tag_, v)) from_ = 2;
    if (from_) v_ = (int32_t)v;
    ramVal_ = flashVal_ = (uint32_t)v_;
    if (from_ == 1) flashVal_ = sy::keepFlashGet(tag_, v) ? v : ~(uint32_t)v_;  // Flash evtl. älter
    flashDue_ = flashVal_ != (uint32_t)v_;
    flashAt_ = millis();
#endif
  }
  void update(uint32_t now) override {
    keepNow(flashDue_ || (saveMs_ && now - flashAt_ >= saveMs_));
    flashDue_ = false;
  }
  void save() override { keepNow(true); }

private:
  int32_t& v_;
  uint32_t tag_ = 0, saveMs_, ramVal_ = 0, flashVal_ = 0, flashAt_ = 0;
  uint8_t from_ = 0;
  bool flashDue_ = false;
  void keepNow(bool flash) {
#if SY_KEEP
    uint32_t c = (uint32_t)v_;
    if (c != ramVal_) {
      sy::keepRamSet(tag_, c);
      ramVal_ = c;
    }
    if (flash) {
      flashAt_ = millis();
      if (c != flashVal_ && sy::keepFlashSet(tag_, c)) flashVal_ = c;
    }
#else
    (void)flash;
#endif
  }
};

/** Steuerung der ganzen Tabelle – mit Bausteinen macht das node.begin()/node.loop() selbst. */
struct SyIoControl {
  /** Ruhepegel setzen, Eingänge einrichten (in setup() ganz am Anfang). */
  void begin() { sy::ioBeginAll(); }
  /** Eingänge lesen, Zeiten prüfen (am Anfang von loop()). */
  void loop() { sy::ioLoopAll(); }
  /** Alle Ausgänge aus. */
  void allOff() { sy::ioIdleAll(); }
};
