// Alles-Demo: je eine Home-Assistant-Entität pro Typ (Baustein ha).
// Ohne echte Hardware: Werte werden simuliert, Befehle aus HA im Log angezeigt.
#include "sketchyard_config.h"
#include <Sketchyard.h>

Sketchyard node;

HaSensor temperatur("temperatur");
HaSensor text("text");
HaBinarySensor kontakt("kontakt");
HaSwitch relais("relais");
HaButton taster("taster");
HaNumber sollwert("sollwert");
HaSelect betriebsart("betriebsart");
HaText notiz("notiz");
HaLight licht("licht", HaLight::Brightness | HaLight::ColorTemp | HaLight::Rgb);
HaCover rollladen("rollladen", true);
HaFan luefter("luefter", HaFan::Speed | HaFan::Oscillation);
HaClimate heizung("heizung");
HaLock schloss("schloss", true);
HaScene szene("szene");
HaEvent ereignis("ereignis");
HaButtonEvent wandtaster("wandtaster");  // HA-Auslöser „Taste gedrückt/gehalten“ (ab HA 2026.12)
HaDeviceTrigger ausloeser("ausloeser", "button_short_press", "button_1");
HaTagScanner leser("leser");

int16_t rollPos = 0, rollZiel = 0;

void setup() {
  node.begin();

  temperatur.setName("Temperatur");
  temperatur.setDeviceClass("temperature");
  temperatur.setUnit("°C");
  temperatur.setStateClass("measurement");
  temperatur.setPrecision(1);
  temperatur.setForceInterval(300);  // spätestens alle 5 min senden

  text.setName("Status-Text");
  text.setIcon("mdi:text");
  text.setJsonAttributes("{\"quelle\":\"demo\"}");

  kontakt.setName("Kontakt");
  kontakt.setDeviceClass("door");

  relais.setName("Relais");
  relais.setRestore(true);  // nach Neustart letzten Zustand vom Broker holen
  relais.onCommand([](bool on, HaSwitch*) { node.log(SyLevel::Info, "Relais %s", on ? "an" : "aus"); });

  taster.setName("Taster");
  taster.onCommand([](HaButton*) { node.log(SyLevel::Info, "Taster gedrückt"); });

  sollwert.setName("Sollwert");
  sollwert.setUnit("°C");
  sollwert.setMin(5);
  sollwert.setMax(30);
  sollwert.setStep(0.5);
  sollwert.setMode(HaNumber::Box);
  sollwert.setEntityCategory(HaEntity::Config);
  sollwert.setRestore(true);
  sollwert.onCommand([](float v, HaNumber*) { node.log(SyLevel::Info, "Sollwert %.1f", v); });

  betriebsart.setName("Betriebsart");
  betriebsart.setOptions("Aus;Heizen;Kühlen");
  betriebsart.setRestore(true);
  betriebsart.setCurrentState(0);  // Startwert, falls nichts gespeichert ist
  betriebsart.onCommand([](int8_t i, HaSelect*) { node.log(SyLevel::Info, "Betriebsart %d", i); });

  notiz.setName("Notiz");
  notiz.setMaxLength(40);
  notiz.setRestore(true);

  licht.setName("Licht");
  licht.setCurrentState(false);  // Startwert melden (sonst zeigt HA „unbekannt“)
  licht.onStateCommand([](bool on, HaLight*) { node.log(SyLevel::Info, "Licht %s", on ? "an" : "aus"); });

  rollladen.setName("Rollladen");
  rollladen.setDeviceClass("shutter");
  rollladen.onCommand([](HaCover::Command c, HaCover*) { rollZiel = c == HaCover::CmdOpen ? 100 : c == HaCover::CmdClose ? 0 : rollPos; });
  rollladen.onPositionCommand([](int16_t p, HaCover* s) {
    rollZiel = p;
    s->setPosition(rollPos);  // Position meldet die Simulation selbst
  });
  rollladen.setCurrentState(HaCover::Closed);
  rollladen.setCurrentPosition(0);
  rollladen.enableTilt();  // Lamellen-Neigung 0…100
  rollladen.onTiltCommand([](int16_t t, HaCover*) { node.log(SyLevel::Info, "Neigung %d", t); });
  rollladen.setCurrentTilt(50);

  luefter.setName("Lüfter");
  luefter.setSpeedRangeMax(3);
  luefter.setCurrentState(false);

  heizung.setName("Heizung");
  heizung.setModes("off;heat;auto");
  heizung.setMinTemp(10);
  heizung.setMaxTemp(28);
  heizung.setTempStep(0.5);
  heizung.setMode("heat");
  heizung.setTargetTemperature(21);

  schloss.setName("Schloss");
  schloss.onCommand([](HaLock::Command c, HaLock* s) { s->setState(c == HaLock::CmdLock ? HaLock::Locked : c == HaLock::CmdOpen ? HaLock::Open : HaLock::Unlocked); });
  schloss.setCurrentState(HaLock::Locked);

  szene.setName("Szene Abend");
  szene.onCommand([](HaScene*) { node.log(SyLevel::Info, "Szene Abend"); });

  ereignis.setName("Ereignis");
  ereignis.setEventTypes("kurz;lang");

  wandtaster.setName("Wandtaster");  // echter Taster: im loop() wandtaster.update(digitalRead(PIN) == LOW)

  leser.setName("Leser");
}

void loop() {
  node.loop();
  // Simulierter Wandtaster: jede Minute ab Sekunde 10 Doppeldruck, ab Sekunde 30 eine Sekunde halten
  uint32_t s = millis() % 60000;
  wandtaster.update((s >= 10000 && s < 10150) || (s >= 10300 && s < 10450) || (s >= 30000 && s < 31000));
  static uint32_t t = 0;
  if (millis() - t < 2000) return;
  t = millis();
  // Simulation: Temperatur schwankt, Kontakt wechselt, Rollladen fährt zum Ziel
  float temp = 20.0f + (millis() / 1000 % 60) / 10.0f;
  temperatur.setValue(temp);
  heizung.setCurrentTemperature(temp);
  heizung.setAction(temp < heizung.getTargetTemperature() ? "heating" : "idle");
  kontakt.setState((millis() / 30000) % 2);
  text.setValue(node.online() ? "läuft" : "offline");
  if (rollPos != rollZiel) {
    rollPos += rollZiel > rollPos ? 10 : -10;
    if (abs(rollPos - rollZiel) < 10) rollPos = rollZiel;
    rollladen.setPosition(rollPos);
    rollladen.setState(rollPos == rollZiel ? (rollPos == 0 ? HaCover::Closed : HaCover::Open) : (rollZiel > rollPos ? HaCover::Opening : HaCover::Closing));
  }
  if ((millis() / 2000) % 60 == 0) {
    ereignis.trigger("kurz");
    ausloeser.trigger();
  }
}
