// Zwei Gewächshäuser an einem Board – in Home Assistant als zwei eigene Geräte („Unter-Geräte“,
// via_device). Jedes hat seine Temperatur, seinen Fensterantrieb und seinen Sollwert; das Board
// selbst bleibt das Hauptgerät (Status, Logs, Update).
// Fühler und Relais stehen in der Pin-Tabelle (Gerät → E/A); ihre HA-Entitäten heißen io.ha.<name>
// und werden hier nur noch dem passenden Unter-Gerät zugeordnet.
#include "sketchyard_config.h"
#include <Sketchyard.h>
#include "src/config.h"
#include "src/haus.h"

Sketchyard node;

// Unter-Geräte: Kennung wird in setup() aus der Kennung des Hauptgeräts gebildet (eindeutig in HA)
HaDevice nordGeraet("nord", "Gewächshaus Nord");
HaDevice suedGeraet("sued", "Gewächshaus Süd");
HaNumber nordSoll("nord_soll");
HaNumber suedSoll("sued_soll");

Haus nord{"Nord", io.NORD_TEMP, io.NORD_FENSTER, SOLL_START};
Haus sued{"Süd", io.SUED_TEMP, io.SUED_FENSTER, SOLL_START};

char nordId[64], suedId[64];

void unterGeraet(HaDevice& d, char* id, size_t n, const char* teil) {
  snprintf(id, n, "%s_%s", node.haDevice().uniqueId(), teil);
  d.setUniqueId(id);
  d.setManufacturer("Sketchyard");
  d.setModel("Gewächshaus");
  d.setSuggestedArea("Garten");
  d.setViaDevice(node.haDevice());  // „verbunden über“ das Board
}

void sollwert(HaNumber& n, const char* name) {
  n.setName(name);
  n.setUnit("°C");
  n.setMin(5);
  n.setMax(40);
  n.setStep(0.5);
  n.setMode(HaNumber::Box);
  n.setRestore(true);
  n.setCurrentState(SOLL_START);
}

void setup() {
  node.begin();
  unterGeraet(nordGeraet, nordId, sizeof(nordId), "nord");
  unterGeraet(suedGeraet, suedId, sizeof(suedId), "sued");

  // Entitäten aus der Pin-Tabelle dem Unter-Gerät zuordnen
  io.ha.nord_temp.setDevice(nordGeraet);
  io.ha.nord_fenster.setDevice(nordGeraet);
  io.ha.sued_temp.setDevice(suedGeraet);
  io.ha.sued_fenster.setDevice(suedGeraet);

  sollwert(nordSoll, "Lüften ab");
  sollwert(suedSoll, "Lüften ab");
  nordSoll.setDevice(nordGeraet);
  suedSoll.setDevice(suedGeraet);
  nordSoll.onCommand([](float v, HaNumber* s) {
    nord.soll = v;
    s->setState(v);
  });
  suedSoll.onCommand([](float v, HaNumber* s) {
    sued.soll = v;
    s->setState(v);
  });
}

void loop() {
  node.loop();
  static uint32_t t = 0;
  if (millis() - t < PRUEF_S * 1000UL) return;
  t = millis();
  nord.pruefen(node);
  sued.pruefen(node);
}
