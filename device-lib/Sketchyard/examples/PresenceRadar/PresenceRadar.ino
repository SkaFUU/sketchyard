// Presence with an HLK-LD2410C radar: notices people even when they sit still.
// Pins and settings are in the pin table (device → I/O):
//   RADAR  LD2410C, RX ← radar TX, TX → radar RX, OUT (optional), VCC 5 V
//   LED    on while someone is there
// In Home Assistant: presence, Moving, Still, both distances in cm, Hold time and Max. gate
// (both are stored in the radar itself).
#include "sketchyard_config.h"
#include <Sketchyard.h>

Sketchyard node;
bool was = false;

void setup() {
  node.begin();
}

void loop() {
  node.loop();
  bool now = io.RADAR.present();
  io.LED.set(now);
  if (now != was) {  // log arrivals and departures
    was = now;
    if (now) node.log(SyLevel::Info, "someone there, %u cm", (unsigned)io.RADAR.detectCm());
    else node.log(SyLevel::Info, "room empty");
  }
}