// Dimmbares Licht (LED-Streifen über MOSFET) – in Home Assistant als Licht mit Helligkeit,
// vor Ort mit einem Taster wie ein Treppenhaus-Dimmer:
//   kurz drücken   an/aus (mit der letzten Helligkeit)
//   doppelt        volle Helligkeit
//   halten         heller bzw. dunkler, beim nächsten Halten andersherum
// LICHT (PWM, in HA als Licht) und TASTER stehen in der Pin-Tabelle (Gerät → E/A).
#include "sketchyard_config.h"
#include <Sketchyard.h>
#include "src/config.h"

Sketchyard node;
bool heller = true;     // Richtung beim nächsten Halten
bool gedimmt = false;   // gerade wird gedimmt

void setup() {
  node.begin();
}

void loop() {
  node.loop();

  if (io.TASTER.clicked()) io.LICHT.toggle();
  if (io.TASTER.doubleClicked()) io.LICHT.set(100);

  if (io.TASTER.longPressed()) {  // Halten beginnt
    gedimmt = true;
    if (!io.LICHT.isOn()) {
      io.LICHT.set(MIN_PCT);  // aus → von unten hochdimmen
      heller = true;
    }
  }
  static uint32_t t = 0;
  if (gedimmt && io.TASTER.isLong() && millis() - t >= SCHRITT_MS) {
    t = millis();
    float v = io.LICHT.value() + (heller ? SCHRITT_PCT : -SCHRITT_PCT);
    io.LICHT.set(constrain(v, (float)MIN_PCT, 100.0f));  // meldet die Helligkeit selbst an HA
  }
  if (gedimmt && io.TASTER.fell()) {  // losgelassen → nächstes Mal andersherum
    gedimmt = false;
    heller = !heller;
    node.log(SyLevel::Info, "Licht auf %d %%", (int)io.LICHT.value());
  }
}
