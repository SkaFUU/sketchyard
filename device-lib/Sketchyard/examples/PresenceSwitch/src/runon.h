#pragma once
// Presence switch logic: on while someone is there, off after the run-on time.
// Pure logic without Arduino - host test in the library: test/runon_test.cpp
#include <stdint.h>

class RunOn {
public:
  enum Mode : uint8_t { AUTO = 0, ON = 1, OFF = 2 };  // same order as the HA select "Auto;On;Off"
  uint32_t runOnS = 60;

  Mode mode() const { return mode_; }
  void setMode(Mode m) {
    // switching to Off forgets the presence before it; presence seen while in Off still counts, so back in
    // Auto the rest of its run-on time runs (if it has not expired yet)
    if (m == OFF) seen_ = false;
    mode_ = m;
  }

  // someone: presence right now (false when there is no presence data at all).
  // waiting: the stored mode from Home Assistant has not arrived yet - Auto keeps the output off.
  // Returns whether the output should be on.
  bool update(bool someone, uint32_t nowMs, bool waiting = false) {
    if (someone) {
      seen_ = true;
      lastMs_ = nowMs;
    } else if (seen_ && nowMs - lastMs_ >= runOnS * 1000UL) {
      // run-on over: forget at once (in every mode) - otherwise nowMs - lastMs_ wraps after 49.7 days
      // and the output would come on again without anyone there
      seen_ = false;
    }
    if (mode_ == ON) return true;
    if (mode_ == OFF || waiting) return false;
    return seen_;
  }
  // seconds left until off in Auto (0 = off)
  uint32_t leftS(uint32_t nowMs) const {
    if (mode_ != AUTO || !seen_) return 0;
    uint32_t gone = nowMs - lastMs_, all = runOnS * 1000UL;
    return gone < all ? (all - gone + 999) / 1000 : 0;
  }

private:
  Mode mode_ = AUTO;
  bool seen_ = false;
  uint32_t lastMs_ = 0;
};

// Smooths a flickering presence signal: "there" counts at once, "gone" only after it has stayed gone for
// goneMs. update() returns the smoothed state; changed() tells whether that update changed it.
class Presence {
public:
  uint32_t goneMs = 1000;

  bool update(bool raw, uint32_t nowMs) {
    bool before = state_;
    if (raw) {
      state_ = true;
      goneAt_ = 0;
      goneSeen_ = false;
    } else if (state_) {
      if (!goneSeen_) {
        goneSeen_ = true;
        goneAt_ = nowMs;
      } else if (nowMs - goneAt_ >= goneMs) {
        state_ = false;
        goneSeen_ = false;
      }
    }
    changed_ = state_ != before;
    return state_;
  }
  bool state() const { return state_; }
  bool changed() const { return changed_; }

private:
  bool state_ = false, changed_ = false, goneSeen_ = false;
  uint32_t goneAt_ = 0;
};
