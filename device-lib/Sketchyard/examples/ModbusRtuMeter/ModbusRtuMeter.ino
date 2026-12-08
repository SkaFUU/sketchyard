// Energy meter over Modbus RTU: power and energy to Home Assistant.
// Pins and settings are in the pin table (device → I/O):
//   LEISTUNG  input register 12, float (W), every 1 s
//   ENERGIE   input register 342, float (kWh), every 10 s
//   Both rows: RX ← RO, TX → DI, DE → DE+RE of the RS485 converter (one bus, one converter).
// Register numbers are those of many DIN-rail meters (e.g. SDM120) – check your meter's manual.
#include "sketchyard_config.h"
#include <Sketchyard.h>

Sketchyard node;
bool was = true;

void setup() {
  node.begin();
}

void loop() {
  node.loop();
  // ok() only turns false after 3 failed queries in a row – a single lost frame is normal on RS485
  if (io.LEISTUNG.ok() != was) {
    was = io.LEISTUNG.ok();
    if (was) node.log(SyLevel::Info, "meter answers: %.0f W", io.LEISTUNG.value());
    else node.log(SyLevel::Warn, "meter does not answer (exception %u)", (unsigned)io.LEISTUNG.exception());
  }
}