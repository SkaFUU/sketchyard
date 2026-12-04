#include "irrigation.h"

void Irrigation::begin() {
  pump_.begin(false);  // idle level, then output – no twitching at start
  valve1_.begin(false);
  valve2_.begin(false);
}

void Irrigation::update(bool start, bool stop) {
  bool startEdge = startEdge_(start);

  // step time of the active step
  uint32_t pt = s_ == Prerun           ? PRERUN_MS
                : s_ == Circuit1       ? time1Ms
                : s_ == Circuit2       ? time2Ms
                : s_ == PressureRelief ? RELIEF_MS
                                       : 0;
  bool timeUp = timer_(!entered_, pt);
  entered_ = false;

  // transitions
  if (stop) {
    if (s_ != Idle) next(Idle);
  } else {
    switch (s_) {
      case Idle:
        if (startEdge) next(Prerun);
        break;
      case Prerun:  // valve 1 is open, only then the pump
        if (timeUp) next(Circuit1);
        break;
      case Circuit1:
        if (timeUp) next(time2Ms ? Circuit2 : PressureRelief);
        break;
      case Circuit2:
        if (timeUp) next(PressureRelief);
        break;
      case PressureRelief:
        if (timeUp) next(Idle);
        break;
    }
  }
  actions();
}

void Irrigation::actions() {
  pump_.set(s_ == Circuit1 || s_ == Circuit2);
  valve1_.set(s_ == Prerun || s_ == Circuit1);
  valve2_.set(s_ == Circuit2 || s_ == PressureRelief);
}

const char* Irrigation::text() const {
  switch (s_) {
    case Prerun: return "Pre-run (valve 1 opens)";
    case Circuit1: return "Circuit 1";
    case Circuit2: return "Circuit 2";
    case PressureRelief: return "Pressure relief";
    default: return "Idle";
  }
}
