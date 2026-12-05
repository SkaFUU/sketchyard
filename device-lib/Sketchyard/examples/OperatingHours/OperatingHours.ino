// Operating hours counter with service reminder (persist variables).
// Counts how long a machine runs (input RUNNING, e.g. a contact of the motor contactor) and how
// often it was started. Both values survive restart, power loss and OTA update: they are
// Persist<...> variables. Changes are saved to flash together, at most once per interval
// (block settings, default 60 s), and always before a planned restart or OTA update.
#include "sketchyard_config.h"
#include <Sketchyard.h>
#include "src/config.h"

Sketchyard node;

// key (first argument) = name in flash: never change it, otherwise the value starts again
Persist<uint32_t> runMinutes("op_minutes", 0);
Persist<uint32_t> starts("op_starts", 0);
struct Service {
  uint32_t dueMinutes;  // next service at this operating time
  uint16_t done;        // services done so far
};
Persist<Service> service("op_service", {SERVICE_EVERY_H * 60UL, 0});

HaSensor hours("hours");
HaSensor startCount("starts");
HaSensor serviceIn("service_in");
HaBinarySensor serviceDue("service_due");
HaButton serviceDone("service_done");

uint32_t runMs = 0;  // running time of the current minute (RAM only)

void report() {
  hours.setValue(runMinutes / 60.0f);
  startCount.setValue((unsigned long)starts);
  long left = (long)service->dueMinutes - (long)(uint32_t)runMinutes;
  serviceIn.setValue(left / 60.0f);
  serviceDue.setState(left <= 0);
}

void setup() {
  node.begin();

  hours.setName("Operating hours");
  hours.setIcon("mdi:timer-outline");
  hours.setUnit("h");
  hours.setStateClass("total_increasing");
  hours.setPrecision(1);
  startCount.setName("Starts");
  startCount.setIcon("mdi:counter");
  startCount.setStateClass("total_increasing");
  serviceIn.setName("Service in");
  serviceIn.setIcon("mdi:wrench-clock");
  serviceIn.setUnit("h");
  serviceIn.setPrecision(0);
  serviceDue.setName("Service due");
  serviceDue.setDeviceClass("problem");
  serviceDone.setName("Service done");
  serviceDone.setIcon("mdi:check-circle-outline");
  serviceDone.onCommand([](HaButton*) {
    service->dueMinutes = runMinutes + SERVICE_EVERY_H * 60UL;
    service->done++;
    node.log(SyLevel::Info, "Service %u done at %lu h", service->done, (unsigned long)(runMinutes / 60));
    report();
  });

  static const char* const from[] = {"new", "from flash", "invalid - start value"};
  node.log(SyLevel::Info, "OperatingHours: %lu min, %lu starts (%s)", (unsigned long)runMinutes, (unsigned long)starts, from[(int)runMinutes.from()]);
  report();
}

void loop() {
  node.loop();
  static uint32_t last = millis();
  uint32_t now = millis();
  if (io.RUNNING.rose()) {
    starts++;
    report();
  }
  if (io.RUNNING.isOn()) runMs += now - last;
  last = now;
  if (runMs >= 60000UL) {  // whole minutes to flash: at most one change per minute
    runMs -= 60000UL;
    runMinutes++;
    report();
  }
}
