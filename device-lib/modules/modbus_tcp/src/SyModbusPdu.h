// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// Modbus-PDU (nur lesen: FC1/2/3/4) – gemeinsam für Modbus TCP (Modul modbus_tcp) und Modbus RTU.
// Anfrage bauen, Byte-Zahl der Antwort, Wert aus den Antwortdaten lesen. Ohne Arduino (Host-Test).
#include <math.h>
#include <stddef.h>
#include <stdint.h>
#include <string.h>

/** Tabelle: Holding (FC3), Input (FC4), Coil (FC1), Discrete (FC2) */
enum class SyModbusTable : uint8_t { Holding, Input, Coil, Discrete };
/** Datentyp: U16/S16 = ein Register, U32/S32/F32 = zwei Register */
enum class SyModbusType : uint8_t { U16, S16, U32, S32, F32 };

namespace sy {
namespace mb {

inline bool isBits(SyModbusTable t) { return t == SyModbusTable::Coil || t == SyModbusTable::Discrete; }

/** Funktionscode der Tabelle */
inline uint8_t fcOf(SyModbusTable t) {
  switch (t) {
    case SyModbusTable::Coil: return 1;
    case SyModbusTable::Discrete: return 2;
    case SyModbusTable::Input: return 4;
    default: return 3;
  }
}

/** Anzahl Register/Bits einer Zeile */
inline uint16_t qtyOf(SyModbusTable t, SyModbusType ty) {
  if (isBits(t)) return 1;
  return ty == SyModbusType::U16 || ty == SyModbusType::S16 ? 1 : 2;
}

/** Erwartete Byte-Zahl der Daten in der Antwort (Byte nach dem Funktionscode) */
inline uint8_t dataBytes(uint8_t fc, uint16_t qty) { return fc <= 2 ? (uint8_t)((qty + 7) / 8) : (uint8_t)(qty * 2); }

/** Lese-PDU (Funktion, Adresse, Anzahl) – 5 Byte */
inline size_t readPdu(uint8_t* p, uint8_t fc, uint16_t addr, uint16_t qty) {
  p[0] = fc;
  p[1] = addr >> 8;
  p[2] = addr & 0xFF;
  p[3] = qty >> 8;
  p[4] = qty & 0xFF;
  return 5;
}

/** Wert aus den Antwortdaten: Coil/Discrete 0/1, Register × gain (swap = Wortfolge CDAB). */
inline float decode(const uint8_t* d, SyModbusTable t, SyModbusType ty, bool swap, float gain) {
  if (isBits(t)) return (d[0] & 1) ? 1.0f : 0.0f;
  uint16_t w0 = (uint16_t)(d[0] << 8 | d[1]);
  if (ty == SyModbusType::U16) return (float)w0 * gain;
  if (ty == SyModbusType::S16) return (float)(int16_t)w0 * gain;
  uint16_t w1 = (uint16_t)(d[2] << 8 | d[3]);
  uint32_t raw = swap ? ((uint32_t)w1 << 16 | w0) : ((uint32_t)w0 << 16 | w1);
  if (ty == SyModbusType::U32) return (float)((double)raw * gain);
  if (ty == SyModbusType::S32) return (float)((double)(int32_t)raw * gain);
  float f;
  memcpy(&f, &raw, sizeof(f));
  return f * gain;
}

/** Letzter Wert einer Zeile: gültig bis FAIL_LIMIT Fehler in Folge, dann NAN und „nicht verfügbar“ – nie 0.
 *  Ein einzelner verlorener Rahmen lässt den letzten Wert stehen. */
struct Reading {
  static constexpr uint8_t FAIL_LIMIT = 3;
  float v = NAN;
  uint8_t fails = 0;
  bool ok = false;
  void good(float x) {
    fails = 0;
    ok = true;
    v = x;
  }
  /** Fehler zählen; true genau beim Wechsel auf ungültig */
  bool bad() {
    if (fails < 255) fails++;
    if (fails != FAIL_LIMIT) return false;
    ok = false;
    v = NAN;
    return true;
  }
};

}  // namespace mb
}  // namespace sy
