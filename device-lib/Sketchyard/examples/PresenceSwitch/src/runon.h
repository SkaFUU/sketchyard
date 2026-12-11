#pragma once
// Presence switch logic: on while someone is there, off after the run-on time.
#include <stdint.h>

class RunOn {
public:
  enum Mode : uint8_t { AUTO = 0, ON = 1, OFF = 2 };  // same order as the HA select "Auto;On;Off"
  Mode mode = AUTO;
  uint32_t runOnS = 60;

  // someone: presence right now (false when there is no presence data at all).
  // Returns whether the output should be on.
  bool update(bool someone, uint32_t nowMs) {
    if (someone) {
      seen_ = true;
      lastMs_ = nowMs;
    }
    if (mode == ON) return true;
    if (mode == OFF) return false;
    return seen_ && nowMs - lastMs_ < runOnS * 1000UL;
  }
  // seconds left until off in Auto (0 = off or someone there right now)
  uint32_t leftS(uint32_t nowMs) const {
    if (mode != AUTO || !seen_) return 0;
    uint32_t gone = nowMs - lastMs_, all = runOnS * 1000UL;
    return gone < all ? (all - gone + 999) / 1000 : 0;
  }

private:
  bool seen_ = false;
  uint32_t lastMs_ = 0;
};
