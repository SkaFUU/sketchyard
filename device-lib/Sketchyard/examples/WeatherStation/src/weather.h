#pragma once
// Dew point and pressure trend for the weather station.
#include <math.h>
#include <stdint.h>

// Dew point in °C from temperature (°C) and relative humidity (%) – Magnus formula, −40 … +50 °C.
inline float dewPoint(float tC, float rh) {
  if (!(rh > 0)) return NAN;
  float g = logf(rh / 100.0f) + 17.62f * tC / (243.12f + tC);
  return 243.12f * g / (17.62f - g);
}

// Pressure over the last 3 hours: one sample every 5 minutes, 37 samples = 3 h.
// trend() is the change in hPa over 3 h (> 0 = rising), NAN until 3 h of samples are there.
class PressureTrend {
public:
  static const uint8_t N = 37;
  void add(float hPa) {
    buf_[head_] = hPa;
    head_ = (head_ + 1) % N;
    if (count_ < N) count_++;
  }
  float trend() const {
    if (count_ < N) return NAN;
    float oldest = buf_[head_];                  // the next slot to be overwritten
    float newest = buf_[(head_ + N - 1) % N];
    return newest - oldest;
  }
  void clear() { count_ = head_ = 0; }

private:
  float buf_[N];
  uint8_t head_ = 0, count_ = 0;
};
