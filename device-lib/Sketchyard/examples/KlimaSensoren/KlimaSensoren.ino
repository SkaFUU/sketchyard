// Klima-Sensoren und Kellerlüftung.
// Alle Fühler stehen in der Pin-Tabelle (Gerät → E/A) und erscheinen von selbst in Home Assistant:
//   VORLAUF, RUECKLAUF  DS18B20 an einem 1-Wire-Pin (Fühler 0 und 1)
//   KELLER              SHT3x am I2C-Bus (Temperatur, Feuchte)
//   RAUM                BME280 am selben I2C-Bus (Temperatur, Feuchte, Luftdruck)
//   AUSSEN              DHT22 (Temperatur, Feuchte)
//   LUEFTER             Relais für den Kellerlüfter, in HA als Schalter
// Fehlt ein Fühler, zeigt HA „nicht verfügbar“ – der Rest läuft weiter.
//
// Lüften lohnt nur, wenn draußen absolut weniger Wasser in der Luft ist als im Keller (sonst wird
// der Keller feuchter). Darum vergleicht die Automatik die absolute Feuchte in g/m³.
#include "sketchyard_config.h"
#include <Sketchyard.h>
#include "src/config.h"
#include "src/feuchte.h"

Sketchyard node;
HaSwitch automatik("automatik");
HaSensor diffAbs("feuchte_diff");
bool autoAn = true;

void setup() {
  node.begin();

  automatik.setName("Lüftungsautomatik");
  automatik.setIcon("mdi:fan-auto");
  automatik.setRestore(true);
  automatik.setCurrentState(true);
  automatik.onCommand([](bool ein, HaSwitch* s) {
    autoAn = ein;
    s->setState(ein);
  });

  diffAbs.setName("Feuchte Keller − außen");
  diffAbs.setUnit("g/m³");
  diffAbs.setStateClass("measurement");
  diffAbs.setPrecision(1);
}

void loop() {
  node.loop();

  static uint32_t t = 0;
  if (millis() - t < PRUEF_S * 1000UL) return;
  t = millis();

  // Vorlauf/Rücklauf: Spreizung ins Log (nur zum Zeigen, wie man Werte im Code nutzt)
  if (io.VORLAUF.ok() && io.RUECKLAUF.ok())
    node.log(SyLevel::Debug, "Spreizung %.1f K", io.VORLAUF.temperature() - io.RUECKLAUF.temperature());

  if (!io.KELLER.ok() || !io.AUSSEN.ok()) {
    if (autoAn && io.LUEFTER.isOn()) {
      io.LUEFTER.off();  // ohne Messwerte nicht lüften
      node.log(SyLevel::Warn, "Lüfter aus: Fühler Keller/außen fehlt");
    }
    return;
  }
  float innen = absFeuchte(io.KELLER.temperature(), io.KELLER.humidity());
  float aussen = absFeuchte(io.AUSSEN.temperature(), io.AUSSEN.humidity());
  float d = innen - aussen;
  diffAbs.setValue(d);
  if (!autoAn) return;  // Automatik aus: Lüfter nur von Hand (HA)

  bool soll = io.LUEFTER.isOn();
  if (d >= DIFF_EIN && io.KELLER.humidity() >= KELLER_MIN_RH && io.AUSSEN.temperature() >= AUSSEN_MIN_C) soll = true;
  if (d <= DIFF_AUS || io.AUSSEN.temperature() < AUSSEN_MIN_C - 1) soll = false;
  if (soll != io.LUEFTER.isOn()) {
    io.LUEFTER.set(soll);  // meldet den neuen Zustand selbst an HA
    node.log(SyLevel::Info, "Lüfter %s (Keller %.1f g/m³, außen %.1f g/m³)", soll ? "ein" : "aus", innen, aussen);
  }
}
