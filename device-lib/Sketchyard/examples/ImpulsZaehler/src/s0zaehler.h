#pragma once
// S0-Zähler: zählt die Impulse eines Stromzählers (S0-Schnittstelle) per Interrupt und rechnet
// Energie (kWh) und Leistung (W) aus. Ein Zähler pro Gerät (Interrupt-Routine ist statisch).
#include "config.h"

#if defined(ESP8266) || defined(ESP32)
#define S0_ISR_ATTR IRAM_ATTR  // Interrupt-Routine muss im RAM liegen
#else
#define S0_ISR_ATTR
#endif

class S0Zaehler {
public:
  void begin(uint8_t pin) {
    pin_ = pin;
    pinMode(pin, INPUT_PULLUP);  // S0+ an 3,3 V über Pull-up, S0− an GND (Open Collector)
    attachInterrupt(digitalPinToInterrupt(pin), isr, FALLING);
  }
  /** Impulse seit dem Start (atomar gelesen) */
  uint32_t impulse() const {
    noInterrupts();
    uint32_t n = n_;
    interrupts();
    return n;
  }
  float kWh(float impProKWh) const { return impulse() / impProKWh; }
  /** Leistung aus dem Abstand der letzten beiden Impulse; ohne neue Impulse fällt sie ab
   *  (höchstens so viel, wie seit dem letzten Impuls möglich wäre), nach 5 min 0. */
  float watt(float impProKWh) const {
    noInterrupts();
    uint32_t abst = abst_, letzter = last_, n = n_;
    interrupts();
    if (n < 2) return 0;
    uint32_t seit = millis() - letzter;
    if (seit > 300000UL) return 0;
    uint32_t ms = seit > abst ? seit : abst;
    return 3600000000.0f / (impProKWh * ms);  // 1 Impuls = 3,6e6/imp Ws, geteilt durch ms/1000
  }

private:
  uint8_t pin_ = 0;
  static volatile uint32_t n_, last_, abst_;
  static void S0_ISR_ATTR isr() {
    uint32_t t = millis();
    if (n_ && t - last_ < S0_SPERR_MS) return;  // Prellen / Störimpulse ausblenden
    abst_ = t - last_;
    last_ = t;
    n_++;
  }
};
