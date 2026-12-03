#include "rollo.h"

// An den Enden etwas weiter fahren (in % der Laufzeit) – gleicht Abweichungen der Zeitrechnung aus
static const float NACHLAUF = 5;

void Rollo::begin() {
  auf_.begin(false);  // Ruhepegel, dann Ausgang – kein Zucken beim Start
  ab_.begin(false);
}

void Rollo::fahre(int16_t z) {
  z = constrain(z, 0, 100);
  danach_ = Keins;
  if (!posBekannt_ && z != 0 && z != 100) {  // Position unbekannt: erst ganz zu (Referenz), dann zum Ziel
    danach_ = Pos;
    danachWert_ = z;
    z = 0;
  }
  float w = z == 100 ? 100 + NACHLAUF : z == 0 ? -NACHLAUF : z;
  int8_t d = !posBekannt_ ? (z == 100 ? 1 : -1) : w > pos_ ? 1 : w < pos_ ? -1 : 0;
  if (!d) return;
  ziel_ = Pos;
  zielWert_ = w;
  los(d);
}

void Rollo::neige(int16_t t) {
  if (!wende_) return;
  t = constrain(t, 0, 100);
  danach_ = Keins;
  if (!tiltBekannt_) {  // Neigung unbekannt: erst Lamellen ganz zu, dann auf den Wert
    danach_ = Neig;
    danachWert_ = t;
    t = 0;
  }
  int8_t d = !tiltBekannt_ ? -1 : t > tilt_ ? 1 : t < tilt_ ? -1 : 0;
  if (!d) return;
  ziel_ = Neig;
  zielWert_ = t;
  los(d);
}

void Rollo::stop() {
  ziel_ = danach_ = Keins;
  wunsch_ = 0;
  if (dir_) motorAus();
}

void Rollo::los(int8_t dir) {
  if (dir_ == dir || (!dir_ && wunsch_ == dir)) return;  // läuft oder startet schon so
  if (dir_) motorAus();  // Gegenrichtung: erst stoppen, dann Pause (update startet neu)
  // Unbekannt → ungünstigsten Fall annehmen, damit sicher bis zum Ende gefahren wird
  if (!posBekannt_) pos_ = dir > 0 ? 0 : 100;
  if (!tiltBekannt_) tilt_ = dir > 0 ? 0 : 100;
  wunsch_ = dir;
}

void Rollo::motorAus() {
  auf_.setze(false);
  ab_.setze(false);
  if (dir_) last_ = millis();  // ab hier läuft die Umschaltpause
  dir_ = 0;
  pos_ = constrain(pos_, 0.0f, 100.0f);
}

void Rollo::update() {
  uint32_t now = millis();
  if (wunsch_ && !dir_ && now - last_ >= UMSCHALT_MS) {
    (wunsch_ > 0 ? ab_ : auf_).setze(false);  // Verriegelung: Gegenrichtung sicher aus
    (wunsch_ > 0 ? auf_ : ab_).setze(true);
    dir_ = wunsch_;
    wunsch_ = 0;
    last_ = start_ = now;
  }
  if (!dir_) return;

  float ms = (float)(now - last_);
  last_ = now;
  if (wende_ && (dir_ > 0 ? tilt_ < 100 : tilt_ > 0)) {  // zuerst drehen die Lamellen
    tilt_ += dir_ * ms * 100 / wende_;
    if (tilt_ >= 100 || tilt_ <= 0) {
      tilt_ = constrain(tilt_, 0.0f, 100.0f);
      tiltBekannt_ = true;
    }
  } else {  // dann fährt der Behang
    pos_ += dir_ * ms * 100 / lauf_;
    if (dir_ > 0 ? pos_ >= 100 : pos_ <= 0) posBekannt_ = true;
  }

  bool fertig = ziel_ == Neig  ? (dir_ > 0 ? tilt_ >= zielWert_ : tilt_ <= zielWert_)
                : ziel_ == Pos ? (dir_ > 0 ? pos_ >= zielWert_ : pos_ <= zielWert_)
                               : true;
  bool zeitAus = now - start_ > (lauf_ + wende_) * 13 / 10;  // Sicherheitsabschaltung
  if (!fertig && !zeitAus) return;
  // Ziel erreicht: auf den Zielwert setzen (der letzte Durchlauf schießt um Bruchteile darüber)
  if (fertig && ziel_ == Neig) tilt_ = zielWert_;
  if (fertig && ziel_ == Pos && zielWert_ >= 0 && zielWert_ <= 100) pos_ = zielWert_;
  motorAus();
  ziel_ = Keins;
  if (danach_ != Keins) {  // nach der Referenzfahrt zum eigentlichen Ziel
    Ziel z = danach_;
    danach_ = Keins;
    if (z == Pos)
      fahre((int16_t)danachWert_);
    else
      neige((int16_t)danachWert_);
  }
}
