// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// Text-LCD 16x2 / 20x4 (HD44780) mit I2C-Rucksack PCF8574 (HW-061, FC-113) – eigener Code, keine Bibliothek.
//
//   SyLcd lcd{Wire, 21, 22, 0x27, SyLcd::S20x4};    // Bus, SDA, SCL, Adresse, Größe
//   lcd.print(0, "Aussen %s", aussen.c_str());      // ganze Zeile 0 (printf, abgeschnitten, Rest leer)
//   lcd.print(1, 15, "%3d", n);                     // ab Spalte 15, nur diese Zeichen
//   lcd.clear();  lcd.backlight(false);  lcd.online();
//
// print()/clear() schreiben nur in einen Puffer; loop() schickt je Durchlauf höchstens 8 geänderte Zeichen
// und beginnt nach 2 ms kein neues (je Zeichen eine I2C-Übertragung mit 4 Bytes, bei 100 kHz ≈ 0,4 ms;
// ein Durchlauf dauert also bis ca. 2,9 ms). Kein delay(), kein Clear-Kommando:
// Flackern gibt es nicht, auch wenn der Sketch jede Runde druckt. print() darf auch aus loop1()/einem
// anderen Kern kommen (kurzer kritischer Abschnitt beim Kopieren in den Puffer).
// Start: 50 ms nach dem Einschalten 3× 0x3 und 0x2 (4-Bit-Modus), schrittweise in loop().
// Antwortet der Rucksack nicht: einmal ins Log, alle 5 s neuer Versuch, danach alles neu geschrieben.
// Neu gesteckt mit unverändertem Inhalt: Jede Sekunde wird der Port des PCF8574 zurückgelesen und mit dem
// zuletzt geschriebenen Byte verglichen (ohne das Beleuchtungs-Bit – das liest der Transistor-Eingang
// oft als LOW). Ein frisch eingeschalteter PCF8574 liefert 0xFF (E = 1) → neu einrichten, alles neu schreiben.
// Umlaute: Eingabe UTF-8. ROM A00 (fast alle): ä ö ü ß ° µ, große Umlaute als kleine; A02: Latin-1.
// Pegel: Der Rucksack braucht 5 V (bei 3,3 V kaum Kontrast). An ESP/RP SDA/SCL über einen
// Pegelwandler (BSS138), denn der PCF8574 erwartet bei 5 V High ≥ 3,5 V.
// HA: eine Text-Entität je Zeile und ein Schalter für die Beleuchtung. Es gilt der letzte Schreiber
// (HA oder Sketch); der Zeileninhalt geht höchstens einmal pro Sekunde an HA.
#include "SketchyardIO.h"
#include "sy/i2c.h"
#include "sy/lcd.h"
#include <Wire.h>
#include <stdarg.h>
#include <stdio.h>
#if defined(ARDUINO_ARCH_RP2040) && !defined(SY_HOST_TEST)
#include <hardware/sync.h>
#endif

class SyLcd : public sy::IoItem {
public:
  enum Size : uint8_t { S16x2 = 0, S20x4 = 1 };
  enum Pinmap : uint8_t { STANDARD = 0, ALT = 1 };
  enum Charset : uint8_t { A00 = 0, A02 = 1 };

  /** wire/sda/scl/address: I2C; size 16x2/20x4; pinmap: Bitzuordnung des Rucksacks; backlightLow: Beleuchtung
   *  aktiv low (manche mjkdz); charset: Zeichen-ROM des Displays (A00 japanisch, A02 europäisch). */
  SyLcd(TwoWire& wire, uint8_t sda, uint8_t scl, uint8_t address = 0x27, Size size = S16x2, Pinmap pinmap = STANDARD,
        bool backlightLow = false, Charset charset = A00)
      : IoItem(sda), dev_(wire, address, "LCD"), scl_(scl), map_(sy::lcdMap(pinmap)), blLow_(backlightLow) {
    buf_.setup(size == S20x4 ? 20 : 16, size == S20x4 ? 4 : 2, charset == A02);
    nextLcd_ = firstLcd();
    firstLcd() = this;
#if defined(ARDUINO_ARCH_RP2040) && !defined(SY_HOST_TEST)
    lock_ = spin_lock_init(spin_lock_claim_unused(true));
#endif
  }

  uint8_t cols() const { return buf_.cols(); }
  uint8_t rows() const { return buf_.rows(); }
  /** Display antwortet und ist eingerichtet. */
  bool online() const { return st_ == RUN; }

