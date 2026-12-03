#pragma once
// Ausgang: Digitalausgang (Relais, Schütz, Ventil) mit wählbarer Polarität.
//   aktiv LOW  = Relais zieht bei LOW an (die meisten fertigen Relaismodule)
//   aktiv HIGH = Relais zieht bei HIGH an (Transistorstufe, Halbleiterrelais)
// begin() schreibt ZUERST den Ruhepegel und schaltet DANN auf Ausgang – das Relais zuckt beim
// Start nicht. Bis dahin ist der Pin ein Eingang (hochohmig) – auch dann bleibt ein Modul aus.
#include <Arduino.h>
#if defined(ESP32)
#include <driver/gpio.h>
#elif defined(ARDUINO_ARCH_RP2040)
#include <hardware/gpio.h>
#endif

class Ausgang {
public:
  Ausgang(uint8_t pin, bool aktivHigh) : pin_(pin), high_(aktivHigh) {}
  void begin(bool ein = false) {
    ein_ = ein;
#if defined(ESP32)
    gpio_set_level((gpio_num_t)pin_, pegel(ein) == HIGH ? 1 : 0);  // Pegel vormerken
    pinMode(pin_, OUTPUT);                                          // ändert den Pegel nicht
#elif defined(ARDUINO_ARCH_RP2040)
    pinMode(pin_, INPUT);          // pinMode(OUTPUT) würde kurz LOW ausgeben
    digitalWrite(pin_, pegel(ein));
    gpio_set_dir(pin_, true);      // erst jetzt treiben
#else
    digitalWrite(pin_, pegel(ein));
    pinMode(pin_, OUTPUT);
#endif
  }
  void setze(bool ein) {
    ein_ = ein;
    digitalWrite(pin_, pegel(ein));
  }
  bool ist() const { return ein_; }

private:
  uint8_t pin_;
  bool high_, ein_ = false;
  decltype(HIGH) pegel(bool ein) const { return ein == high_ ? HIGH : LOW; }
};
