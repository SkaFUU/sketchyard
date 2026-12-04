// Parameters from Home Assistant – kept across restarts.
// Setpoint, hysteresis and mode are set in HA. After a restart the device fetches the last set
// values from the broker; until they have arrived the output stays off (safe state).
// Without network the controller works with the start values from config.h after 60 s.
#include "sketchyard_config.h"
#include <Sketchyard.h>
#include "src/config.h"
#include "src/controller.h"

Sketchyard node;
Controller controller;

HaNumber setpoint("setpoint");
HaNumber hysteresis("hysteresis");
HaSelect mode("mode");
HaSensor actual("actual");
HaBinarySensor heating("heating");

void setup() {
  node.begin();
  controller.begin();

  setpoint.setName("Setpoint");
  setpoint.setUnit("°C");
  setpoint.setMin(5);
  setpoint.setMax(30);
  setpoint.setStep(0.5);
  setpoint.setMode(HaNumber::Box);
  setpoint.setEntityCategory(HaEntity::Config);
  setpoint.setRestore(true);                  // fetch from the broker after a restart
  setpoint.setCurrentState(START_SETPOINT);   // only the start value, if nothing is stored there
  setpoint.onCommand([](float v, HaNumber*) { controller.setpoint = v; });

  hysteresis.setName("Hysteresis");
  hysteresis.setUnit("K");
  hysteresis.setMin(0.2);
  hysteresis.setMax(5);
  hysteresis.setStep(0.1);
  hysteresis.setMode(HaNumber::Box);
  hysteresis.setEntityCategory(HaEntity::Config);
  hysteresis.setRestore(true);
  hysteresis.setCurrentState(START_HYSTERESIS);
  hysteresis.onCommand([](float v, HaNumber*) { controller.hysteresis = v; });

  mode.setName("Mode");
  mode.setOptions("Off;Auto;Manual on");  // index 0, 1, 2 = Controller::Mode
  mode.setRestore(true);
  mode.setCurrentState(START_MODE);
  mode.onCommand([](int8_t i, HaSelect*) { controller.mode = (Controller::Mode)i; });

  actual.setName("Temperature");
  actual.setDeviceClass("temperature");
  actual.setUnit("°C");
  actual.setStateClass("measurement");
  actual.setPrecision(1);

  heating.setName("Heating");
  heating.setDeviceClass("heat");

  node.log(SyLevel::Info, "ParametersHA %s started", FW_VERSION);
}

void loop() {
  node.loop();
  controller.update(node.mqttConnected());

  static uint32_t t = 0;  // report the values every 5 s
  if (millis() - t < 5000) return;
  t = millis();
  actual.setValue(controller.actual());
  heating.setState(controller.output());
}
