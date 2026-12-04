// Step sequence in PLC style: irrigation with a pump and two valves.
// Start/stop with push buttons on site or from Home Assistant, run times adjustable in HA,
// active step and remaining time as display. The sequence itself is in src/irrigation.*
#include "sketchyard_config.h"
#include <Sketchyard.h>
#include "src/config.h"
#include "src/irrigation.h"
#include "src/input.h"

Sketchyard node;
Irrigation sequence;
Input buttonStart(START_PIN, 30);
Input buttonStop(STOP_PIN, 30);
bool startHa = false, stopHa = false;  // requests from HA, valid for one pass

HaButton start("start");
HaButton stopButton("stop");
HaSensor step("step");
HaSensor remaining("remaining");
HaNumber time1("time1");
HaNumber time2("time2");

static void minutes(HaNumber& n, const char* name, float start) {
  n.setName(name);
  n.setUnit("min");
  n.setMin(0);
  n.setMax(120);
  n.setStep(1);
  n.setMode(HaNumber::Box);
  n.setEntityCategory(HaEntity::Config);
  n.setRestore(true);
  n.setCurrentState(start);
}

void setup() {
  node.begin();
  sequence.begin();
  buttonStart.begin();
  buttonStop.begin();

  start.setName("Start");
  start.onCommand([](HaButton*) { startHa = true; });
  stopButton.setName("Stop");
  stopButton.onCommand([](HaButton*) { stopHa = true; });

  step.setName("Step");
  step.setIcon("mdi:format-list-numbered");
  remaining.setName("Step time remaining");
  remaining.setDeviceClass("duration");
  remaining.setUnit("s");

  minutes(time1, "Run time circuit 1", CIRCUIT1_MIN);
  time1.onCommand([](float v, HaNumber*) { sequence.time1Ms = (uint32_t)(v * 60000); });
  minutes(time2, "Run time circuit 2", CIRCUIT2_MIN);
  time2.onCommand([](float v, HaNumber*) { sequence.time2Ms = (uint32_t)(v * 60000); });

  node.log(SyLevel::Info, "StepSequence %s started", FW_VERSION);
}

void loop() {
  node.loop();
  buttonStart.update();
  buttonStop.update();
  Irrigation::Step before = sequence.step();
  // start command as a level – the sequence forms the edge itself (R_TRIG)
  sequence.update(buttonStart.is() || startHa, buttonStop.is() || stopHa);
  startHa = stopHa = false;

  if (sequence.step() != before) node.log(SyLevel::Info, "Step: %s", sequence.text());
  static uint32_t t = 0;
  if (millis() - t < 1000 && sequence.step() == before) return;
  t = millis();
  step.setValue(sequence.text());
  remaining.setValue((unsigned long)sequence.remainingS());
}
