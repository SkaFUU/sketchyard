// Relay as a switch in Home Assistant – and switchable on site with a push button.
// Pins, polarity and start behaviour are in the pin table (device → I/O):
//   RELAY   relay, a switch in HA, after start "last value from HA"
//   BUTTON  push button to GND (internal pull-up)
// The button works without network too; HA sees every change right away.
#include "sketchyard_config.h"
#include <Sketchyard.h>

Sketchyard node;

void setup() {
  node.begin();  // first sets the idle level of the relay, then network and HA
}

void loop() {
  node.loop();
  if (io.BUTTON.rose()) {  // toggle right when pressed
    io.RELAY.toggle();
    node.log(SyLevel::Info, "Relay %s (button)", io.RELAY.isOn() ? "on" : "off");
  }
}
