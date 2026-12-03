// Relais als Schalter in Home Assistant – und vor Ort mit einem Taster umschaltbar.
// Nach einem Neustart holt das Gerät den letzten Zustand vom Broker (setRestore), bis dahin
// gilt der Startwert aus config.h. Ohne Netzwerk geht der Taster trotzdem.
#include "sketchyard_config.h"
#include <Sketchyard.h>
#include "src/config.h"
#include "src/ausgang.h"
#include "src/eingang.h"

Sketchyard node;
Ausgang relais(RELAIS_PIN, RELAIS_AKTIV_HIGH);
Eingang taster(TASTER_PIN, 30);
HaSwitch schalter("relais");  // Schlüssel: Teil von unique_id und Topics – später nicht mehr ändern

void setup() {
  node.begin();
  relais.begin(RELAIS_START);

  schalter.setName("Relais");
  schalter.setIcon("mdi:power-socket-eu");
  schalter.setRestore(true);                 // nach Neustart letzten Zustand vom Broker holen
  schalter.setCurrentState(RELAIS_START);    // Startwert, falls dort noch nichts liegt
  schalter.onCommand([](bool ein, HaSwitch*) {
    relais.setze(ein);  // Befehl aus HA (oder wiederhergestellt) → Ausgang
    node.log(SyLevel::Info, "Relais %s (HA)", ein ? "ein" : "aus");
  });

  taster.begin();
  node.log(SyLevel::Info, "RelaisHA %s gestartet", FW_VERSION);
}

void loop() {
  node.loop();
  taster.update();
  if (taster.steigend()) {
    relais.setze(!relais.ist());
    schalter.setState(relais.ist());  // Zustand an HA melden
    node.log(SyLevel::Info, "Relais %s (Taster)", relais.ist() ? "ein" : "aus");
  }
}
