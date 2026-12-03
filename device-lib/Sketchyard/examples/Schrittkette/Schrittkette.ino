// Schrittkette im SPS-Stil: Bewässerung mit Pumpe und zwei Ventilen.
// Start/Stopp per Taster vor Ort oder aus Home Assistant, Laufzeiten in HA einstellbar,
// aktiver Schritt und Restzeit als Anzeige. Die Kette selbst steht in src/bewaesserung.*
#include "sketchyard_config.h"
#include <Sketchyard.h>
#include "src/config.h"
#include "src/bewaesserung.h"
#include "src/eingang.h"

Sketchyard node;
Bewaesserung kette;
Eingang tasterStart(START_PIN, 30);
Eingang tasterStopp(STOPP_PIN, 30);
bool startHa = false, stoppHa = false;  // Anforderungen aus HA, gelten einen Durchlauf

HaButton start("start");
HaButton stopp("stopp");
HaSensor schritt("schritt");
HaSensor rest("restzeit");
HaNumber zeit1("zeit1");
HaNumber zeit2("zeit2");

static void minuten(HaNumber& n, const char* name, float start) {
  n.setName(name);
  n.setUnit("min");
  n.setMin(0);
  n.setMax(120);
  n.setStep(1);
  n.setMode(HaNumber::Box);
  n.setEntityCategory(HaEntity::Config);
  n.setRestore(true);
  n.setCurrentState(start);
}

void setup() {
  node.begin();
  kette.begin();
  tasterStart.begin();
  tasterStopp.begin();

  start.setName("Start");
  start.onCommand([](HaButton*) { startHa = true; });
  stopp.setName("Stopp");
  stopp.onCommand([](HaButton*) { stoppHa = true; });

  schritt.setName("Schritt");
  schritt.setIcon("mdi:format-list-numbered");
  rest.setName("Restzeit Schritt");
  rest.setDeviceClass("duration");
  rest.setUnit("s");

  minuten(zeit1, "Laufzeit Kreis 1", KREIS1_MIN);
  zeit1.onCommand([](float v, HaNumber*) { kette.zeit1Ms = (uint32_t)(v * 60000); });
  minuten(zeit2, "Laufzeit Kreis 2", KREIS2_MIN);
  zeit2.onCommand([](float v, HaNumber*) { kette.zeit2Ms = (uint32_t)(v * 60000); });

  node.log(SyLevel::Info, "Schrittkette %s gestartet", FW_VERSION);
}

void loop() {
  node.loop();
  tasterStart.update();
  tasterStopp.update();
  Bewaesserung::Schritt vorher = kette.schritt();
  // Startbefehl als Pegel – die Flanke bildet die Kette selbst (R_TRIG)
  kette.update(tasterStart.ist() || startHa, tasterStopp.ist() || stoppHa);
  startHa = stoppHa = false;

  if (kette.schritt() != vorher) node.log(SyLevel::Info, "Schritt: %s", kette.text());
  static uint32_t t = 0;
  if (millis() - t < 1000 && kette.schritt() == vorher) return;
  t = millis();
  schritt.setValue(kette.text());
  rest.setValue((unsigned long)kette.restS());
}
