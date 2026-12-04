// All features: one Home Assistant entity of every type (block ha).
// No real hardware needed: values are simulated, commands from HA show up in the log.
#include "sketchyard_config.h"
#include <Sketchyard.h>

Sketchyard node;

HaSensor temperature("temperature");
HaSensor text("text");
HaBinarySensor contact("contact");
HaSwitch relay("relay");
HaButton button("button");
HaNumber setpoint("setpoint");
HaSelect mode("mode");
HaText note("note");
HaLight light("light", HaLight::Brightness | HaLight::ColorTemp | HaLight::Rgb);
HaCover shutter("shutter", true);
HaFan fan("fan", HaFan::Speed | HaFan::Oscillation);
HaClimate heating("heating");
HaLock doorLock("lock", true);
HaScene scene("scene");
HaEvent event("event");
HaButtonEvent wallButton("wall_button");  // HA trigger "button pressed/held" (HA 2026.12 or newer)
HaDeviceTrigger deviceTrigger("trigger", "button_short_press", "button_1");
HaTagScanner reader("reader");

int16_t shutterPos = 0, shutterTarget = 0;

void setup() {
  node.begin();

  temperature.setName("Temperature");
  temperature.setDeviceClass("temperature");
  temperature.setUnit("°C");
  temperature.setStateClass("measurement");
  temperature.setPrecision(1);
  temperature.setForceInterval(300);  // send at least every 5 min

  text.setName("Status text");
  text.setIcon("mdi:text");
  text.setJsonAttributes("{\"source\":\"demo\"}");

  contact.setName("Contact");
  contact.setDeviceClass("door");

  relay.setName("Relay");
  relay.setRestore(true);  // after a restart fetch the last state from the broker
  relay.onCommand([](bool on, HaSwitch*) { node.log(SyLevel::Info, "Relay %s", on ? "on" : "off"); });

  button.setName("Button");
  button.onCommand([](HaButton*) { node.log(SyLevel::Info, "Button pressed"); });

  setpoint.setName("Setpoint");
  setpoint.setUnit("°C");
  setpoint.setMin(5);
  setpoint.setMax(30);
  setpoint.setStep(0.5);
  setpoint.setMode(HaNumber::Box);
  setpoint.setEntityCategory(HaEntity::Config);
  setpoint.setRestore(true);
  setpoint.onCommand([](float v, HaNumber*) { node.log(SyLevel::Info, "Setpoint %.1f", v); });

  mode.setName("Mode");
  mode.setOptions("Off;Heat;Cool");
  mode.setRestore(true);
  mode.setCurrentState(0);  // start value if nothing is stored
  mode.onCommand([](int8_t i, HaSelect*) { node.log(SyLevel::Info, "Mode %d", i); });

  note.setName("Note");
  note.setMaxLength(40);
  note.setRestore(true);

  light.setName("Light");
  light.setCurrentState(false);  // report a start value (otherwise HA shows "unknown")
  light.onStateCommand([](bool on, HaLight*) { node.log(SyLevel::Info, "Light %s", on ? "on" : "off"); });

  shutter.setName("Shutter");
  shutter.setDeviceClass("shutter");
  shutter.onCommand([](HaCover::Command c, HaCover*) { shutterTarget = c == HaCover::CmdOpen ? 100 : c == HaCover::CmdClose ? 0 : shutterPos; });
  shutter.onPositionCommand([](int16_t p, HaCover* s) {
    shutterTarget = p;
    s->setPosition(shutterPos);  // the simulation reports the position itself
  });
  shutter.setCurrentState(HaCover::Closed);
  shutter.setCurrentPosition(0);
  shutter.enableTilt();  // slat tilt 0…100
  shutter.onTiltCommand([](int16_t t, HaCover*) { node.log(SyLevel::Info, "Tilt %d", t); });
  shutter.setCurrentTilt(50);

  fan.setName("Fan");
  fan.setSpeedRangeMax(3);
  fan.setCurrentState(false);

  heating.setName("Heating");
  heating.setModes("off;heat;auto");
  heating.setMinTemp(10);
  heating.setMaxTemp(28);
  heating.setTempStep(0.5);
  heating.setMode("heat");
  heating.setTargetTemperature(21);

  doorLock.setName("Lock");
  doorLock.onCommand([](HaLock::Command c, HaLock* s) { s->setState(c == HaLock::CmdLock ? HaLock::Locked : c == HaLock::CmdOpen ? HaLock::Open : HaLock::Unlocked); });
  doorLock.setCurrentState(HaLock::Locked);

  scene.setName("Scene evening");
  scene.onCommand([](HaScene*) { node.log(SyLevel::Info, "Scene evening"); });

  event.setName("Event");
  event.setEventTypes("short;long");

  wallButton.setName("Wall button");  // real button: in loop() wallButton.update(digitalRead(PIN) == LOW)

  reader.setName("Reader");
}

void loop() {
  node.loop();
  // simulated wall button: every minute a double press at second 10, held for one second at second 30
  uint32_t s = millis() % 60000;
  wallButton.update((s >= 10000 && s < 10150) || (s >= 10300 && s < 10450) || (s >= 30000 && s < 31000));
  static uint32_t t = 0;
  if (millis() - t < 2000) return;
  t = millis();
  // simulation: temperature varies, contact changes, shutter moves to its target
  float temp = 20.0f + (millis() / 1000 % 60) / 10.0f;
  temperature.setValue(temp);
  heating.setCurrentTemperature(temp);
  heating.setAction(temp < heating.getTargetTemperature() ? "heating" : "idle");
  contact.setState((millis() / 30000) % 2);
  text.setValue(node.online() ? "running" : "offline");
  if (shutterPos != shutterTarget) {
    shutterPos += shutterTarget > shutterPos ? 10 : -10;
    if (abs(shutterPos - shutterTarget) < 10) shutterPos = shutterTarget;
    shutter.setPosition(shutterPos);
    shutter.setState(shutterPos == shutterTarget ? (shutterPos == 0 ? HaCover::Closed : HaCover::Open) : (shutterTarget > shutterPos ? HaCover::Opening : HaCover::Closing));
  }
  if ((millis() / 2000) % 60 == 0) {
    event.trigger("short");
    deviceTrigger.trigger();
  }
}
