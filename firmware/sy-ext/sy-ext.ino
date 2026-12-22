// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
//
// Sketchyard IO-Erweiterung (A34, Stufe 1): Universal-Firmware für Nano, Uno, Pro Mini und Mega 2560.
// Einmal per USB flashen; alles Weitere stellt der Hauptcontroller (ESP32/ESP8266 mit Sketchyard) beim
// Verbinden ein. Protokoll: extproto.h. Bibliotheken: Servo, OneWire, Adafruit NeoPixel.
//
// Verbindung: Nano/Uno/Pro Mini D0 (RX) / D1 (TX) – beim Flashen per USB den Hauptcontroller abziehen
// oder dessen TX über 1 kΩ führen. Mega: Serial1 = 19 (RX1) / 18 (TX1), Serial (USB) für Meldungen.
// Baud: 115200, Pro Mini 3,3 V/8 MHz 57600 (in der App gleich einstellen).
#include <Adafruit_NeoPixel.h>
#include <OneWire.h>
#include <Servo.h>
#include <avr/wdt.h>
#include "ext_profiles.h"

static const uint8_t FW[3] = {0, 22, 1};
static const uint32_t FEATURES = sy::ext::F_DIO | sy::ext::F_ADC | sy::ext::F_PWM | sy::ext::F_EVT |
                                 sy::ext::F_SERVO | sy::ext::F_DS18B20 | sy::ext::F_STEPPER |
                                 sy::ext::F_LEDSTRIP;
static const uint32_t BUILD = 0;  // 0 = Universal-Firmware (Stufe 3: Kennung der Maßanfertigung)

#if defined(__AVR_ATmega2560__) || defined(__AVR_ATmega1280__)
#define LINK Serial1
#define SYEXT_DEBUG 1
#else
#define LINK Serial
#endif
#ifndef SYEXT_BAUD
#if F_CPU == 8000000L
#define SYEXT_BAUD 57600
#else
#define SYEXT_BAUD 115200
#endif
#endif

// Watchdog nach einem WDT-Reset sofort aus, sonst startet der Chip mit 15 ms WDT in einer Schleife neu.
// Reset-Grund: Optiboot löscht MCUSR und übergibt den alten Wert in r2 (bis hier unberührt);
// ältere Bootloader lassen MCUSR stehen → MCUSR zuerst, bei 0 der Wert aus r2.
uint8_t syextMcusr __attribute__((section(".noinit")));
void syextEarly() __attribute__((naked, used, section(".init3")));
void syextEarly() {
  uint8_t r2;
  asm volatile("mov %0, r2" : "=r"(r2));
  uint8_t m = MCUSR;
  syextMcusr = m ? m : r2;
  MCUSR = 0;
  wdt_disable();
}

using namespace sy::ext;

class ArduinoHal : public syext::Hal {
public:
  uint32_t ms() override { return millis(); }
  uint32_t us() override { return micros(); }
  void write(const uint8_t* d, uint8_t n) override { LINK.write(d, n); }
  void mode(uint8_t p, uint8_t m) override { pinMode(p, m == M_OUT ? OUTPUT : INPUT); }
  void pullup(uint8_t p, bool on) override { pinMode(p, on ? INPUT_PULLUP : INPUT); }
  void out(uint8_t p, bool h) override { digitalWrite(p, h ? HIGH : LOW); }
  bool in(uint8_t p) override { return digitalRead(p) == HIGH; }
  uint16_t adc(uint8_t p) override { return (uint16_t)analogRead(p); }
  void pwm(uint8_t p, uint8_t v) override { analogWrite(p, v); }

  bool servoAttach(uint8_t p) override {
    int8_t i = slot(servoPin_, p, true);
    if (i < 0 || i >= syext::DEF.maxServos) return false;
    servoPin_[i] = p;
    servo_[i].attach(p);
    return true;
  }
  void servoWrite(uint8_t p, uint8_t deg) override {
    int8_t i = slot(servoPin_, p, false);
    if (i >= 0) servo_[i].write(deg);
  }
  void servoDetach(uint8_t p) override {
    int8_t i = slot(servoPin_, p, false);
    if (i < 0) return;
    servo_[i].detach();
    servoPin_[i] = NO_PIN;
    pinMode(p, INPUT);
  }

  void dsStart(uint8_t p) override {
    OneWire* w = ds(p);
    if (!w || !w->reset()) return;
    w->skip();
    w->write(0x44);  // Wandlung starten (externe Versorgung, 3 Drähte)
  }
  bool dsRead(uint8_t p, int16_t& centi) override {
    OneWire* w = ds(p);
    if (!w || !w->reset()) return false;
    w->skip();
    w->write(0xBE);
    uint8_t b[9];
    w->read_bytes(b, 9);
    if (OneWire::crc8(b, 8) != b[8]) return false;
    const int16_t raw = (int16_t)(b[1] << 8 | b[0]);
    centi = (int16_t)((int32_t)raw * 100 / 16);
    return true;
  }

