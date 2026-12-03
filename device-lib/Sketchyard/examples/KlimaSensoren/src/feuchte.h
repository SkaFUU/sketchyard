#pragma once
// Absolute Feuchte in g/m³ aus Temperatur (°C) und relativer Feuchte (%) – Magnus-Formel,
// genau genug für −20 … +50 °C.
#include <math.h>

inline float absFeuchte(float tC, float rh) {
  float sdd = 6.112f * expf(17.62f * tC / (243.12f + tC));  // Sättigungsdampfdruck in hPa
  float dd = rh / 100.0f * sdd;                             // Dampfdruck in hPa
  return 216.7f * dd / (273.15f + tC);
}
