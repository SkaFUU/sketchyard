// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// Wägezelle mit HX711 – eigener Code (sy/hx711.h), keine Bibliothek, liest nicht blockierend.
//
//   SyHx711 waage{16, 17};                          // DOUT, SCK (Verstärkung 128, Mittel über 10 Werte)
//   waage.weight();  waage.raw();  waage.ok();       // Gewicht in der Einheit, Rohwert, liefert Werte?
//   waage.tare();  waage.calibrate(1000);            // Nullpunkt; Faktor aus 1000 g auf der Waage
//
// loop() schaut nur, ob DOUT low ist (Wandlung fertig), dann 25–27 Takte. Gesperrt wird nur die
// High-Phase jedes Takts (je ca. 2 µs, > 60 µs high schaltet den HX711 ab) – WLAN und andere
// Interrupts laufen zwischen den Bits weiter.
// Nullpunkt und Faktor überleben Neustart und OTA (SyPersist, Schlüssel nach dem Zeilennamen).
// tare()/calibrate() dürfen auch aus loop1()/einem anderen Kern kommen: sie setzen nur eine Anforderung,
// gerechnet wird in loop() mit den nächsten frischen Werten.
// Versorgung: VCC (und VDD bei getrennten Anschlüssen) an 3,3 V bei ESP/RP – DOUT folgt VCC.
// DOUT mit internem Pull-up: abgezogene DT-Leitung liest high = "no data" statt Zufallswerten.
// Die ersten 4 Werte nach dem Start, nach dem Aufwachen und nach einer Lücke > 0,5 s werden verworfen
// (Einschwingen); der erste HA-Bericht kommt erst danach.
// Tiefschlaf: ESP32 hält SCK high (HX711 aus, holdPins). ESP8266 kann das nicht – dort hält ein externer
// Pull-up 10 kΩ von SCK nach 3,3 V den HX711 im Schlaf aus (SCK nicht an GPIO15/D8: Boot-Pin, muss low sein).
#include "SketchyardIO.h"
#include "sy/hx711.h"
#include <math.h>
#include <stdio.h>

class SyHx711 : public sy::IoItem {
public:
  /** dout/sck: Pins; gain 128/64 (Kanal A) oder 32 (Kanal B); samples 1–32 (gleitender Mittelwert);
   *  calWeight: Gewicht für den HA-Taster „Kalibrieren“ (0 = Taster ohne Wirkung); unit/precision für HA;
   *  intervalMs: höchstens so oft an HA; name: Zeilenname (Schlüssel für Nullpunkt/Faktor). */
  SyHx711(uint8_t dout, uint8_t sck, uint16_t gain = 128, uint8_t samples = 10, float calWeight = 0, const char* unit = "g",
          uint8_t precision = 1, uint32_t intervalMs = 1000, const char* name = "HX711")
      : IoItem(dout),
        sck_(sck),
        gain_(gain == 32 || gain == 64 ? gain : 128),
        calW_(calWeight),
        unit_(unit),
        prec_(precision),
        every_(intervalMs),
        name_(name),
        avg_(samples),
        offset_(key(keyO_, name, 'o'), 0.0f),
        factor_(key(keyF_, name, 'f'), 1.0f) {
    nextHx_ = firstHx();
    firstHx() = this;
  }

