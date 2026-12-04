// Roller shutter / blind in Home Assistant: open, close, stop, position and slat tilt.
// Position from the run time (no end-switch sensor needed), two push buttons on site.
// Mark the device as "protected" in Sketchyard – it moves something.
#include "sketchyard_config.h"
#include <Sketchyard.h>
#include "src/config.h"
#include "src/shutter.h"
#include "src/input.h"

Sketchyard node;
Shutter shutter(UP_PIN, DOWN_PIN, MOTOR_ACTIVE_HIGH, RUN_TIME_MS, TILT_TIME_MS);
Input buttonUp(BUTTON_UP_PIN, 30);
Input buttonDown(BUTTON_DOWN_PIN, 30);
HaCover cover("shutter", true);  // true = with position

void setup() {
  node.begin();
  shutter.begin();
  buttonUp.begin();
  buttonDown.begin();

  cover.setName("Shutter");
  cover.setDeviceClass(shutter.hasSlats() ? "blind" : "shutter");
  cover.onCommand([](HaCover::Command c, HaCover*) {
    if (c == HaCover::CmdOpen) shutter.moveTo(100);
    else if (c == HaCover::CmdClose) shutter.moveTo(0);
    else shutter.stop();  // stop and "stop tilt"
  });
  cover.onPositionCommand([](int16_t p, HaCover* s) {
    shutter.moveTo(p);
    s->setPosition(shutter.position());  // HA shows the real state, not the target right away
  });
  if (shutter.hasSlats()) {
    cover.enableTilt();  // 0 = slats closed … 100 = open
    cover.onTiltCommand([](int16_t t, HaCover* s) {
      shutter.tiltTo(t);
      s->setTilt(shutter.tilt() < 0 ? 50 : shutter.tilt());
    });
  }
  node.log(SyLevel::Info, "ShutterHA %s started – position unknown until the first run to an end", FW_VERSION);
}

void loop() {
  node.loop();
  shutter.update();
  buttonUp.update();
  buttonDown.update();
  // buttons as usual: a short press moves, another press stops
  if (buttonUp.rising()) shutter.direction() ? shutter.stop() : shutter.moveTo(100);
  if (buttonDown.rising()) shutter.direction() ? shutter.stop() : shutter.moveTo(0);

  static uint32_t t = 0;  // report the state to HA (every 0.5 s, only on change)
  if (millis() - t < 500) return;
  t = millis();
  int16_t p = shutter.position();
  int8_t r = shutter.direction();
  cover.setState(r > 0 ? HaCover::Opening : r < 0 ? HaCover::Closing : p < 0 ? HaCover::Stopped : p == 0 ? HaCover::Closed : HaCover::Open);
  if (p >= 0) cover.setPosition(p);
  if (shutter.hasSlats() && shutter.tilt() >= 0) cover.setTilt(shutter.tilt());
}
