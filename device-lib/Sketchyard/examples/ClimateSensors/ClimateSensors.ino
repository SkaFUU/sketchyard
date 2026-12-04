// Climate sensors and basement ventilation.
// All sensors are in the pin table (device → I/O) and show up in Home Assistant by themselves:
//   FLOW, RETURN   DS18B20 on one 1-Wire pin (sensor 0 and 1)
//   BASEMENT       SHT3x on the I2C bus (temperature, humidity)
//   ROOM           BME280 on the same I2C bus (temperature, humidity, pressure)
//   OUTDOOR        DHT22 (temperature, humidity)
//   FAN            relay for the basement fan, a switch in HA
// If a sensor is missing, HA shows "unavailable" – the rest keeps running.
//
// Ventilating only helps if outside there is absolutely less water in the air than in the
// basement (otherwise the basement gets damper). So the automatic compares the absolute humidity
// in g/m³.
#include "sketchyard_config.h"
#include <Sketchyard.h>
#include "src/config.h"
#include "src/humidity.h"

Sketchyard node;
HaSwitch automatic("automatic");
HaSensor diffAbs("humidity_diff");
bool autoOn = true;

void setup() {
  node.begin();

  automatic.setName("Ventilation automatic");
  automatic.setIcon("mdi:fan-auto");
  automatic.setRestore(true);
  automatic.setCurrentState(true);
  automatic.onCommand([](bool on, HaSwitch* s) {
    autoOn = on;
    s->setState(on);
  });

  diffAbs.setName("Humidity basement − outdoor");
  diffAbs.setUnit("g/m³");
  diffAbs.setStateClass("measurement");
  diffAbs.setPrecision(1);
}

void loop() {
  node.loop();

  static uint32_t t = 0;
  if (millis() - t < CHECK_S * 1000UL) return;
  t = millis();

  // flow/return: temperature spread to the log (only to show how to use values in the code)
  if (io.FLOW.ok() && io.RETURN.ok())
    node.log(SyLevel::Debug, "Spread %.1f K", io.FLOW.temperature() - io.RETURN.temperature());

  if (!io.BASEMENT.ok() || !io.OUTDOOR.ok()) {
    if (autoOn && io.FAN.isOn()) {
      io.FAN.off();  // no ventilation without readings
      node.log(SyLevel::Warn, "Fan off: sensor basement/outdoor missing");
    }
    return;
  }
  float inside = absHumidity(io.BASEMENT.temperature(), io.BASEMENT.humidity());
  float outside = absHumidity(io.OUTDOOR.temperature(), io.OUTDOOR.humidity());
  float d = inside - outside;
  diffAbs.setValue(d);
  if (!autoOn) return;  // automatic off: fan only by hand (HA)

  bool want = io.FAN.isOn();
  if (d >= DIFF_ON && io.BASEMENT.humidity() >= BASEMENT_MIN_RH && io.OUTDOOR.temperature() >= OUTDOOR_MIN_C) want = true;
  if (d <= DIFF_OFF || io.OUTDOOR.temperature() < OUTDOOR_MIN_C - 1) want = false;
  if (want != io.FAN.isOn()) {
    io.FAN.set(want);  // reports the new state to HA itself
    node.log(SyLevel::Info, "Fan %s (basement %.1f g/m³, outdoor %.1f g/m³)", want ? "on" : "off", inside, outside);
  }
}
