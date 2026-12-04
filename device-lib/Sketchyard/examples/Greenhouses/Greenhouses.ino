// Two greenhouses on one board – two devices of their own in Home Assistant ("sub-devices",
// via_device). Each has its temperature, its window drive and its setpoint; the board itself stays
// the main device (status, logs, update).
// Sensors and relays are in the pin table (device → I/O); their HA entities are io.ha.<name>
// and are only assigned to the matching sub-device here.
#include "sketchyard_config.h"
#include <Sketchyard.h>
#include "src/config.h"
#include "src/house.h"

Sketchyard node;

// sub-devices: the ID is formed in setup() from the ID of the main device (unique in HA)
HaDevice northDevice("north", "Greenhouse north");
HaDevice southDevice("south", "Greenhouse south");
HaNumber northSetpoint("north_setpoint");
HaNumber southSetpoint("south_setpoint");

House north{"North", io.NORTH_TEMP, io.NORTH_WINDOW, SETPOINT_START};
House south{"South", io.SOUTH_TEMP, io.SOUTH_WINDOW, SETPOINT_START};

char northId[64], southId[64];

void subDevice(HaDevice& d, char* id, size_t n, const char* part) {
  snprintf(id, n, "%s_%s", node.haDevice().uniqueId(), part);
  d.setUniqueId(id);
  d.setManufacturer("Sketchyard");
  d.setModel("Greenhouse");
  d.setSuggestedArea("Garden");
  d.setViaDevice(node.haDevice());  // "connected via" the board
}

void setpoint(HaNumber& n, const char* name) {
  n.setName(name);
  n.setUnit("°C");
  n.setMin(5);
  n.setMax(40);
  n.setStep(0.5);
  n.setMode(HaNumber::Box);
  n.setRestore(true);
  n.setCurrentState(SETPOINT_START);
}

void setup() {
  node.begin();
  subDevice(northDevice, northId, sizeof(northId), "north");
  subDevice(southDevice, southId, sizeof(southId), "south");

  // assign the entities from the pin table to the sub-device
  io.ha.north_temp.setDevice(northDevice);
  io.ha.north_window.setDevice(northDevice);
  io.ha.south_temp.setDevice(southDevice);
  io.ha.south_window.setDevice(southDevice);

  setpoint(northSetpoint, "Ventilate from");
  setpoint(southSetpoint, "Ventilate from");
  northSetpoint.setDevice(northDevice);
  southSetpoint.setDevice(southDevice);
  northSetpoint.onCommand([](float v, HaNumber* s) {
    north.setpoint = v;
    s->setState(v);
  });
  southSetpoint.onCommand([](float v, HaNumber* s) {
    south.setpoint = v;
    s->setState(v);
  });
}

void loop() {
  node.loop();
  static uint32_t t = 0;
  if (millis() - t < CHECK_S * 1000UL) return;
  t = millis();
  north.check(node);
  south.check(node);
}
