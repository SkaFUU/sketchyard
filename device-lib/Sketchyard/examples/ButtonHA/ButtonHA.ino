// Push buttons with the standard button events of Home Assistant (HA 2026.12 or newer).
// Usable directly in HA automations: trigger "button pressed" (also double/triple press),
// "button held" (repeated, the interval is set in HA) and "hold released".
// HaButtonEvent handles debouncing, long/short and multi-press by itself.
#include "sketchyard_config.h"
#include <Sketchyard.h>
#include "src/config.h"

Sketchyard node;
HaButtonEvent button1("button1");  // key: part of unique_id and topics
HaButtonEvent button2("button2");

void setup() {
  node.begin();
  pinMode(BUTTON1_PIN, INPUT_PULLUP);
  pinMode(BUTTON2_PIN, INPUT_PULLUP);
  pinMode(LED_PIN, OUTPUT);

  button1.setName("Button 1");
  button1.setLongPressTime(LONG_MS);       // "held" from here on
  button1.setMultiPressWindow(GAP_MS);     // wait this long for the next press

  button2.setName("Button 2");
  button2.setMaxPresses(1);  // no multi-press → "pressed" comes right on release

  node.log(SyLevel::Info, "ButtonHA %s started", FW_VERSION);
}

void loop() {
  node.loop();
  button1.update(digitalRead(BUTTON1_PIN) == LOW);  // pressed = LOW (to GND)
  button2.update(digitalRead(BUTTON2_PIN) == LOW);
  digitalWrite(LED_PIN, button1.isPressed() || button2.isPressed() ? HIGH : LOW);  // feedback on site
}
