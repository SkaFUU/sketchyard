// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// Li-Ion/LiPo (1 Zelle): Ruhespannung → Ladezustand in %. Kennlinie typischer Zellen (Mittelwert aus
// Datenblättern, Entladung mit 0,2 C bei 20 °C); unter Last oder beim Laden zeigt sie ±10 % daneben.
// Kein Arduino nötig (Host-Test: test/battery_test.cpp).

namespace sy {

inline float liionPercent(float v) {
  static const float V[] = {3.30f, 3.45f, 3.60f, 3.68f, 3.73f, 3.77f, 3.81f, 3.86f, 3.93f, 4.00f, 4.08f, 4.20f};
  static const float P[] = {0, 5, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100};
  const int n = sizeof(V) / sizeof(V[0]);
  if (!(v > V[0])) return 0;  // auch NAN
  if (v >= V[n - 1]) return 100;
  for (int i = 1; i < n; i++)
    if (v < V[i]) return P[i - 1] + (v - V[i - 1]) * (P[i] - P[i - 1]) / (V[i] - V[i - 1]);
  return 100;
}

}  // namespace sy
