// Relais als Schalter in Home Assistant – und vor Ort mit einem Taster umschaltbar.
// Pins, Polarität und Startverhalten stehen in der Pin-Tabelle (Gerät → E/A):
//   RELAIS  Relais, in HA als Schalter, nach dem Start „letzter Wert aus HA“
//   TASTER  Taster gegen GND (interner Pull-up)
// Ohne Netzwerk geht der Taster trotzdem; HA sieht jede Änderung sofort.
#include "sketchyard_config.h"
#include <Sketchyard.h>

Sketchyard node;

void setup() {
  node.begin();  // setzt zuerst den Ruhepegel des Relais, dann Netzwerk und HA
}

void loop() {
  node.loop();
  if (io.TASTER.rose()) {  // beim Drücken sofort umschalten
    io.RELAIS.toggle();
    node.log(SyLevel::Info, "Relais %s (Taster)", io.RELAIS.isOn() ? "ein" : "aus");
  }
}
