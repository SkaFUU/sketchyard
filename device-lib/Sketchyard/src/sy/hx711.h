// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// HX711 (24-Bit-ADC für Wägezellen) – Kern ohne Arduino-Abhängigkeit (Host-Test test/hx711_test.cpp).
//
// Protokoll: DOUT geht auf Low, wenn eine Wandlung fertig ist (10 oder 80 Hz). Dann 24 Takte an
// PD_SCK, je Takt ein Bit (MSB zuerst, Zweierkomplement), danach 1–3 weitere Takte: Kanal und
// Verstärkung der NÄCHSTEN Wandlung (25 = A/128, 26 = B/32, 27 = A/64).
// Bleibt PD_SCK länger als 60 µs high, schaltet der HX711 ab – darum ist nur die High-Phase jedes
// Takts gegen Unterbrechungen gesperrt (je ca. 2 µs), die Low-Phase darf beliebig lang sein.
#include <stdint.h>

namespace sy {

/** 24-Bit-Zweierkomplement → int32. */
inline int32_t hx711Signed(uint32_t raw) {
  raw &= 0xFFFFFFu;
  return (raw & 0x800000u) ? (int32_t)(raw | 0xFF000000u) : (int32_t)raw;
}
/** Zusatztakte nach den 24 Datenbits: 128 → 1 (Kanal A), 32 → 2 (Kanal B), 64 → 3 (Kanal A). */
inline uint8_t hx711Extra(uint16_t gain) { return gain == 32 ? 2 : gain == 64 ? 3 : 1; }
/** Wert am Rand des Messbereichs (Wägezelle überlastet/falsch angeschlossen). */
inline bool hx711Saturated(int32_t v) { return v >= 0x7FFFFF || v <= -0x800000; }

/**
 * Ein Wert: 24 + extra Takte. high(): Takt high, Bit lesen (nach ≥ 1 µs), Takt low – unter Sperre;
 * dazwischen darf unterbrochen werden. Liefert die 24 Rohbits.
 */
template <class Tick>
inline uint32_t hx711Shift(uint8_t extra, Tick tick) {
  uint32_t v = 0;
  for (uint8_t i = 0; i < 24 + extra; i++) {
    bool bit = tick();
    if (i < 24) v = (v << 1) | (bit ? 1u : 0u);
  }
  return v;
}

/** Gleitender Mittelwert über die letzten n Werte (1–32). */
class Hx711Avg {
public:
  static constexpr uint8_t MAX = 32;
  explicit Hx711Avg(uint8_t n = 10) { setSize(n); }
  void setSize(uint8_t n) {
    cap_ = n < 1 ? 1 : n > MAX ? MAX : n;
    clear();
  }
  void clear() {
    n_ = pos_ = 0;
    sum_ = 0;
  }
  void add(int32_t v) {
    if (n_ == cap_) sum_ -= buf_[pos_];
    else n_++;
    buf_[pos_] = v;
    sum_ += v;
    pos_ = (uint8_t)((pos_ + 1) % cap_);
  }
  uint8_t count() const { return n_; }
  uint8_t size() const { return cap_; }
  bool full() const { return n_ == cap_; }
  /** Mittelwert (0 ohne Werte). */
  float mean() const { return n_ ? (float)((double)sum_ / n_) : 0.0f; }

private:
  int32_t buf_[MAX] = {};
  int64_t sum_ = 0;
  uint8_t cap_ = 10, n_ = 0, pos_ = 0;
};

/** Gewicht = (Mittelwert − Nullpunkt) / Faktor. Faktor = Rohwert je Einheit (0 gilt als 1). */
inline float hx711Weight(float mean, float offset, float factor) { return (mean - offset) / (factor == 0.0f ? 1.0f : factor); }
/** Faktor aus einem bekannten Gewicht; 0 = nicht möglich (Gewicht 0 oder kein Ausschlag). */
inline float hx711Factor(float mean, float offset, float known) {
  if (known == 0.0f) return 0.0f;
  float f = (mean - offset) / known;
  return (f > -1e-6f && f < 1e-6f) ? 0.0f : f;
}

}  // namespace sy
