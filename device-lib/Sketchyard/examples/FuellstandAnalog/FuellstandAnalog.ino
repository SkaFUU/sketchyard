// Füllstand eines Tanks über einen Analogsensor – mit Zwei-Punkt-Kalibrierung aus Home Assistant.
// FUELLSTAND steht in der Pin-Tabelle (Gerät → E/A) als „Analog“ mit Filter, in HA als Sensor (%).
// Kalibrieren: Tank leer → in HA „Jetzt leer“ drücken, Tank voll → „Jetzt voll“. Die beiden
// Rohwerte stehen danach als Zahlen in HA (Konfiguration) und überstehen jeden Neustart.
#include "sketchyard_config.h"
#include <Sketchyard.h>
#include "src/config.h"

Sketchyard node;
HaNumber rohLeer("roh_leer");
HaNumber rohVoll("roh_voll");
HaButton jetztLeer("jetzt_leer");
HaButton jetztVoll("jetzt_voll");
HaSensor roh("rohwert");

float leer = ROH_LEER, voll = ROH_VOLL;

// Rohwert → 0–100 % (gleiche Werte = ungültig, dann bleibt die alte Skalierung)
void skalieren() {
  if (voll != leer) io.FUELLSTAND.setScale(leer, voll, 0, 100);
}

// Mittelwert aus 32 Messungen direkt am Pin – ruhiger als ein einzelner Rohwert
int rohMittel() {
  long s = 0;
  for (int i = 0; i < 32; i++) s += analogRead(FUELLSTAND);  // FUELLSTAND = GPIO-Nummer
  return (int)(s / 32);
}

void setup() {
  node.begin();

  HaNumber* const zahlen[] = {&rohLeer, &rohVoll};
  for (HaNumber* n : zahlen) {
    n->setMin(0);
    n->setMax(SyAnalog::RAW_MAX);
    n->setStep(1);
    n->setMode(HaNumber::Box);
    n->setEntityCategory(HaEntity::Config);
    n->setRestore(true);  // nach Neustart die Kalibrierung vom Broker holen
  }
  rohLeer.setName("Rohwert leer");
  rohVoll.setName("Rohwert voll");
  rohLeer.setCurrentState(leer);
  rohVoll.setCurrentState(voll);
  rohLeer.onCommand([](float v, HaNumber* s) {
    leer = v;
    skalieren();
    s->setState(v);
  });
  rohVoll.onCommand([](float v, HaNumber* s) {
    voll = v;
    skalieren();
    s->setState(v);
  });

  jetztLeer.setName("Jetzt leer");
  jetztVoll.setName("Jetzt voll");
  jetztLeer.setEntityCategory(HaEntity::Config);
  jetztVoll.setEntityCategory(HaEntity::Config);
  jetztLeer.onCommand([](HaButton*) {
    leer = rohMittel();
    rohLeer.setState(leer);  // in HA sichtbar und gespeichert
    skalieren();
    node.log(SyLevel::Info, "Kalibriert: leer = %d", (int)leer);
  });
  jetztVoll.onCommand([](HaButton*) {
    voll = rohMittel();
    rohVoll.setState(voll);
    skalieren();
    node.log(SyLevel::Info, "Kalibriert: voll = %d", (int)voll);
  });

  roh.setName("Rohwert");
  roh.setEntityCategory(HaEntity::Diagnostic);
  roh.setStateClass("measurement");
  roh.setPrecision(0);

  skalieren();
}

void loop() {
  node.loop();
  static uint32_t t = 0;
  if (millis() - t >= 10000) {
    t = millis();
    roh.setValue(io.FUELLSTAND.raw());
    if (io.FUELLSTAND.value() > 100 + WARN_UEBER) node.log(SyLevel::Warn, "Füllstand %.0f %% – über „voll“, neu kalibrieren?", io.FUELLSTAND.value());
  }
}
