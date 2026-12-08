// Scale with an HX711: load cell → weight in Home Assistant.
// Pins and settings are in the pin table (device → I/O):
//   SCALE   HX711, DOUT + SCK, calibration weight 500 g, unit g
// In Home Assistant: weight, buttons "Tare" and "Calibrate", number "Calibration factor".
// First time: empty scale → Tare, then put 500 g on it → Calibrate. Both are kept.
#include "sketchyard_config.h"
#include <Sketchyard.h>

Sketchyard node;
uint32_t lastLog = 0;

void setup() {
  node.begin();
}

void loop() {
  node.loop();
  if (millis() - lastLog >= 10000) {  // every 10 s into the log
    lastLog = millis();
    if (io.SCALE.ok()) node.log(SyLevel::Info, "weight %.1f g (raw %ld)", io.SCALE.weight(), (long)io.SCALE.raw());
    else node.log(SyLevel::Warn, "HX711: no valid value");
  }
}