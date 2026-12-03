#pragma once
// Ein Gewächshaus: Fenster auf über Sollwert + Hysterese/2, zu unter Sollwert − Hysterese/2.
// Geschaltet wird nur beim Überschreiten der Schwellen – ein Befehl von Hand aus HA bleibt also
// stehen, bis die Temperatur das nächste Mal eine Schwelle kreuzt.
#include <Sketchyard.h>
#include "config.h"

struct Haus {
  const char* name;
  SyDS18B20& temp;
  SyRelay& fenster;
  float soll;
  int8_t zuletzt = -1;  // letzte Entscheidung der Automatik: -1 keine, 0 zu, 1 auf

  void pruefen(Sketchyard& node) {
    if (!temp.ok()) {
      // ohne Messwert lieber zu (Regen, Kälte) – einmal, dann in Ruhe lassen
      if (zuletzt != 0) {
        fenster.off();
        zuletzt = 0;
        node.log(SyLevel::Warn, "%s: kein Messwert – Fenster zu", name);
      }
      return;
    }
    float t = temp.temperature();
    int8_t neu = zuletzt;
    if (t >= soll + HYSTERESE / 2) neu = 1;
    else if (t <= soll - HYSTERESE / 2) neu = 0;
    if (neu != zuletzt && neu >= 0) {
      zuletzt = neu;
      fenster.set(neu == 1);  // meldet den Zustand selbst an HA
      node.log(SyLevel::Info, "%s: %.1f °C → Fenster %s", name, t, neu ? "auf" : "zu");
    }
  }
};
