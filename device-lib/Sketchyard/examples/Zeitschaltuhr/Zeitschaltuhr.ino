// Zeitschaltuhr mit Sonnenzeiten (Baustein time):
//   Rollladen  auf bei Sonnenaufgang, werktags frühestens 6:30, Sa/So frühestens 8:00
//              ab 15 min nach Sonnenuntergang
//   Außenlicht an bei Sonnenuntergang, aus um 23:00
// Sicher: ohne gültige Uhrzeit (kein Netz, noch nicht synchronisiert) schaltet nichts nach Zeit.
// HA-Schalter, der Taster und „Automatik aus“ gehen immer. ROLLO_AUF/ROLLO_AB sind in der
// Pin-Tabelle gegeneinander verriegelt (nie beide an, Pause beim Umschalten) und laufen höchstens 60 s.
#include "sketchyard_config.h"
#include <Sketchyard.h>
#include "src/config.h"
#include "src/schaltzeit.h"

Sketchyard node;
HaSwitch automatik("automatik");
HaSensor naechste("naechste_aktion");

Schaltzeit rolloAuf, rolloAb, lichtAn, lichtAus;
plc::TON laufAuf, laufAb;  // Motor-Laufzeit: nach LAUFZEIT_MS wieder aus (auch wenn HA ihn einschaltet)
bool zuletztAuf = false;

void setup() {
  node.begin();
  automatik.setName("Automatik");
  automatik.setIcon("mdi:clock-outline");
  automatik.setRestore(true);  // Stand aus HA nach Neustart
  automatik.setCurrentState(true);
  naechste.setName("Sonnenzeiten heute");
  naechste.setIcon("mdi:weather-sunset");
}

/** Sonnenzeiten heute, sonst die Ersatzzeiten aus config.h. */
void sonne(int& auf, int& unter) {
  sy::SunTimes s = node.sun();
  auf = s.rise >= 0 ? s.rise : ERSATZ_AUFGANG;
  unter = s.set >= 0 ? s.set : ERSATZ_UNTERGANG;
}

void loop() {
  node.loop();
  SyTime t = node.time();

  // ---- Automatik (nur mit gültiger Zeit – Schaltzeit::faellig prüft das) ----
  int aufgang, untergang;
  sonne(aufgang, untergang);
  bool wochenende = t.weekday >= 6;
  int auf = max(aufgang, wochenende ? AUF_FRUEHESTENS_WOCHENENDE : AUF_FRUEHESTENS_WERKTAG);
  int ab = untergang + AB_NACH_SONNENUNTERGANG;
  bool aufStart = false, abStart = false;
  if (automatik.getCurrentState()) {
    aufStart = rolloAuf.faellig(t, auf);
    abStart = rolloAb.faellig(t, ab);
    if (lichtAn.faellig(t, untergang)) io.LICHT.on();
    if (lichtAus.faellig(t, LICHT_AUS)) io.LICHT.off();
  }

  // ---- Taster: kurz = in die Gegenrichtung der letzten Fahrt ----
  if (io.TASTER.clicked()) (zuletztAuf ? abStart : aufStart) = true;

  // ---- Motor: Verriegelung und Umschaltpause macht die Pin-Tabelle (AB an → AUF sofort aus) ----
  if (aufStart) {
    io.ROLLO_AUF.on();
    zuletztAuf = true;
  }
  if (abStart) {
    io.ROLLO_AB.on();
    zuletztAuf = false;
  }
  if (laufAuf(io.ROLLO_AUF.isOn(), LAUFZEIT_MS)) io.ROLLO_AUF.off();
  if (laufAb(io.ROLLO_AB.isOn(), LAUFZEIT_MS)) io.ROLLO_AB.off();

  // ---- Anzeige in HA, einmal pro Minute ----
  static uint16_t gemeldet = 0xFFFF;
  if (t.valid && t.dayMinute != gemeldet) {
    gemeldet = t.dayMinute;
    char txt[48];
    snprintf(txt, sizeof(txt), "auf %02d:%02d, ab %02d:%02d", auf / 60, auf % 60, ab / 60, ab % 60);
    naechste.setValue(txt);
  } else if (!t.valid && gemeldet != 0xFFFE) {
    gemeldet = 0xFFFE;
    naechste.setValue("Uhrzeit noch nicht gültig");
  }
}
