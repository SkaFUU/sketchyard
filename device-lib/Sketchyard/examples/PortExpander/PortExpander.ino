// Port expander PCF8574: 8 extra pins over I2C – here an LED and a push button.
// Pins and polarity are in the pin table (device → I/O):
//   EXP     PCF8574 on I2C (address 0x20), INT optional
//   LED     output on EXP.0, LED against VCC (active LOW), a switch in HA
//   BUTTON  push button on EXP.3 to GND (the channel has a weak pull-up)
// The I2C transfers run in node.loop() – io.LED.set() only marks the new level.
#include "sketchyard_config.h"
#include <Sketchyard.h>

Sketchyard node;
bool wasOnline = true;

void setup() {
  node.begin();
}

void loop() {
  node.loop();
  if (io.BUTTON.rose()) {  // toggle right when pressed
    io.LED.toggle();
    node.log(SyLevel::Info, "LED %s (button)", io.LED.isOn() ? "on" : "off");
  }
  if (io.EXP.online() != wasOnline) {  // report bus problems once
    wasOnline = io.EXP.online();
    node.log(wasOnline ? SyLevel::Info : SyLevel::Warn, "PCF8574 %s", wasOnline ? "back online" : "no answer");
  }
}