  /** Gewicht in der Einheit der Zeile (Mittelwert); NAN ohne Werte. */
  float weight() { return avg_.count() ? sy::hx711Weight(avg_.mean(), offset_.get(), factor_.get()) : NAN; }
  /** Letzter Rohwert (24 Bit, mit Vorzeichen). */
  int32_t raw() const { return last_; }
  /** Mittelwert der Rohwerte. */
  float average() const { return avg_.mean(); }
  /** Liefert Werte (letzter vor < 1 s), eingeschwungen und nicht am Rand des Messbereichs.
   *  Der HA-Bericht kommt nur, wenn ok() – also nie aus den verworfenen ersten Werten. */
  bool ok() const { return got_ && !skip_ && millis() - at_ < 1000 && !sat_; }
  /** Nullpunkt = Mittelwert der nächsten samples Werte (Waage leer). */
  void tare() { want_ = TARE; }
  /** Faktor aus einem bekannten Gewicht (in der Einheit der Zeile), das jetzt auf der Waage liegt. */
  void calibrate(float known) {
    calNow_ = known;
    want_ = CAL;
  }
  float offset() { return offset_.get(); }
  float factor() { return factor_.get(); }
  /** Faktor direkt setzen (Rohwert je Einheit, ≠ 0) – wird gespeichert. */
  void setFactor(float f) {
    if (f != 0.0f && !isnan(f)) factor_ = f;
  }
  void setPrecision(uint8_t p) { prec_ = p; }

#if SY_HA
  void attachWeight(HaSensor& s) {
    haW_ = &s;
    s.setUnit(unit_);
    s.setStateClass("measurement");
    s.setPrecision((int8_t)prec_);
    if (!strcmp(unit_, "g") || !strcmp(unit_, "kg")) s.setDeviceClass("weight");
    s.setIcon("mdi:scale");
  }
  void attachTare(HaButton& b) {
    haT_ = &b;
    b.setIcon("mdi:scale-balance");
    b.onCommand(&SyHx711::tareCmd);
  }
  void attachCal(HaButton& b) {
    haC_ = &b;
    b.setIcon("mdi:tune-vertical");
    b.onCommand(&SyHx711::calCmd);
  }
  void attachFactor(HaNumber& n) {
    haF_ = &n;
    n.setMin(-1e7f);
    n.setMax(1e7f);
    n.setStep(0.0001f);
    n.setMode(HaNumber::Box);
    n.setIcon("mdi:division");
    n.onCommand(&SyHx711::factorCmd);
  }
#endif

  void begin() override {
    pinMode(pin_, INPUT_PULLUP);       // DT abgezogen → high → "no data"
    sy::outputWithLevel(sck_, false);  // SCK low = HX711 läuft
    seenAt_ = millis();
    settleAgain();  // Start und Aufwachen (Tiefschlaf = Neustart)
#if SY_HA
    if (haF_) haF_->setCurrentState(factor_.get());
#endif
  }
  void update(uint32_t now) override {
    if (want_ != NONE && !started_) {  // Tara/Kalibrieren: nur frische Werte zählen
      avg_.clear();
      started_ = true;
    }
    if (digitalRead(pin_) == LOW) {
      read(now);
    } else if (now - seenAt_ > 1000 && !lost_) {  // 10 Hz: spätestens alle 100 ms ein Wert
      lost_ = true;
      note("no data - wiring/power?");
    }
    request();
#if SY_HA
    if (haW_ && avg_.count() && now - repAt_ >= every_) {
      repAt_ = now;
      if (ok()) haW_->setValue(weight());
    }
    if (haF_ && haF_->getCurrentState() != factor_.get()) haF_->setState(factor_.get());
#endif
  }
  /** Abschalten (OTA/Safe-Mode/Schlaf): SCK > 60 µs high → HX711 aus; begin() startet neu. */
  void idle() override {
    digitalWrite(sck_, HIGH);
    settleAgain();  // nach dem Wiedereinschalten
  }
  /** Tiefschlaf (ESP32): SCK high halten, sonst läuft der HX711 mit ca. 1,5 mA weiter. */
  uint8_t holdPins(uint8_t* p) const override {
    p[0] = sck_;
    return 1;
  }
  /** Werte, die noch verworfen werden (Einschwingen). */
  uint8_t settling() const { return skip_; }

private:
  enum Want : uint8_t { NONE = 0, TARE = 1, CAL = 2 };
  static constexpr uint8_t SKIP = 4;       // verworfene Werte nach Start/Aufwachen/Lücke
  static constexpr uint32_t GAP_MS = 500;  // Lücke: so lange kein Wert (10 Hz = alle 100 ms)
  uint8_t sck_;
  uint16_t gain_;
  float calW_;
  const char* unit_;
  uint8_t prec_;
  uint32_t every_, at_ = 0, seenAt_ = 0, repAt_ = 0;
  const char* name_;
  sy::Hx711Avg avg_;
  char keyO_[40], keyF_[40];
  SyPersist<float> offset_, factor_;
  int32_t last_ = 0;
  bool got_ = false, sat_ = false, lost_ = false, satSaid_ = false;
  volatile uint8_t want_ = NONE;
  volatile float calNow_ = 0;
  bool started_ = false;  // Anforderung läuft, Mittel seither neu
  uint8_t skip_ = SKIP;
  SyHx711* nextHx_;
#if SY_HA
  HaSensor* haW_ = nullptr;
  HaButton *haT_ = nullptr, *haC_ = nullptr;
  HaNumber* haF_ = nullptr;
#endif

