// Taster mit den Standard-Tastenereignissen von Home Assistant (ab HA 2026.12).
// In HA-Automationen direkt nutzbar: Auslöser „Taste gedrückt“ (auch Doppel-/Dreifachdruck),
// „Taste gehalten“ (wiederholt, Intervall stellt man in HA ein) und „Halten beendet“.
// Entprellen, lang/kurz und Mehrfachdruck erkennt HaButtonEvent selbst.
#include "sketchyard_config.h"
#include <Sketchyard.h>
#include "src/config.h"

Sketchyard node;
HaButtonEvent taster1("taster1");  // Schlüssel: Teil von unique_id und Topics
HaButtonEvent taster2("taster2");

void setup() {
  node.begin();
  pinMode(TASTER1_PIN, INPUT_PULLUP);
  pinMode(TASTER2_PIN, INPUT_PULLUP);
  pinMode(LED_PIN, OUTPUT);

  taster1.setName("Taster 1");
  taster1.setLongPressTime(LANG_MS);       // ab hier „gehalten“
  taster1.setMultiPressWindow(PAUSE_MS);   // so lange auf den nächsten Druck warten

  taster2.setName("Taster 2");
  taster2.setMaxPresses(1);  // kein Mehrfachdruck → „gedrückt“ kommt sofort beim Loslassen

  node.log(SyLevel::Info, "TasterHA %s gestartet", FW_VERSION);
}

void loop() {
  node.loop();
  taster1.update(digitalRead(TASTER1_PIN) == LOW);  // gedrückt = LOW (gegen GND)
  taster2.update(digitalRead(TASTER2_PIN) == LOW);
  digitalWrite(LED_PIN, taster1.isPressed() || taster2.isPressed() ? HIGH : LOW);  // Rückmeldung vor Ort
}
