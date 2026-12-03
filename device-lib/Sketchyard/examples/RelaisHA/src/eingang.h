#pragma once
// Eingang: digitaler Eingang gegen GND, entprellt, mit Flanken – wie in der SPS mit TON + R_TRIG.
#include "config.h"
#include <SketchyardPLC.h>

class Eingang {
public:
  Eingang(uint8_t pin, uint32_t entprellMs) : pin_(pin), ms_(entprellMs) {}
  void begin() { pinMode(pin_, INPUT_PULLUP); }
  void update() {
    bool roh = digitalRead(pin_) == LOW;   // gedrückt = LOW (Pull-up)
    bool ein = ein_(roh, ms_);             // erst nach ms_ stabil „ein“
    bool aus = aus_(!roh, ms_);            // erst nach ms_ stabil „aus“
    if (ein) zustand_ = true;
    if (aus) zustand_ = false;
    steigend_ = rt_(zustand_);
    fallend_ = ft_(zustand_);
  }
  bool ist() const { return zustand_; }         // entprellter Zustand
  bool steigend() const { return steigend_; }   // einen Durchlauf lang nach dem Drücken
  bool fallend() const { return fallend_; }     // einen Durchlauf lang nach dem Loslassen

private:
  uint8_t pin_;
  uint32_t ms_;
  plc::TON ein_, aus_;
  plc::R_TRIG rt_;
  plc::F_TRIG ft_;
  bool zustand_ = false, steigend_ = false, fallend_ = false;
};
