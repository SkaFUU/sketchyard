// Parameter aus Home Assistant – neustartfest.
// Sollwert, Hysterese und Betriebsart stellt man in HA ein. Nach einem Neustart holt das Gerät die
// zuletzt eingestellten Werte vom Broker; bis sie da sind, bleibt der Ausgang aus (sicherer Zustand).
// Ohne Netzwerk arbeitet der Regler nach 60 s mit den Startwerten aus config.h.
#include "sketchyard_config.h"
#include <Sketchyard.h>
#include "src/config.h"
#include "src/regler.h"

Sketchyard node;
Regler regler;

HaNumber sollwert("sollwert");
HaNumber hysterese("hysterese");
HaSelect betriebsart("betriebsart");
HaSensor istwert("istwert");
HaBinarySensor heizt("heizt");

void setup() {
  node.begin();
  regler.begin();

  sollwert.setName("Sollwert");
  sollwert.setUnit("°C");
  sollwert.setMin(5);
  sollwert.setMax(30);
  sollwert.setStep(0.5);
  sollwert.setMode(HaNumber::Box);
  sollwert.setEntityCategory(HaEntity::Config);
  sollwert.setRestore(true);                  // nach Neustart vom Broker holen
  sollwert.setCurrentState(START_SOLLWERT);   // nur der Startwert, falls dort nichts liegt
  sollwert.onCommand([](float v, HaNumber*) { regler.sollwert = v; });

  hysterese.setName("Hysterese");
  hysterese.setUnit("K");
  hysterese.setMin(0.2);
  hysterese.setMax(5);
  hysterese.setStep(0.1);
  hysterese.setMode(HaNumber::Box);
  hysterese.setEntityCategory(HaEntity::Config);
  hysterese.setRestore(true);
  hysterese.setCurrentState(START_HYSTERESE);
  hysterese.onCommand([](float v, HaNumber*) { regler.hysterese = v; });

  betriebsart.setName("Betriebsart");
  betriebsart.setOptions("Aus;Automatik;Hand ein");  // Index 0, 1, 2 = Regler::Art
  betriebsart.setRestore(true);
  betriebsart.setCurrentState(START_ART);
  betriebsart.onCommand([](int8_t i, HaSelect*) { regler.art = (Regler::Art)i; });

  istwert.setName("Temperatur");
  istwert.setDeviceClass("temperature");
  istwert.setUnit("°C");
  istwert.setStateClass("measurement");
  istwert.setPrecision(1);

  heizt.setName("Heizt");
  heizt.setDeviceClass("heat");

  node.log(SyLevel::Info, "ParameterHA %s gestartet", FW_VERSION);
}

void loop() {
  node.loop();
  regler.update(node.mqttConnected());

  static uint32_t t = 0;  // Messwerte alle 5 s melden
  if (millis() - t < 5000) return;
  t = millis();
  istwert.setValue(regler.istwert());
  heizt.setState(regler.ausgang());
}
