// Level of a tank via an analog sensor – with two-point calibration from Home Assistant.
// LEVEL is in the pin table (device → I/O) as "analog" with a filter, a sensor (%) in HA.
// Calibrate: tank empty → press "Now empty" in HA, tank full → "Now full". Both raw values are
// then numbers in HA (configuration) and survive every restart.
#include "sketchyard_config.h"
#include <Sketchyard.h>
#include "src/config.h"

Sketchyard node;
HaNumber rawEmpty("raw_empty");
HaNumber rawFull("raw_full");
HaButton nowEmpty("now_empty");
HaButton nowFull("now_full");
HaSensor raw("raw");

float empty = RAW_EMPTY, full = RAW_FULL;

// raw value → 0–100 % (equal values = invalid, then the old scaling stays)
void rescale() {
  if (full != empty) io.LEVEL.setScale(empty, full, 0, 100);
}

// average of 32 readings directly at the pin – calmer than a single raw value
int rawAverage() {
  long s = 0;
  for (int i = 0; i < 32; i++) s += analogRead(LEVEL);  // LEVEL = GPIO number
  return (int)(s / 32);
}

void setup() {
  node.begin();

  HaNumber* const numbers[] = {&rawEmpty, &rawFull};
  for (HaNumber* n : numbers) {
    n->setMin(0);
    n->setMax(SyAnalog::RAW_MAX);
    n->setStep(1);
    n->setMode(HaNumber::Box);
    n->setEntityCategory(HaEntity::Config);
    n->setRestore(true);  // fetch the calibration from the broker after a restart
  }
  rawEmpty.setName("Raw value empty");
  rawFull.setName("Raw value full");
  rawEmpty.setCurrentState(empty);
  rawFull.setCurrentState(full);
  rawEmpty.onCommand([](float v, HaNumber* s) {
    empty = v;
    rescale();
    s->setState(v);
  });
  rawFull.onCommand([](float v, HaNumber* s) {
    full = v;
    rescale();
    s->setState(v);
  });

  nowEmpty.setName("Now empty");
  nowFull.setName("Now full");
  nowEmpty.setEntityCategory(HaEntity::Config);
  nowFull.setEntityCategory(HaEntity::Config);
  nowEmpty.onCommand([](HaButton*) {
    empty = rawAverage();
    rawEmpty.setState(empty);  // visible and stored in HA
    rescale();
    node.log(SyLevel::Info, "Calibrated: empty = %d", (int)empty);
  });
  nowFull.onCommand([](HaButton*) {
    full = rawAverage();
    rawFull.setState(full);
    rescale();
    node.log(SyLevel::Info, "Calibrated: full = %d", (int)full);
  });

  raw.setName("Raw value");
  raw.setEntityCategory(HaEntity::Diagnostic);
  raw.setStateClass("measurement");
  raw.setPrecision(0);

  rescale();
}

void loop() {
  node.loop();
  static uint32_t t = 0;
  if (millis() - t >= 10000) {
    t = millis();
    raw.setValue(io.LEVEL.raw());
    if (io.LEVEL.value() > 100 + WARN_ABOVE) node.log(SyLevel::Warn, "Level %.0f %% – above \"full\", calibrate again?", io.LEVEL.value());
  }
}
