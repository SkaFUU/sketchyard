// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// Modbus RTU lesen (Modul modbus_rtu der Pin-Tabelle): ein Wert je Zeile aus einem Gerät am RS485-Bus
// (Zähler, Wechselrichter, Sensoren). Nur lesen – Schreiben kommt später.
//
//   SyUart rs485{SyUart::HW, 1, 16, 17};          // RX ← RO, TX → DI
//   SyModbusRtu zaehler{rs485, 9600, SyUart::C8N1, 4, 1, SyModbusTable::Input, 0, SyModbusType::F32};  // DE/RE an GPIO4
//   float v = zaehler.value();   // NAN, solange kein gültiger Wert da ist
//
// Alle Zeilen am selben UART teilen sich den Bus (gleiche Baudrate, Rahmen, DE-Pin): sie fragen reihum, nie zwei
// Anfragen gleichzeitig, nie ein Warten auf die Antwort in loop() (sy/modbus_rtu.h). Nur das Senden der Anfrage
// (8 Byte) blockiert kurz: ESP8266 (SoftwareSerial, immer) und RP2040/RP2350 mit DE-Pin, bei 9600 Bd ≈ 9 ms;
// ESP32/S3/C3 nicht (Hardware-Puffer, Hardware-Halbduplex). Tabellen, Datentypen, Faktor wie Modbus TCP.
// Nach 3 Fehlern hintereinander (keine Antwort, CRC, Ausnahme, Bus belegt/Störung): ok() = false, value() = NAN, HA „nicht verfügbar“.
// Bei 9600 Bd dauert eine Abfrage bis etwa 8 ms + Antwortzeit des Geräts; viele Zeilen → Abstand großzügig wählen.
#include "SketchyardIO.h"
#include "sy/modbus_pdu.h"
#include "sy/modbus_rtu.h"
#include "sy/uart.h"
#include <math.h>
#include <stdio.h>

/** Ein Bus je SyUart (Port für sy::RtuBusCore) */
class SyModbusRtuBus {
public:
  explicit SyModbusRtuBus(SyUart& u) : uart_(u), core(*this) {}
  int available() { return uart_.available(); }
  int read() { return uart_.read(); }
  void send(const uint8_t* d, size_t n) { uart_.send(d, n); }

  /** Bus zum UART (beim ersten Mal angelegt, bleibt) */
  static SyModbusRtuBus& get(SyUart& u) {
    for (SyModbusRtuBus* b = first(); b; b = b->next_)
      if (&b->uart_ == &u) return *b;
    SyModbusRtuBus* b = new SyModbusRtuBus(u);
    b->next_ = first();
    first() = b;
    return *b;
  }

  SyUart& uart_;
  sy::RtuBusCore<SyModbusRtuBus> core;
  /** Zeit des letzten poll() – je loop() nur einmal je Bus */
  uint32_t polledMs = 0;
  bool polled = false;

private:
  SyModbusRtuBus* next_ = nullptr;
  static SyModbusRtuBus*& first() {
    static SyModbusRtuBus* f = nullptr;
    return f;
  }
};

class SyModbusRtu : public sy::IoItem, public sy::RtuNode {
public:
  static constexpr uint8_t NO_PIN = 255;
  static constexpr uint32_t MIN_INTERVAL_MS = 100;

  /** uart: RX ← RO, TX → DI des RS485-Wandlers; de: DE/RE-Pin oder NO_PIN (Wandler mit Automatik);
   *  unit: Slave-Adresse 1–247; reg: Adresse wie gesendet (ab 0); timeoutMs: Zeit für die Antwort. */
  SyModbusRtu(SyUart& uart, uint32_t baud = 9600, SyUart::Config frame = SyUart::C8N1, uint8_t de = NO_PIN, uint8_t unit = 1,
              SyModbusTable table = SyModbusTable::Holding, uint16_t reg = 0, SyModbusType type = SyModbusType::U16, bool swapWords = false,
              float gain = 1, uint32_t intervalMs = 1000, uint32_t timeoutMs = 200, const char* name = "MODBUS")
      : IoItem(uart.rx()), uart_(uart), baud_(baud), frame_(frame), de_(de), table_(table), type_(type), swap_(swapWords), gain_(gain), name_(name) {
    this->unit = unit;
    fc = sy::mb::fcOf(table);
    addr = reg;
    qty = sy::mb::qtyOf(table, type);
    everyMs = intervalMs < MIN_INTERVAL_MS ? MIN_INTERVAL_MS : intervalMs;
    this->timeoutMs = timeoutMs < 20 ? 20 : timeoutMs;
  }

