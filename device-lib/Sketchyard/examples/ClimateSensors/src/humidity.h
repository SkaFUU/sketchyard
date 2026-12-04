#pragma once
// Absolute humidity in g/m³ from temperature (°C) and relative humidity (%) – Magnus formula,
// accurate enough for −20 … +50 °C.
#include <math.h>

inline float absHumidity(float tC, float rh) {
  float svp = 6.112f * expf(17.62f * tC / (243.12f + tC));  // saturation vapour pressure in hPa
  float vp = rh / 100.0f * svp;                             // vapour pressure in hPa
  return 216.7f * vp / (273.15f + tC);
}
