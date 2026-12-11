// Two cores: loop1() measures fast on the second core, loop() reports to Home Assistant.
// ESP32 / ESP32-S3 (two cores) and RP2040 / RP2350. On one-core boards (ESP32-C3) loop1 runs
// alternately with loop. Not available on ESP8266 and AVR (compile error).
//
// Rules for loop1():
//  - first line: node.loop1();   (watchdog sign of life; RP2040/RP2350: waits until node.begin() is done)
//  - hand values to loop with SyShared (one value) or SyQueue (events, several values)
//  - HA values may be set from loop1 (sent by the next node.loop()); HA events/buttons: from loop
//  - no WiFi/MQTT/Serial from loop1 – node.log() is fine (printed by loop)
#include "sketchyard_config.h"
#include <Sketchyard.h>
#include "src/config.h"

Sketchyard node;
HaSensor level("level");
HaSensor rate("samples_per_s");

struct Measurement {
  float percent;     // average over the last second
  uint32_t samples;  // samples in that second
};
SyShared<Measurement> shared;  // loop1 writes, loop reads – never a half-written value

void setup() {
  node.begin();

  level.setName("Level");
  level.setUnit("%");
  level.setStateClass("measurement");
  level.setPrecision(1);

  rate.setName("Samples per second");
  rate.setStateClass("measurement");
  rate.setEntityCategory(HaEntity::Diagnostic);
}

void loop() {
  node.loop();
  static uint32_t t = 0;
  if (millis() - t < REPORT_S * 1000UL) return;
  t = millis();
  Measurement m = shared.get();
  if (m.samples) {
    level.setValue(m.percent);
    rate.setValue((unsigned long)m.samples);
  }
}

// ---------- second core ----------
// RP2040/RP2350: setup1() runs before setup() already (keep it short); ESP32: after node.begin().
void setup1() {
  analogReadResolution(12);  // 0 … 4095
}

void loop1() {
  node.loop1();
  static uint32_t last = micros(), second = millis(), sum = 0, n = 0;
  if (micros() - last < SAMPLE_US) return;
  last += SAMPLE_US;
  sum += analogRead(SENSOR_PIN);
  n++;
  if (millis() - second >= 1000) {
    second = millis();
    shared.set({sum * 100.0f / (4095.0f * n), n});
    static bool first = true;
    if (first) node.log(SyLevel::Info, "DualCore: first second measured, %lu samples", (unsigned long)n);
    first = false;
    sum = n = 0;
  }
}