  /** Ganze Zeile (printf): abgeschnitten auf die Breite, Rest mit Leerzeichen. */
  void print(uint8_t row, const char* fmt, ...) {
    char t[TXT];
    va_list a;
    va_start(a, fmt);
    vsnprintf(t, sizeof(t), fmt, a);
    va_end(a);
    put(row, 0, t, true);
  }
  /** Ab Spalte col (0 = links): nur diese Zeichen, der Rest der Zeile bleibt. */
  void print(uint8_t row, uint8_t col, const char* fmt, ...) {
    char t[TXT];
    va_list a;
    va_start(a, fmt);
    vsnprintf(t, sizeof(t), fmt, a);
    va_end(a);
    put(row, col, t, false);
  }
  /** Alles leer (nur der Puffer – geschrieben werden nur Zeichen, die vorher nicht leer waren). */
  void clear() {
    lock();
    buf_.clear();
    unlock();
  }
  void backlight(bool on) { bl_ = on; }
  bool backlight() const { return bl_; }

#if SY_HA
  void attachL1(HaText& t) { attachLine(t, 0); }
  void attachL2(HaText& t) { attachLine(t, 1); }
  void attachL3(HaText& t) { attachLine(t, 2); }
  void attachL4(HaText& t) { attachLine(t, 3); }
  void attachBacklight(HaSwitch& s) {
    haBl_ = &s;
    s.setIcon("mdi:lightbulb-on-outline");
    s.setCurrentState(bl_);
    s.onCommand(&SyLcd::blCmd);
  }
#endif

  void begin() override {
    sy::i2cBegin(dev_.wire(), pin_, scl_);
    st_ = POWER;
    at_ = millis();
  }
  void update(uint32_t now) override {
    if (st_ != RUN) {
      step(now);
      return;
    }
    if (now - chkAt_ >= CHECK_MS) {
      chkAt_ = now;
      if (!check(now)) return;
    }
    if (blWas_ != bl_ && !send1(sy::lcdPort(map_, 0, false, blBit()))) return lost();
    blWas_ = bl_;
    draw();
#if SY_HA
    report(now);
#endif
  }

private:
  enum State : uint8_t { OFF, POWER, I1, I2, RUN };
  static constexpr uint8_t TXT = 64;           // printf-Puffer (UTF-8: Umlaut = 2 Bytes)
  static constexpr uint8_t MAX_CHARS = 8;      // Zeichen je loop() höchstens
  static constexpr uint32_t BUDGET_US = 2000;  // … und nach so langer Zeit kein neues mehr
  static constexpr uint32_t CHECK_MS = 1000;   // Port zurücklesen (neu gesteckt?)
  sy::I2cByteDev dev_;
  uint8_t scl_;
  sy::LcdMap map_;
  bool blLow_;
  volatile bool bl_ = true;
  bool blWas_ = true;
  sy::LcdBuf buf_;
  State st_ = OFF;
  uint32_t at_ = 0;
  uint8_t cur_ = 0xFF;  // DDRAM-Adresse des nächsten Zeichens (0xFF = unbekannt)
  uint8_t port_ = 0xFF;  // zuletzt an den PCF8574 geschriebenes Byte
  uint32_t chkAt_ = 0;
  int scan_ = 0;
  SyLcd* nextLcd_;
#if defined(ESP32)
  portMUX_TYPE mux_ = portMUX_INITIALIZER_UNLOCKED;
#elif defined(ARDUINO_ARCH_RP2040) && !defined(SY_HOST_TEST)
  spin_lock_t* lock_ = nullptr;
  uint32_t irq_ = 0;
#endif
#if SY_HA
  HaText* haL_[4] = {nullptr, nullptr, nullptr, nullptr};
  HaSwitch* haBl_ = nullptr;
  uint32_t repAt_ = 0;
  uint8_t pending_ = 0;
#endif

  static SyLcd*& firstLcd() {
    static SyLcd* f = nullptr;
    return f;
  }
  bool blBit() const { return bl_ != blLow_; }

  // Puffer zwischen Kernen (loop1/zweiter Kern schreibt, loop() liest): kurzer kritischer Abschnitt
  void lock() {
#if defined(ESP32)
    portENTER_CRITICAL(&mux_);
#elif defined(ARDUINO_ARCH_RP2040) && !defined(SY_HOST_TEST)
    irq_ = spin_lock_blocking(lock_);
#endif
  }
  void unlock() {
#if defined(ESP32)
    portEXIT_CRITICAL(&mux_);
#elif defined(ARDUINO_ARCH_RP2040) && !defined(SY_HOST_TEST)
    spin_unlock(lock_, irq_);
#endif
  }
  void put(uint8_t row, uint8_t col, const char* t, bool pad) {
    lock();
    buf_.put(row, col, t, pad);
    unlock();
  }

