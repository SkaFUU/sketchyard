#include "regler.h"

void Regler::begin() {
  pinMode(AUSGANG_PIN, OUTPUT);
  digitalWrite(AUSGANG_PIN, LOW);
  messen();
}

void Regler::update(bool mqtt) {
  // Parameter gelten erst, wenn HA sie geliefert hat: 3 s nach dem Verbinden mit dem Broker
  // (gespeicherte Werte kommen sofort) – oder nach 60 s ohne Broker mit den Startwerten.
  if (!bereit_ && (nachVerbinden_(mqtt, 3000) || ohneNetz_(true, 60000))) bereit_ = true;

  if (millis() - lastMess_ >= 1000) {
    lastMess_ = millis();
    messen();
  }

  bool soll = an_;
  if (!bereit_ || art == Aus || isnan(ist_)) soll = false;
  else if (art == HandEin) soll = true;
  else if (ist_ < sollwert - hysterese / 2) soll = true;   // unter der Schwelle → ein
  else if (ist_ > sollwert + hysterese / 2) soll = false;  // über der Schwelle → aus
  // dazwischen: bleibt wie es ist (Hysterese)
  if (soll != an_) {
    an_ = soll;
    digitalWrite(AUSGANG_PIN, an_ ? HIGH : LOW);
  }
}

void Regler::messen() {
#if SIMULATION
  // Raum kühlt langsam aus, Heizung wärmt – gut zum Ausprobieren in HA
  static float t = 18.0f;
  t += an_ ? 0.05f : -0.02f;
  ist_ = t;
#else
  int roh = analogRead(MESS_PIN);
#if defined(ARDUINO_ARCH_ESP8266)
  const float voll = 1023.0f;
#elif defined(ARDUINO_ARCH_RP2040)
  const float voll = 1023.0f;  // analogReadResolution Standard 10 bit
#else
  const float voll = 4095.0f;
#endif
  ist_ = MESS_MIN + (MESS_MAX - MESS_MIN) * roh / voll;
#endif
}
