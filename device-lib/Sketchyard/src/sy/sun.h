// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// Sonnenaufgang, Mittag, Sonnenuntergang aus Datum und Koordinaten (NOAA-Näherung, ±2 min).
// Reine Rechnung ohne Hardware – im Host-Test geprüft (test/io_test.cpp).
#include <math.h>
#include <stdint.h>

namespace sy {

struct SunTimes {
  int16_t rise = -1;  // Minuten nach Mitternacht (Ortszeit); -1 = geht nicht auf/unter (Polartag/-nacht)
  int16_t noon = -1;
  int16_t set = -1;
};

inline int dayOfYear(int y, int m, int d) {
  static const int16_t cum[12] = {0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334};
  bool leap = (y % 4 == 0 && y % 100 != 0) || y % 400 == 0;
  return cum[m - 1] + d + (leap && m > 2 ? 1 : 0);
}

/**
 * Sonnenzeiten für ein Datum. lat/lon in Grad (Osten positiv), utcOffsetMin = Abstand der Ortszeit
 * zu UTC an diesem Tag (Sommerzeit eingerechnet, z. B. +120 für MESZ).
 */
inline SunTimes sunTimes(int y, int m, int d, double lat, double lon, int utcOffsetMin) {
  const double PI_ = 3.14159265358979323846;
  const double rad = PI_ / 180.0;
  bool leap = (y % 4 == 0 && y % 100 != 0) || y % 400 == 0;
  double g = 2.0 * PI_ / (leap ? 366.0 : 365.0) * (dayOfYear(y, m, d) - 1);
  double eq = 229.18 * (0.000075 + 0.001868 * cos(g) - 0.032077 * sin(g) - 0.014615 * cos(2 * g) - 0.040849 * sin(2 * g));
  double decl = 0.006918 - 0.399912 * cos(g) + 0.070257 * sin(g) - 0.006758 * cos(2 * g) + 0.000907 * sin(2 * g) - 0.002697 * cos(3 * g) + 0.00148 * sin(3 * g);
  SunTimes t;
  double noon = 720.0 - 4.0 * lon - eq + utcOffsetMin;
  t.noon = (int16_t)lround(fmod(noon + 1440.0, 1440.0));
  double c = cos(90.833 * rad) / (cos(lat * rad) * cos(decl)) - tan(lat * rad) * tan(decl);
  if (c < -1.0 || c > 1.0) return t;  // Polartag (c < -1) oder Polarnacht (c > 1)
  double ha = acos(c) / rad;
  t.rise = (int16_t)lround(fmod(noon - 4.0 * ha + 1440.0, 1440.0));
  t.set = (int16_t)lround(fmod(noon + 4.0 * ha + 1440.0, 1440.0));
  return t;
}

}  // namespace sy
