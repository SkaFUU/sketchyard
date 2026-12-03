#pragma once
// Bewässerung als Schrittkette – aufgebaut wie in der SPS (Ablaufsprache):
//   1. Transitionen: Bedingung erfüllt → nächster Schritt (switch über den aktiven Schritt)
//   2. Aktionen: Ausgänge hängen NUR vom aktiven Schritt ab (eine Stelle, kein Setzen/Rücksetzen
//      quer durch den Code)
//   3. Schrittzeit: plc::TON, läuft ab Betreten des Schritts
#include "config.h"
#include <SketchyardPLC.h>
#include "ausgang.h"

class Bewaesserung {
public:
  enum Schritt : uint8_t { Grundstellung, Vorlauf, Kreis1, Kreis2, Druckabbau };
  uint32_t zeit1Ms = (uint32_t)KREIS1_MIN * 60000UL;
  uint32_t zeit2Ms = (uint32_t)KREIS2_MIN * 60000UL;

  void begin();
  /** start: Startbefehl (Flanke wird hier gebildet), stopp: hat Vorrang, sofort Grundstellung */
  void update(bool start, bool stopp);
  Schritt schritt() const { return s_; }
  const char* text() const;
  /** Restzeit des aktiven Schritts in Sekunden */
  uint32_t restS() const { return zeit_.Q ? 0 : (zeit_.PT - zeit_.ET) / 1000; }

private:
  Schritt s_ = Grundstellung;
  bool neu_ = true;  // Schritt gerade betreten → Schrittzeit zurücksetzen
  plc::TON zeit_;
  plc::R_TRIG startFlanke_;
  Ausgang pumpe_{PUMPE_PIN, AUSGANG_AKTIV_HIGH};
  Ausgang ventil1_{VENTIL1_PIN, AUSGANG_AKTIV_HIGH};
  Ausgang ventil2_{VENTIL2_PIN, AUSGANG_AKTIV_HIGH};
  void weiter(Schritt n) {
    s_ = n;
    neu_ = true;
  }
  void aktionen();
};
