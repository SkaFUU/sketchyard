// Text LCD 16x2 with I2C backpack: uptime in line 1, a value from Home Assistant in line 2.
// Pins and settings are in the pin table (device → I/O):
//   LCD   Text LCD (I2C), SDA + SCL, address 0x27, size 16x2
// On ESP/Pico: SDA/SCL through a level shifter (BSS138), backpack at 5 V.
// In Home Assistant: texts "Line 1"/"Line 2" (typing there writes the line) and switch "Backlight".
// Line 2 with a value from HA: block "Values from Home Assistant", name "outside"
// (e.g. sensor.outdoor_temperature). Without the block line 2 shows a counter.
#include "sketchyard_config.h"
#include <Sketchyard.h>

Sketchyard node;
#if SY_HA_VALUES
HaValue outside("outside");  // same name as in the block
#endif
uint32_t lastShow = 0, count = 0;

void setup() {
  node.begin();
}

void loop() {
  node.loop();
  if (millis() - lastShow < 1000) return;  // once per second; only changed characters go to the display
  lastShow = millis();
  uint32_t s = millis() / 1000;
  io.LCD.print(0, "Up %lu:%02lu:%02lu", (unsigned long)(s / 3600), (unsigned long)(s / 60 % 60), (unsigned long)(s % 60));
#if SY_HA_VALUES
  if (outside.valid()) {
    io.LCD.print(1, "Outside %s°C", outside.c_str());
    return;
  }
#endif
  io.LCD.print(1, "Count %lu", (unsigned long)++count);
}