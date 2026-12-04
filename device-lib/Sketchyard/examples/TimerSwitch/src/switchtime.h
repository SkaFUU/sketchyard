#pragma once
// Switching time that fires once a day – safe at restart and without a valid time:
//  - only with a valid time (node.timeValid()),
//  - only in the first WINDOW minutes after the time: a restart at 14:00 does not catch up on the
//    action of 6:30 (otherwise the shutter would move in the middle of the day),
//  - at most once per day.
#include <Sketchyard.h>

class SwitchTime {
public:
  static constexpr uint16_t WINDOW = 5;  // minutes

  /** true exactly once when the clock reaches the time `minute` (since midnight). */
  bool due(const SyTime& t, int minute) {
    if (!t.valid || minute < 0) return false;
    uint32_t day = (uint32_t)t.year * 400 + t.month * 32 + t.day;
    if (day == done_) return false;
    int since = (int)t.dayMinute - minute;
    if (since < 0 || since >= WINDOW) return false;
    done_ = day;
    return true;
  }

private:
  uint32_t done_ = 0;
};

/** Is `now` within [from, to) – also across midnight (from > to). */
inline bool between(int now, int from, int to) {
  return from <= to ? (now >= from && now < to) : (now >= from || now < to);
}
