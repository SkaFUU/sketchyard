// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
// Minimales Arduino für Host-Tests: Pins mit Zustand + Protokoll aller Pin-Aktionen, simulierte Uhr.
#pragma once
#include <stdint.h>
#include <stdio.h>
#include <string.h>

#define HIGH 1
#define LOW 0
#define INPUT 0
#define OUTPUT 1
#define INPUT_PULLUP 2
#define INPUT_PULLDOWN 3
#define FALLING 2
#define RISING 3

struct FakePin {
  int mode = INPUT;  // INPUT, OUTPUT, INPUT_PULLUP, INPUT_PULLDOWN
  int out = LOW;     // Ausgaberegister
  int in = HIGH;     // was von außen anliegt (Taster offen + Pull-up = HIGH)
  int pwm = -1;      // letzter analogWrite-Wert
  int adc = 0;
  int mv = 0;        // analogReadMilliVolts (ESP32, werkskalibriert)
  bool open = false;  // Leitung offen (abgezogen): liest mit Pull-up high, sonst low (schlimmster Fall)
  int glitches = 0;  // wie oft der Pin als Ausgang einen anderen Pegel trieb als den zuletzt verlangten Ruhepegel
};
inline FakePin fakePins[40];
inline uint32_t fakeNow = 0;
inline char fakeLog[4096];

inline void fakeReset() {
  for (auto& p : fakePins) p = FakePin();
  fakeNow = 0;
  fakeLog[0] = 0;
}
inline void fakeNote(const char* s) {
  size_t n = strlen(fakeLog);
  snprintf(fakeLog + n, sizeof(fakeLog) - n, "%s;", s);
}

inline uint32_t millis() { return fakeNow; }
// Mikrosekunden getrennt von millis(), damit Tests Pulsbreiten genau setzen können
#define CHANGE 4
inline uint32_t fakeMicros = 0;
inline uint32_t micros() { return fakeMicros; }
inline void delayMicroseconds(uint32_t us) { fakeMicros += us; }
inline void pinMode(uint8_t pin, int mode) {
  char b[32];
  snprintf(b, sizeof(b), "M%u=%d@%d", pin, mode, fakePins[pin].out);
  fakeNote(b);
  fakePins[pin].mode = mode;
}
// Simulierte Chips am Pin (z. B. HX711: Takt an SCK schiebt ein Bit auf DOUT); nullptr = keiner
inline void (*fakeWriteHook)(uint8_t pin, int v) = nullptr;
inline void digitalWrite(uint8_t pin, int v) {
  char b[24];
  snprintf(b, sizeof(b), "W%u=%d", pin, v);
  fakeNote(b);
  fakePins[pin].out = v;
  if (fakeWriteHook) fakeWriteHook(pin, v);
}
inline int digitalRead(uint8_t pin) {
  const FakePin& p = fakePins[pin];
  if (p.mode == OUTPUT) return p.out;
  if (p.open) return p.mode == INPUT_PULLUP ? HIGH : LOW;
  return p.in;
}
inline void analogWrite(uint8_t pin, int v) { fakePins[pin].pwm = v; }
inline int analogRead(uint8_t pin) { return fakePins[pin].adc; }
inline uint32_t analogReadMilliVolts(uint8_t pin) { return (uint32_t)fakePins[pin].mv; }
inline void noInterrupts() {}
inline void interrupts() {}
inline int digitalPinToInterrupt(uint8_t p) { return p; }
// Interrupt mit Argument (ESP-Form): fakeEdge setzt den Eingang und ruft die Routine wie die Hardware
struct FakeIrq {
  void (*fn)(void*) = nullptr;
  void* arg = nullptr;
  int mode = 0;
};
inline FakeIrq fakeIrqs[40];
inline void attachInterruptArg(uint8_t pin, void (*fn)(void*), void* arg, int mode) { fakeIrqs[pin] = {fn, arg, mode}; }
inline void fakeEdge(uint8_t pin, int level) {
  int was = fakePins[pin].in;
  fakePins[pin].in = level;
  const FakeIrq& q = fakeIrqs[pin];
  if (!q.fn || was == level) return;
  if (q.mode == CHANGE || (q.mode == RISING && level) || (q.mode == FALLING && !level)) q.fn(q.arg);
}
