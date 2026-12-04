// Pulse counter S0 → Home Assistant energy dashboard.
// Counts the pulses of a sub-meter and reports energy (kWh) and power (W).
// The counter S0 is in the pin table (device → I/O) as "pulse" with "keep counter value":
// the value survives restart, OTA update and power loss (saved to flash every 10 min).
#include "sketchyard_config.h"
#include <Sketchyard.h>
#include "src/config.h"

Sketchyard node;
float pulsesPerKWh = PULSES_PER_KWH;

HaSensor energy("energy");
HaSensor power("power");
HaNumber pulses("pulses_per_kwh");

void setup() {
  node.begin();

  energy.setName("Energy");
  energy.setDeviceClass("energy");
  energy.setStateClass("total_increasing");  // this is what the energy dashboard accepts
  energy.setUnit("kWh");
  energy.setPrecision(3);

  power.setName("Power");
  power.setDeviceClass("power");
  power.setStateClass("measurement");
  power.setUnit("W");
  power.setPrecision(0);

  pulses.setName("Pulses per kWh");
  pulses.setMin(1);
  pulses.setMax(10000);
  pulses.setStep(1);
  pulses.setMode(HaNumber::Box);
  pulses.setEntityCategory(HaEntity::Config);
  pulses.setRestore(true);
  pulses.setCurrentState(PULSES_PER_KWH);
  pulses.onCommand([](float v, HaNumber*) {
    if (v >= 1) pulsesPerKWh = v;
  });

  static const char* const from[] = {"new", "from RAM (restart)", "from flash"};
  node.log(SyLevel::Info, "PulseCounter: %lu pulses, value %s", (unsigned long)io.S0.count(), from[io.S0.restoredFrom()]);
}

void loop() {
  node.loop();
  static uint32_t t = 0;
  if (millis() - t < REPORT_S * 1000UL) return;
  t = millis();
  energy.setValue(io.S0.count() / pulsesPerKWh);
  power.setValue(io.S0.perHour() * 1000 / pulsesPerKWh);  // pulses/h ÷ pulses/kWh = kW
}
