#include "bewaesserung.h"

void Bewaesserung::begin() {
  pumpe_.begin(false);  // Ruhepegel, dann Ausgang – kein Zucken beim Start
  ventil1_.begin(false);
  ventil2_.begin(false);
}

void Bewaesserung::update(bool start, bool stopp) {
  bool startF = startFlanke_(start);

  // Schrittzeit des aktiven Schritts
  uint32_t pt = s_ == Vorlauf      ? VORLAUF_MS
                : s_ == Kreis1     ? zeit1Ms
                : s_ == Kreis2     ? zeit2Ms
                : s_ == Druckabbau ? DRUCKABBAU_MS
                                   : 0;
  bool zeitUm = zeit_(!neu_, pt);
  neu_ = false;

  // Transitionen
  if (stopp) {
    if (s_ != Grundstellung) weiter(Grundstellung);
  } else {
    switch (s_) {
      case Grundstellung:
        if (startF) weiter(Vorlauf);
        break;
      case Vorlauf:  // Ventil 1 ist offen, erst dann die Pumpe
        if (zeitUm) weiter(Kreis1);
        break;
      case Kreis1:
        if (zeitUm) weiter(zeit2Ms ? Kreis2 : Druckabbau);
        break;
      case Kreis2:
        if (zeitUm) weiter(Druckabbau);
        break;
      case Druckabbau:
        if (zeitUm) weiter(Grundstellung);
        break;
    }
  }
  aktionen();
}

void Bewaesserung::aktionen() {
  pumpe_.setze(s_ == Kreis1 || s_ == Kreis2);
  ventil1_.setze(s_ == Vorlauf || s_ == Kreis1);
  ventil2_.setze(s_ == Kreis2 || s_ == Druckabbau);
}

const char* Bewaesserung::text() const {
  switch (s_) {
    case Vorlauf: return "Vorlauf (Ventil 1 öffnet)";
    case Kreis1: return "Kreis 1";
    case Kreis2: return "Kreis 2";
    case Druckabbau: return "Druckabbau";
    default: return "Grundstellung";
  }
}
