#pragma once
// Shutter: roller shutter/blind with two motor relays (UP, DOWN). Position and slat tilt are
// calculated from the run time (no sensor needed). Like real blinds, the slats turn first when
// moving, then the curtain moves.
// Safety: never both relays at once, pause when changing direction, switch-off after at most
// 130 % of the run time. Position unknown after power-on → first run goes to the end.
#include "config.h"
#include "output.h"

class Shutter {
public:
  /** activeHigh: polarity of the relays (false = active LOW); tiltMs = 0: shutter without slats */
  Shutter(uint8_t pinUp, uint8_t pinDown, bool activeHigh, uint32_t runMs, uint32_t tiltMs)
      : up_(pinUp, activeHigh), down_(pinDown, activeHigh), run_(runMs), turn_(tiltMs) {}
  void begin();
  void update();                // in every loop()
  void moveTo(int16_t target);  // position 0 = closed … 100 = open
  void tiltTo(int16_t target);  // slats 0 = closed … 100 = open
  void stop();
  int16_t position() const { return posKnown_ ? (int16_t)(pos_ + 0.5f) : -1; }  // -1 = unknown
  int16_t tilt() const { return tiltKnown_ ? (int16_t)(tilt_ + 0.5f) : -1; }
  int8_t direction() const { return dir_ ? dir_ : wanted_; }  // +1 up, -1 down, 0 stopped
  bool hasSlats() const { return turn_ > 0; }

private:
  enum Target : uint8_t { None, Pos, Tilt };
  Output up_, down_;
  uint32_t run_, turn_;
  int8_t dir_ = 0, wanted_ = 0;  // dir_ = motor running, wanted_ = starts after the pause
  float pos_ = 0, tilt_ = 0;
  bool posKnown_ = false, tiltKnown_ = false;
  Target target_ = None, then_ = None;
  float targetValue_ = 0, thenValue_ = 0;
  uint32_t last_ = 0, start_ = 0;
  void go(int8_t dir);
  void motorOff();
};
