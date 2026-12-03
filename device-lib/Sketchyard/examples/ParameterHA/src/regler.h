#pragma once
// Regler: Zweipunktregler mit Hysterese (Heizen). Parameter sind öffentlich wie bei einem FB;
// HA schreibt sie über die Callbacks in der Hauptdatei.
#include "config.h"
#include <SketchyardPLC.h>
#include "ausgang.h"

class Regler {
public:
  enum Art : int8_t { Aus = 0, Automatik = 1, HandEin = 2 };
  float sollwert = START_SOLLWERT;
  float hysterese = START_HYSTERESE;
  Art art = (Art)START_ART;

  void begin();
  /** mqtt: Verbindung zum Broker besteht (für „Parameter sind da“) */
  void update(bool mqtt);
  float istwert() const { return ist_; }
  bool ausgang() const { return an_; }
  bool bereit() const { return bereit_; }

private:
  Ausgang relais_{AUSGANG_PIN, AUSGANG_AKTIV_HIGH};
  float ist_ = 0;
  bool an_ = false, bereit_ = false;
  uint32_t lastMess_ = 0;
  plc::TON nachVerbinden_, ohneNetz_;
  void messen();
};
