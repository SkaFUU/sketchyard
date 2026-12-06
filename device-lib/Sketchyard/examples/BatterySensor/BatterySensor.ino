// Battery sensor with deep sleep (block "sleep").
// Every wake-up is a fresh start: setup() runs again. The sketch measures the battery once,
// reports it and calls node.sleepWhenDone() – the device sleeps as soon as everything is sent
// and the retained commands from Home Assistant are through.
#include "sketchyard_config.h"
#include <Sketchyard.h>
#include "src/config.h"

Sketchyard node;

HaSensor battery("battery");
HaSensor wakeReason("wake_reason");
HaSensor wakeCount("wake_count");

float readBatteryV() {
#if defined(ESP8266)
  uint32_t mv = (uint32_t)analogRead(BAT_PIN) * BAT_ADC_FULL_MV / 1023;
#else
  uint32_t sum = 0;
  for (int i = 0; i < 8; i++) sum += analogReadMilliVolts(BAT_PIN);
  uint32_t mv = sum / 8;
#endif
  return mv * BAT_FACTOR / 1000.0f;
}

const char* reasonText(SyWake w) {
  switch (w) {
    case SyWake::Timer: return "timer";
    case SyWake::Pin: return "pin";
    default: return "start";
  }
}

void setup() {
  node.begin();

  battery.setName("Battery");
  battery.setDeviceClass("voltage");
  battery.setStateClass("measurement");
  battery.setUnit("V");
  battery.setPrecision(2);
  wakeReason.setName("Wake reason");
  wakeReason.setIcon("mdi:alarm");
  wakeCount.setName("Wake-ups");
  wakeCount.setIcon("mdi:counter");
  wakeCount.setStateClass("total_increasing");
}

void loop() {
  node.loop();
  static bool done = false;
  if (done) return;
  done = true;

  float v = readBatteryV();
  battery.setValue(v);
  wakeReason.setValue(reasonText(node.wakeReason()));
  wakeCount.setValue((unsigned long)node.wakeCount());
  node.log(SyLevel::Info, "Battery %.2f V, wake-up %lu (%s)", v, (unsigned long)node.wakeCount(), reasonText(node.wakeReason()));

  node.sleepWhenDone();  // sleep as soon as values, log and HA commands are through
}