  bool stripBegin(uint8_t p, uint8_t n) override {
    int8_t i = slot(stripPin_, p, true);
    if (i < 0) return false;
    Adafruit_NeoPixel* s = new Adafruit_NeoPixel(n, p, NEO_GRB + NEO_KHZ800);
    if (!s) return false;
    if (s->numPixels() != n) {  // kein RAM für die Pixel
      delete s;
      return false;
    }
    s->begin();
    s->clear();
    s->show();
    strip_[i] = s;
    stripPin_[i] = p;
    return true;
  }
  void stripEnd(uint8_t p) override {
    int8_t i = slot(stripPin_, p, false);
    if (i < 0) return;
    delete strip_[i];
    strip_[i] = nullptr;
    stripPin_[i] = NO_PIN;
  }
  void stripSet(uint8_t p, uint8_t idx, uint8_t r, uint8_t g, uint8_t b) override {
    int8_t i = slot(stripPin_, p, false);
    if (i >= 0) strip_[i]->setPixelColor(idx, r, g, b);
  }
  void stripShow(uint8_t p) override {
    int8_t i = slot(stripPin_, p, false);
    if (i >= 0) strip_[i]->show();
  }

  void begin() {
    for (uint8_t i = 0; i < MAX_SERVO; i++) servoPin_[i] = NO_PIN;
    for (uint8_t i = 0; i < MAX_DS; i++) dsPin_[i] = NO_PIN;
    for (uint8_t i = 0; i < syext::MAX_STRIPS; i++) stripPin_[i] = NO_PIN;
  }

private:
  static const uint8_t MAX_SERVO = 8, MAX_DS = 8;
  template <size_t N>
  int8_t slot(uint8_t (&pins)[N], uint8_t p, bool orFree) {
    int8_t free = -1;
    for (uint8_t i = 0; i < N; i++) {
      if (pins[i] == p) return (int8_t)i;
      if (free < 0 && pins[i] == NO_PIN) free = (int8_t)i;
    }
    return orFree ? free : -1;
  }
  OneWire* ds(uint8_t p) {
    int8_t i = slot(dsPin_, p, false);
    if (i >= 0) return ds_[i];
    i = slot(dsPin_, p, true);
    if (i < 0 || i >= syext::DEF.maxDs) return nullptr;
    if (ds_[i]) ds_[i]->begin(p);  // Objekt wiederverwenden, kein neuer Speicher
    else ds_[i] = new OneWire(p);
    if (!ds_[i]) return nullptr;
    dsPin_[i] = p;
    return ds_[i];
  }

public:
  bool dsBegin(uint8_t p) override { return ds(p) != nullptr; }
  void dsEnd(uint8_t p) override {
    int8_t i = slot(dsPin_, p, false);
    if (i >= 0) dsPin_[i] = NO_PIN;
  }

private:
  Servo servo_[MAX_SERVO];
  uint8_t servoPin_[MAX_SERVO];
  OneWire* ds_[MAX_DS] = {};
  uint8_t dsPin_[MAX_DS];
  Adafruit_NeoPixel* strip_[syext::MAX_STRIPS] = {};
  uint8_t stripPin_[syext::MAX_STRIPS];
};

static ArduinoHal hal;
static syext::ProfileMasks masks(syext::DEF);
static syext::Core core(hal, masks.prof, FW, FEATURES, BUILD);

void setup() {
  hal.begin();
  LINK.begin(SYEXT_BAUD);
#ifdef SYEXT_DEBUG
  Serial.begin(115200);
  Serial.print(F("sy-ext "));
  Serial.print(FW[0]);
  Serial.print('.');
  Serial.print(FW[1]);
  Serial.print('.');
  Serial.print(FW[2]);
  Serial.print(F(" Mega, Verbindung Serial1 "));
  Serial.print((uint32_t)SYEXT_BAUD);
  if (syextMcusr & _BV(WDRF)) Serial.print(F(", Neustart durch Watchdog"));
  Serial.println();
#endif
  wdt_enable(WDTO_2S);
}

void loop() {
  int n = LINK.available();
  while (n-- > 0) core.rx((uint8_t)LINK.read());
  core.loop();
  wdt_reset();
#ifdef SYEXT_DEBUG
  static uint8_t last = 0xFF;
  if (core.state() != last) {
    last = core.state();
    Serial.println(last == S_RUN ? F("Betrieb") : last == S_SAFE ? F("sicherer Zustand") : F("wartet auf Hauptcontroller"));
  }
#endif
}