  /** Letzter gültiger Wert (Rohwert × gain), NAN ohne gültigen Wert */
  float value() const { return r_.v; }
  operator float() const { return r_.v; }
  /** Coil/Discrete (oder Register ≠ 0) */
  bool isOn() const { return r_.ok && r_.v != 0; }
  /** Letzte Abfragen gültig? (false nach 3 Fehlern hintereinander) */
  bool ok() const { return r_.ok; }
  /** Fehler hintereinander */
  uint8_t errors() const { return r_.fails; }
  /** Code der letzten Modbus-Ausnahme dieser Zeile (2 = Register gibt es nicht …), 0 = keine */
  uint8_t exception() const { return exc_; }
  void setInterval(uint32_t ms) { everyMs = ms < MIN_INTERVAL_MS ? MIN_INTERVAL_MS : ms; }

#if SY_HA
  /** Zahl (Holding/Input). Bis zum ersten gültigen Wert „nicht verfügbar“. */
  void attach(HaSensor& s) {
    haS_ = &s;
    s.setAvailability(false);
  }
  /** An/aus (Coil/Discrete) */
  void attach(HaBinarySensor& b) {
    haB_ = &b;
    b.setAvailability(false);
  }
#endif

  void begin() override {
    if (started_) return;
    if (de_ != NO_PIN) uart_.setDe(de_);
    if (!uart_.begin(baud_, frame_, 256)) {
      note("UART not available");
      return;
    }
    bus_ = &SyModbusRtuBus::get(uart_);
    bus_->core.setBaud(baud_);
    bus_->core.add(this);
    started_ = true;
  }

  void update(uint32_t now) override {
    if (!started_) return;
    // mehrere Zeilen am Bus: nur einmal je loop()-Durchlauf lesen/fragen
    if (bus_->polled && bus_->polledMs == now) return;
    bus_->polled = true;
    bus_->polledMs = now;
    bus_->core.poll(now, micros());
  }

  /** OTA/Safe-Mode/Schlaf: UART freigeben (offene Anfrage verworfen); begin() startet neu. */
  void idle() override {
    if (!started_) return;
    started_ = false;
    bus_->core.reset();
    uart_.end();
  }

  void rtuDone(const uint8_t* data) override {
    exc_ = 0;
    float v = sy::mb::decode(data, table_, type_, swap_, gain_);
    if (isfinite(v)) {
      r_.good(v);
      said_ = 0;
#if SY_HA
      if (haS_) {
        if (!haS_->isAvailable()) haS_->setAvailability(true);
        haS_->setValue(v);
      }
      if (haB_) {
        if (!haB_->isAvailable()) haB_->setAvailability(true);
        haB_->setState(v != 0);
      }
#endif
    } else fail(0xFF);
  }

  void rtuFail(sy::RtuErr why, uint8_t exc) override {
    exc_ = why == sy::RTU_EXCEPTION ? exc : 0;
    fail(why == sy::RTU_EXCEPTION ? (uint8_t)(0x80 | exc) : (uint8_t)why);
  }

private:
  /** Fehler zählen; beim Wechsel auf ungültig einmal ins Log. code: RtuErr, 0x80|Ausnahme, 0xFF = Wert ungültig */
  void fail(uint8_t code) {
    if (!r_.bad()) return;
#if SY_HA
    if (haS_) haS_->setAvailability(false);
    if (haB_) haB_->setAvailability(false);
#endif
    if (said_ == code) return;
    said_ = code;
    char m[72];
    if (code == sy::RTU_TIMEOUT) snprintf(m, sizeof(m), "unit %u: no answer (wiring A/B, baud, unit id?)", (unsigned)unit);
    else if (code == sy::RTU_CRC) snprintf(m, sizeof(m), "unit %u: CRC errors (baud/frame, termination?)", (unsigned)unit);
    else if (code == sy::RTU_BUSY) snprintf(m, sizeof(m), "unit %u: bus busy/noise (2nd master, open A/B?)", (unsigned)unit);
    else if (code & 0x80 && code != 0xFF) snprintf(m, sizeof(m), "unit %u: exception %u%s", (unsigned)unit, (unsigned)(code & 0x7F), (code & 0x7F) == 2 ? " (no such register)" : "");
    else snprintf(m, sizeof(m), "unit %u: invalid value", (unsigned)unit);
    note(m);
  }
  void note(const char* what) {
    char m[100];
    snprintf(m, sizeof(m), "Modbus RTU %s: %s", name_, what);
    sy::ioNoteSend(m);
  }

  SyUart& uart_;
  uint32_t baud_;
  SyUart::Config frame_;
  uint8_t de_;
  SyModbusTable table_;
  SyModbusType type_;
  bool swap_;
  float gain_;
  const char* name_;
  SyModbusRtuBus* bus_ = nullptr;
  sy::mb::Reading r_;
  uint8_t exc_ = 0, said_ = 0;
  bool started_ = false;
#if SY_HA
  HaSensor* haS_ = nullptr;
  HaBinarySensor* haB_ = nullptr;
#endif
};