  /** Bytes an den PCF8574; das letzte merken (für check()). */
  bool send(const uint8_t* b, uint8_t n) {
    if (!dev_.write(b, n)) return false;
    port_ = b[n - 1];
    return true;
  }
  bool send1(uint8_t b) { return send(&b, 1); }
  bool cmd(uint8_t v) {
    uint8_t b[4];
    sy::lcdByte(map_, v, false, blBit(), b);
    return send(b, 4);
  }
  bool nibble(uint8_t n) {
    uint8_t b[2];
    sy::lcdNibble(map_, n, false, blBit(), b);
    return send(b, 2);
  }
  void lost() {
    st_ = OFF;  // dev_ hat es (einmal) gemeldet; retryDue() alle 5 s
  }
  /** Port zurücklesen: keine Antwort → lost(); anderes Byte (frisch eingeschaltet: 0xFF) → neu einrichten,
   *  der Ist-Puffer gilt nicht mehr (invalidate() in I2). Das Beleuchtungs-Bit zählt nicht mit. */
  bool check(uint32_t now) {
    int v = dev_.read1();
    if (v < 0) {
      lost();
      return false;
    }
    uint8_t mask = (uint8_t)~(1u << map_.bl);
    if (((uint8_t)v & mask) == (port_ & mask)) return true;
    st_ = POWER;
    at_ = now;
    cur_ = 0xFF;
    buf_.invalidate();
    dev_.note("plugged in again - set up anew");
    return false;
  }
  /** Einrichten ohne delay(): 50 ms nach dem Einschalten, 0x3 – ≥ 4,1 ms – 0x3 – ≥ 100 µs – 0x3, 0x2 (4 Bit),
   *  dann 2 Zeilen/5x8, Anzeige an ohne Cursor, Schreibrichtung rechts. Kein Clear: alles wird neu geschrieben. */
  void step(uint32_t now) {
    switch (st_) {
      case OFF:
        if (!dev_.retryDue(now)) return;
        if (!send1(sy::lcdPort(map_, 0, false, blBit()))) return;  // antwortet noch nicht
        st_ = POWER;  // antwortet wieder: frisch gesteckt? 50 ms Einschaltzeit abwarten
        at_ = now;
        return;
      case POWER:
        if (now - at_ < 50) return;
        if (!nibble(0x3)) return lost();
        st_ = I1;
        at_ = now;
        return;
      case I1:
        if (now - at_ <= 5) return;  // > 5 ms Uhr = sicher ≥ 4,1 ms
        if (!nibble(0x3)) return lost();
        st_ = I2;
        at_ = now;
        return;
      case I2:
        if (now - at_ < 2) return;  // ≥ 1 ms sicher (millis() kann direkt nach at_ weiterspringen)
        if (!nibble(0x3) || !nibble(0x2) || !cmd(0x28) || !cmd(0x0C) || !cmd(0x06)) return lost();
        st_ = RUN;
        cur_ = 0xFF;
        blWas_ = bl_;
        buf_.invalidate();
        chkAt_ = now;
        dev_.back();
        return;
      case RUN:
        return;
    }
  }
  /** Geänderte Zeichen schreiben – höchstens MAX_CHARS bzw. BUDGET_US je Aufruf. */
  void draw() {
    uint32_t t0 = micros();
    for (uint8_t n = 0; n < MAX_CHARS && micros() - t0 < BUDGET_US; n++) {
      int i = buf_.next(scan_);
      if (i < 0) return;
      uint8_t a = buf_.addr(i);
      if (a != cur_ && !cmd((uint8_t)(0x80 | a))) return lost();
      uint8_t g = buf_.want(i);  // ein Byte lesen ist atomar; ändert es sich danach, folgt es im nächsten Lauf
      uint8_t b[4];
      sy::lcdByte(map_, g, true, blBit(), b);
      if (!send(b, 4)) return lost();
      buf_.done(i, g);
      cur_ = sy::lcdNextAddr(a);
      scan_ = i + 1;
    }
  }
#if SY_HA
  void attachLine(HaText& t, uint8_t row) {
    if (row >= rows()) return;
    haL_[row] = &t;
    t.setMaxLength(cols());
    t.setIcon("mdi:form-textbox");
    t.onCommand(&SyLcd::textCmd);
    pending_ |= (uint8_t)(1u << row);
  }
  /** Geänderte Zeilen höchstens einmal pro Sekunde an HA (HaText meldet nur, wenn sich der Text ändert). */
  void report(uint32_t now) {
    if (haBl_ && haBl_->getCurrentState() != bl_) haBl_->setState(bl_);  // backlight() aus dem Sketch
    if (now - repAt_ < 1000) return;
    lock();
    pending_ |= buf_.takeChanged();
    unlock();
    if (!pending_) return;
    repAt_ = now;
    char t[2 * 20 + 1];
    for (uint8_t r = 0; r < rows(); r++) {
      if (!(pending_ & (1u << r)) || !haL_[r]) continue;
      lock();
      buf_.rowText(r, t);
      unlock();
      haL_[r]->setState(t);
    }
    pending_ = 0;
  }
  static SyLcd* find(const void* e, uint8_t* row) {
    for (SyLcd* l = firstLcd(); l; l = l->nextLcd_) {
      for (uint8_t r = 0; r < 4; r++)
        if (l->haL_[r] == e) {
          *row = r;
          return l;
        }
      if (l->haBl_ == e) return l;
    }
    return nullptr;
  }
  static void textCmd(const char* text, HaText* t) {
    uint8_t r = 0;
    if (SyLcd* l = find(t, &r)) l->put(r, 0, text, true);
  }
  static void blCmd(bool on, HaSwitch* s) {
    uint8_t r = 0;
    if (SyLcd* l = find(s, &r)) {
      l->backlight(on);
      s->setState(on);
    }
  }
#endif
};
