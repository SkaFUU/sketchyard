// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// Modbus TCP lesen (Modul modbus_tcp der Pin-Tabelle): ein Wert je Zeile aus einem Gerät im Netz
// (Wechselrichter, Zähler, Wärmepumpe, SPS …). Nur lesen – Schreiben kommt später.
//
//   SyModbusTcp zaehler{"192.168.1.50", 502, 1, SyModbusTable::Holding, 40083, SyModbusType::S16, false, 1, 1000};
//   float w = zaehler.value();   // NAN, solange kein gültiger Wert da ist
//
// Tabellen: Holding (FC3), Input (FC4), Coil (FC1), Discrete (FC2). Datentypen für Register:
// U16, S16 (ein Register), U32, S32, F32 (zwei Register; swapWords = Wortfolge CDAB statt ABCD).
// Wert = Rohwert × gain. Coils/Discrete: 0 oder 1 (isOn()).
// Nach 3 Fehlern hintereinander: ok() = false, value() = NAN, HA-Entität „nicht verfügbar“ – nie 0.
#include <SketchyardIO.h>
#include <math.h>
#include "SyModbusClient.h"

enum class SyModbusTable : uint8_t { Holding, Input, Coil, Discrete };
enum class SyModbusType : uint8_t { U16, S16, U32, S32, F32 };

class SyModbusTcp : public sy::IoItem {
public:
  SyModbusTcp(const char* host, uint16_t port = 502, uint8_t unit = 1, SyModbusTable table = SyModbusTable::Holding, uint16_t reg = 0,
              SyModbusType type = SyModbusType::U16, bool swapWords = false, float gain = 1, uint32_t intervalMs = 1000)
      : IoItem(0xFF), host_(host), port_(port), unit_(unit), table_(table), reg_(reg), type_(type), swap_(swapWords), gain_(gain),
        every_(intervalMs < MIN_INTERVAL_MS ? MIN_INTERVAL_MS : intervalMs) {}

  /** Letzter gültiger Wert (Rohwert × gain), NAN ohne gültigen Wert */
  float value() const { return v_; }
  operator float() const { return v_; }
  /** Coil/Discrete (oder Register ≠ 0) */
  bool isOn() const { return ok_ && v_ != 0; }
  /** Letzte Abfragen gültig? (false nach 3 Fehlern hintereinander) */
  bool ok() const { return ok_; }
  /** Fehler hintereinander */
  uint8_t errors() const { return fails_; }
  /** Code der letzten Modbus-Ausnahme dieser Zeile (2 = Register gibt es nicht …), 0 = keine */
  uint8_t exception() const { return exc_; }
  void setInterval(uint32_t ms) { every_ = ms < MIN_INTERVAL_MS ? MIN_INTERVAL_MS : ms; }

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

  void begin() override {}

  void update(uint32_t now) override {
    if (!conn_) conn_ = &sy::ModbusConn::get(host_, port_);
    if (waiting_) {
      sy::ModbusConn::Result r = conn_->poll(this, now);
      if (r == sy::ModbusConn::Busy) return;
      waiting_ = false;
      if (r == sy::ModbusConn::Done) {
        exc_ = 0;
        float v = decode(conn_->data());
        if (isfinite(v)) good(v);
        else bad();
      } else {
        exc_ = conn_->exception();
        bad();
      }
      return;
    }
    uint32_t wait = fails_ && every_ > RETRY_MS ? RETRY_MS : every_;
    if (started_ && now - at_ < wait) return;
    sy::ModbusConn::Send s = conn_->request(this, now, unit_, fc(), reg_, qty());
    if (s == sy::ModbusConn::Later) return;  // eine andere Zeile fragt gerade – im nächsten Zyklus
    started_ = true;
    at_ = now;
    if (s == sy::ModbusConn::Sent) waiting_ = true;
    else bad();
  }

  static constexpr uint32_t MIN_INTERVAL_MS = 100;

private:
  static constexpr uint8_t FAIL_LIMIT = 3;
  static constexpr uint32_t RETRY_MS = 2500;

  bool bits() const { return table_ == SyModbusTable::Coil || table_ == SyModbusTable::Discrete; }
  uint8_t fc() const {
    switch (table_) {
      case SyModbusTable::Coil: return 1;
      case SyModbusTable::Discrete: return 2;
      case SyModbusTable::Input: return 4;
      default: return 3;
    }
  }
  uint16_t qty() const {
    if (bits()) return 1;
    return type_ == SyModbusType::U16 || type_ == SyModbusType::S16 ? 1 : 2;
  }
  float decode(const uint8_t* d) const {
    if (bits()) return (d[0] & 1) ? 1.0f : 0.0f;
    uint16_t w0 = (uint16_t)(d[0] << 8 | d[1]);
    if (type_ == SyModbusType::U16) return (float)w0 * gain_;
    if (type_ == SyModbusType::S16) return (float)(int16_t)w0 * gain_;
    uint16_t w1 = (uint16_t)(d[2] << 8 | d[3]);
    uint32_t raw = swap_ ? ((uint32_t)w1 << 16 | w0) : ((uint32_t)w0 << 16 | w1);
    if (type_ == SyModbusType::U32) return (float)((double)raw * gain_);
    if (type_ == SyModbusType::S32) return (float)((double)(int32_t)raw * gain_);
    float f;
    memcpy(&f, &raw, sizeof(f));
    return f * gain_;
  }
  void good(float v) {
    fails_ = 0;
    ok_ = true;
    v_ = v;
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
  }
  void bad() {
    if (fails_ < 255) fails_++;
    if (fails_ == FAIL_LIMIT) {
      ok_ = false;
      v_ = NAN;
#if SY_HA
      if (haS_) haS_->setAvailability(false);
      if (haB_) haB_->setAvailability(false);
#endif
    }
  }

  const char* host_;
  uint16_t port_;
  uint8_t unit_;
  SyModbusTable table_;
  uint16_t reg_;
  SyModbusType type_;
  bool swap_;
  float gain_;
  uint32_t every_, at_ = 0;
  sy::ModbusConn* conn_ = nullptr;
  float v_ = NAN;
  uint8_t fails_ = 0, exc_ = 0;
  bool ok_ = false, waiting_ = false, started_ = false;
#if SY_HA
  HaSensor* haS_ = nullptr;
  HaBinarySensor* haB_ = nullptr;
#endif
};
