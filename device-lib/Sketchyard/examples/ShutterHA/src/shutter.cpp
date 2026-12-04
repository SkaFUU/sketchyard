#include "shutter.h"

// run a bit further at the ends (in % of the run time) – compensates deviations of the time calculation
static const float OVERRUN = 5;

void Shutter::begin() {
  up_.begin(false);  // idle level, then output – no twitching at start
  down_.begin(false);
}

void Shutter::moveTo(int16_t z) {
  z = constrain(z, 0, 100);
  then_ = None;
  if (!posKnown_ && z != 0 && z != 100) {  // position unknown: first fully closed (reference), then to the target
    then_ = Pos;
    thenValue_ = z;
    z = 0;
  }
  float w = z == 100 ? 100 + OVERRUN : z == 0 ? -OVERRUN : z;
  int8_t d = !posKnown_ ? (z == 100 ? 1 : -1) : w > pos_ ? 1 : w < pos_ ? -1 : 0;
  if (!d) return;
  target_ = Pos;
  targetValue_ = w;
  go(d);
}

void Shutter::tiltTo(int16_t t) {
  if (!turn_) return;
  t = constrain(t, 0, 100);
  then_ = None;
  if (!tiltKnown_) {  // tilt unknown: first slats fully closed, then to the value
    then_ = Tilt;
    thenValue_ = t;
    t = 0;
  }
  int8_t d = !tiltKnown_ ? -1 : t > tilt_ ? 1 : t < tilt_ ? -1 : 0;
  if (!d) return;
  target_ = Tilt;
  targetValue_ = t;
  go(d);
}

void Shutter::stop() {
  target_ = then_ = None;
  wanted_ = 0;
  if (dir_) motorOff();
}

void Shutter::go(int8_t dir) {
  if (dir_ == dir || (!dir_ && wanted_ == dir)) return;  // already running or starting this way
  if (dir_) motorOff();  // opposite direction: stop first, then pause (update starts again)
  // unknown → assume the worst case so that it surely runs to the end
  if (!posKnown_) pos_ = dir > 0 ? 0 : 100;
  if (!tiltKnown_) tilt_ = dir > 0 ? 0 : 100;
  wanted_ = dir;
}

void Shutter::motorOff() {
  up_.set(false);
  down_.set(false);
  if (dir_) last_ = millis();  // the change-over pause runs from here
  dir_ = 0;
  pos_ = constrain(pos_, 0.0f, 100.0f);
}

void Shutter::update() {
  uint32_t now = millis();
  if (wanted_ && !dir_ && now - last_ >= CHANGEOVER_MS) {
    (wanted_ > 0 ? down_ : up_).set(false);  // interlock: opposite direction surely off
    (wanted_ > 0 ? up_ : down_).set(true);
    dir_ = wanted_;
    wanted_ = 0;
    last_ = start_ = now;
  }
  if (!dir_) return;

  float ms = (float)(now - last_);
  last_ = now;
  if (turn_ && (dir_ > 0 ? tilt_ < 100 : tilt_ > 0)) {  // the slats turn first
    tilt_ += dir_ * ms * 100 / turn_;
    if (tilt_ >= 100 || tilt_ <= 0) {
      tilt_ = constrain(tilt_, 0.0f, 100.0f);
      tiltKnown_ = true;
    }
  } else {  // then the curtain moves
    pos_ += dir_ * ms * 100 / run_;
    if (dir_ > 0 ? pos_ >= 100 : pos_ <= 0) posKnown_ = true;
  }

  bool done = target_ == Tilt ? (dir_ > 0 ? tilt_ >= targetValue_ : tilt_ <= targetValue_)
              : target_ == Pos ? (dir_ > 0 ? pos_ >= targetValue_ : pos_ <= targetValue_)
                               : true;
  bool timeout = now - start_ > (run_ + turn_) * 13 / 10;  // safety switch-off
  if (!done && !timeout) return;
  // target reached: set to the target value (the last pass overshoots by fractions)
  if (done && target_ == Tilt) tilt_ = targetValue_;
  if (done && target_ == Pos && targetValue_ >= 0 && targetValue_ <= 100) pos_ = targetValue_;
  motorOff();
  target_ = None;
  if (then_ != None) {  // after the reference run on to the actual target
    Target z = then_;
    then_ = None;
    if (z == Pos)
      moveTo((int16_t)thenValue_);
    else
      tiltTo((int16_t)thenValue_);
  }
}
