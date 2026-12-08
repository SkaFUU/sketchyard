// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// Port-Expander PCF8574 / PCF8574A (I2C, 8 Kanäle P0–P7) – eigener Code, keine Bibliothek.
//
//   SyPcf8574 exp{Wire, 4, 5, 0x20};               // Bus, SDA, SCL, Adresse (optional INT-Pin)
//   SyOutput  led{SyPin(&exp, 0)};                 // P0, aktiv low: LED mit Vorwiderstand gegen VCC
//   SyButton  taster{SyPin(&exp, 3)};              // P3, Taster gegen GND
//
// Quasi-bidirektional: Ein Kanal ist Eingang, wenn eine 1 geschrieben ist (schwacher Pull-up,
// ca. 100 µA); Ausgang „low“ zieht bis 25 mA nach GND. Lasten darum gegen VCC und aktiv low.
// Versorgung an ESP/RP mit 3,3 V (bei 5 V lägen SDA/SCL über die Pull-ups auf 5 V).
//
// Lesen: ohne INT alle 20 ms; mit INT (open drain, low bei Änderung) nur nach einer Änderung,
// spätestens jede Sekunde. Schreiben nur in loop() (Regeln in sy::Expander, SketchyardIO.h).
// Antwortet der Chip nicht: einmal ins Log, Eingänge behalten ihren Stand, alle 5 s neuer Versuch:
// erst das ganze Byte schreiben, dann lesen (auch beim Start – alte Latches nach dem Umflashen).
#include "SketchyardIO.h"
#include "sy/i2c.h"
#include <Wire.h>

class SyPcf8574 : public sy::Expander {
public:
  static constexpr uint8_t NO_PIN = 255;
  SyPcf8574(TwoWire& wire, uint8_t sda, uint8_t scl, uint8_t address = 0x20, uint8_t intPin = NO_PIN)
      : Expander(8), w_(wire), sda_(sda), scl_(scl), addr_(address), int_(intPin) {}
  uint8_t address() const { return addr_; }
  /** Zuletzt gelesenes Port-Byte (Bit 0 = P0). */
  uint8_t port() const { return (uint8_t)in_; }

  void start() override {
    sy::i2cBegin(w_, sda_, scl_);
    if (int_ != NO_PIN) pinMode(int_, INPUT_PULLUP);
    readAt_ = millis();
    hello();  // erst schreiben, dann lesen (siehe hello)
  }
  void poll(uint32_t now) override {
    if (!ok_) {
      if (now - retryAt_ < RETRY_MS) return;
      retryAt_ = now;
      if (!hello()) return;  // wieder da (oder neu gesteckt): ganzes Byte neu geschrieben, dann gelesen
      readAt_ = now;
    }
    flush();
    bool due = int_ == NO_PIN ? now - readAt_ >= POLL_MS : (digitalRead(int_) == LOW || now - readAt_ >= INT_MAX_MS);
    if (due) {
      readAt_ = now;
      readPort();
    }
  }

protected:
  bool writePort() override {
    if (!ok_) return false;  // poll() schreibt beim nächsten erfolgreichen Versuch (hello)
    return send();
  }

private:
  static constexpr uint32_t POLL_MS = 20, INT_MAX_MS = 1000, RETRY_MS = 5000;
  TwoWire& w_;
  uint8_t sda_, scl_, addr_, int_;
  uint32_t readAt_ = 0, retryAt_ = 0;
  bool said_ = false;

  /** Port-Byte aus dem Schattenspeicher: Eingänge und Ausgänge „high“ = 1. */
  uint8_t portByte() const {
    uint8_t b = 0xFF;
    for (uint8_t ch = 0; ch < 8; ch++)
      if (isOut(ch) && !level(ch)) b &= (uint8_t)~(1u << ch);
    return b;
  }
  bool send() {
    w_.beginTransmission(addr_);
    w_.write(portByte());
    if (w_.endTransmission() != 0) {
      fail();
      return false;
    }
    return true;
  }
  /** Erster Kontakt (Start, Wiederkehr): ganzes Byte schreiben, DANACH lesen. Nach dem Umflashen
   *  hält der Chip noch die Latches der alten Firmware – ein dort low geschriebener Kanal, der jetzt
   *  Eingang ist, läse sonst 0 (falsches fell()). Beim Start (vor begin() der Zeilen) ist das
   *  0xFF = alles Eingang/aus; die Startpegel der Ausgänge schreibt ioBeginAll gleich danach. */
  bool hello() {
    if (!send()) return false;
    return readPort();
  }

  bool readPort() {
    if (w_.requestFrom(addr_, (uint8_t)1) != 1) {
      fail();
      return false;
    }
    in_ = 0xFF00 | (uint8_t)w_.read();
    if (!ok_ && said_) note("answers again");
    ok_ = true;
    said_ = false;
    return true;
  }
  void fail() {
    ok_ = false;
    retryAt_ = millis();
    if (said_) return;
    said_ = true;
    note("no answer - wiring/address?");
  }
  void note(const char* what) {
    char m[64];
    snprintf(m, sizeof(m), "PCF8574 0x%02X: %s", addr_, what);
    sy::ioNoteSend(m);
  }
};
