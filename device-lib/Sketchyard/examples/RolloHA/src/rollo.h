#pragma once
// Rollo: Rollladen/Jalousie mit zwei Motor-Relais (AUF, AB). Position und Lamellen-Neigung werden
// über die Laufzeit berechnet (kein Sensor nötig). Wie bei echten Jalousien drehen beim Fahren
// zuerst die Lamellen, dann bewegt sich der Behang.
// Sicherheit: nie beide Relais gleichzeitig, Pause beim Richtungswechsel, Abschaltung nach
// spätestens 130 % der Laufzeit. Position nach dem Einschalten unbekannt → erste Fahrt zum Ende.
#include "config.h"
#include "ausgang.h"

class Rollo {
public:
  /** aktivHigh: Polarität der Relais (false = aktiv LOW); wendeMs = 0: Rollladen ohne Lamellen */
  Rollo(uint8_t pinAuf, uint8_t pinAb, bool aktivHigh, uint32_t laufMs, uint32_t wendeMs)
      : auf_(pinAuf, aktivHigh), ab_(pinAb, aktivHigh), lauf_(laufMs), wende_(wendeMs) {}
  void begin();
  void update();                // in jedem loop()
  void fahre(int16_t ziel);     // Position 0 = zu … 100 = auf
  void neige(int16_t ziel);     // Lamellen 0 = zu … 100 = offen
  void stop();
  int16_t position() const { return posBekannt_ ? (int16_t)(pos_ + 0.5f) : -1; }  // -1 = unbekannt
  int16_t neigung() const { return tiltBekannt_ ? (int16_t)(tilt_ + 0.5f) : -1; }
  int8_t richtung() const { return dir_ ? dir_ : wunsch_; }  // +1 auf, -1 ab, 0 steht
  bool hatLamellen() const { return wende_ > 0; }

private:
  enum Ziel : uint8_t { Keins, Pos, Neig };
  Ausgang auf_, ab_;
  uint32_t lauf_, wende_;
  int8_t dir_ = 0, wunsch_ = 0;  // dir_ = Motor läuft, wunsch_ = startet nach der Pause
  float pos_ = 0, tilt_ = 0;
  bool posBekannt_ = false, tiltBekannt_ = false;
  Ziel ziel_ = Keins, danach_ = Keins;
  float zielWert_ = 0, danachWert_ = 0;
  uint32_t last_ = 0, start_ = 0, pauseAb_ = 0;
  void los(int8_t dir);
  void motorAus();
};