  static SyHx711*& firstHx() {
    static SyHx711* f = nullptr;
    return f;
  }
  static const char* key(char* buf, const char* name, char what) {
    snprintf(buf, 40, "hx711_%s_%c", name, what);
    return buf;
  }

  /** Neu einschwingen: die nächsten SKIP Werte verwerfen, alte Werte gelten nicht mehr
   *  (weight() = NAN, ok() = false, kein HA-Bericht bis zum ersten frischen Wert). */
  void settleAgain() {
    skip_ = SKIP;
    avg_.clear();
    got_ = false;
  }
  void read(uint32_t now) {
#if defined(ESP32)
    static portMUX_TYPE mux = portMUX_INITIALIZER_UNLOCKED;
#endif
    const uint8_t sck = sck_, dout = pin_;
    uint32_t v = sy::hx711Shift(sy::hx711Extra(gain_), [&]() {
#if defined(ESP32)
      portENTER_CRITICAL(&mux);
#else
      noInterrupts();
#endif
      digitalWrite(sck, HIGH);
      delayMicroseconds(1);
      bool bit = digitalRead(dout) == HIGH;
      digitalWrite(sck, LOW);
#if defined(ESP32)
      portEXIT_CRITICAL(&mux);
#else
      interrupts();
#endif
      delayMicroseconds(1);
      return bit;
    });
    last_ = sy::hx711Signed(v);
    if (now - seenAt_ > GAP_MS) settleAgain();  // Lücke (Leitung weg, abgeschaltet)
    seenAt_ = now;
    if (skip_) {
      skip_--;
      return;
    }
    at_ = now;
    got_ = true;
    if (lost_) {
      lost_ = false;
      note("data again");
    }
    sat_ = sy::hx711Saturated(last_);
    if (sat_ && !satSaid_) note("value at the limit - load cell wiring/overload?");
    satSaid_ = sat_;
    if (sat_) return;  // Randwerte nicht mitteln
    avg_.add(last_);
  }
  /** Tara/Kalibrieren, sobald das Mittel nur aus frischen Werten voll ist. */
  void request() {
    uint8_t w = want_;
    if (w == NONE || !started_ || !avg_.full()) return;
    if (w == TARE) {
      offset_ = avg_.mean();
      note("tare done");
    } else {
      float f = sy::hx711Factor(avg_.mean(), offset_.get(), calNow_);
      if (f != 0.0f) {
        factor_ = f;
        note("calibrated");
      } else note("calibration failed - weight 0 or no change");
    }
    want_ = NONE;
    started_ = false;
  }
  void note(const char* what) {
    char m[72];
    snprintf(m, sizeof(m), "HX711 %s: %s", name_, what);
    sy::ioNoteSend(m);
  }
#if SY_HA
  static SyHx711* find(const void* e) {
    for (SyHx711* h = firstHx(); h; h = h->nextHx_)
      if (h->haT_ == e || h->haC_ == e || h->haF_ == e) return h;
    return nullptr;
  }
  static void tareCmd(HaButton* b) {
    if (SyHx711* h = find(b)) h->tare();
  }
  static void calCmd(HaButton* b) {
    SyHx711* h = find(b);
    if (!h) return;
    if (h->calW_ > 0) h->calibrate(h->calW_);
    else h->note("calibrate: set cal_weight in the pin table first");
  }
  static void factorCmd(float v, HaNumber* n) {
    SyHx711* h = find(n);
    if (!h) return;
    h->setFactor(v);
    n->setState(h->factor());
  }
#endif
};
