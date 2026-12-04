// Dimmable light (LED strip via MOSFET) – a light with brightness in Home Assistant,
// on site with a push button like a staircase dimmer:
//   short press   on/off (with the last brightness)
//   double        full brightness
//   hold          brighter or darker, the next hold the other way round
// LIGHT (PWM, a light in HA) and BUTTON are in the pin table (device → I/O).
#include "sketchyard_config.h"
#include <Sketchyard.h>
#include "src/config.h"

Sketchyard node;
bool brighter = true;  // direction of the next hold
bool dimming = false;  // dimming right now

void setup() {
  node.begin();
}

void loop() {
  node.loop();

  if (io.BUTTON.clicked()) io.LIGHT.toggle();
  if (io.BUTTON.doubleClicked()) io.LIGHT.set(100);

  if (io.BUTTON.longPressed()) {  // hold begins
    dimming = true;
    if (!io.LIGHT.isOn()) {
      io.LIGHT.set(MIN_PCT);  // off → dim up from the bottom
      brighter = true;
    }
  }
  static uint32_t t = 0;
  if (dimming && io.BUTTON.isLong() && millis() - t >= STEP_MS) {
    t = millis();
    float v = io.LIGHT.value() + (brighter ? STEP_PCT : -STEP_PCT);
    io.LIGHT.set(constrain(v, (float)MIN_PCT, 100.0f));  // reports the brightness to HA itself
  }
  if (dimming && io.BUTTON.fell()) {  // released → the other way round next time
    dimming = false;
    brighter = !brighter;
    node.log(SyLevel::Info, "Light at %d %%", (int)io.LIGHT.value());
  }
}
