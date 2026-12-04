#include "controller.h"

void Controller::begin() {
  relay_.begin(false);  // idle level, then output
  measure();
}

void Controller::update(bool mqtt) {
  // the parameters apply only once HA has delivered them: 3 s after connecting to the broker
  // (stored values come right away) – or after 60 s without broker with the start values.
  if (!ready_ && (afterConnect_(mqtt, 3000) || noNetwork_(true, 60000))) ready_ = true;

  if (millis() - lastMeasure_ >= 1000) {
    lastMeasure_ = millis();
    measure();
  }

  bool want = on_;
  if (!ready_ || mode == Off || isnan(actual_)) want = false;
  else if (mode == ManualOn) want = true;
  else if (actual_ < setpoint - hysteresis / 2) want = true;   // below the threshold → on
  else if (actual_ > setpoint + hysteresis / 2) want = false;  // above the threshold → off
  // in between: stays as it is (hysteresis)
  if (want != on_) {
    on_ = want;
    relay_.set(on_);
  }
}

void Controller::measure() {
#if SIMULATION
  // the room cools down slowly, the heating warms it – good for trying out in HA
  static float t = 18.0f;
  t += on_ ? 0.05f : -0.02f;
  actual_ = t;
#else
  int raw = analogRead(MEASURE_PIN);
#if defined(ARDUINO_ARCH_ESP8266)
  const float full = 1023.0f;
#elif defined(ARDUINO_ARCH_RP2040)
  const float full = 1023.0f;  // analogReadResolution default 10 bit
#else
  const float full = 4095.0f;
#endif
  actual_ = MEASURE_MIN + (MEASURE_MAX - MEASURE_MIN) * raw / full;
#endif
}
