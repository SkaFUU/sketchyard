// Skeleton in a professional structure: slim main file, the work lives in modules under src/.
// Each module is a functional unit (like a function block in a PLC) with begin() and update().
// loop() never waits – timing via millis() or plc::TON/TOF/TP.
// Network, OTA, status and logs: tab "Blocks" (Sketchyard device library).
#include "sketchyard_config.h"
#include <Sketchyard.h>
#include "src/config.h"
#include "src/blinker.h"
#include "src/input.h"

Sketchyard node;
Blinker blinker(LED_PIN, BLINK_MS);
Input button(BUTTON_PIN, DEBOUNCE_MS);

void setup() {
  node.begin();  // network, OTA window, safe mode – then your own code
  blinker.begin();
  button.begin();
  node.log(SyLevel::Info, "Skeleton %s started", FW_VERSION);
}

void loop() {
  node.loop();  // first: network, OTA, status, watchdog
  blinker.update();
  button.update();
  if (button.rising()) node.log(SyLevel::Info, "Button pressed");
  if (button.falling()) node.log(SyLevel::Info, "Button released");
}
