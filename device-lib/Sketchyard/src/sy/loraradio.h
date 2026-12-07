// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// Funkchip SX1262 (RadioLib) für die Bausteine lora (Gerät, lora.h) und lora_gateway (loragw_radio.h):
// Funkwerte mit Standard, Pins, Einrichten mit TCXO. Nur EU868 (duty.h prüft Teilband und Leistung).
#include <Arduino.h>
#include <SPI.h>
#include <RadioLib.h>
#include <esp_rtc_time.h>  // esp_rtc_get_time_us(): läuft im Tiefschlaf weiter (Sendezeit-Wächter, A26)
#include "duty.h"

#if !defined(ESP32)
#error "Sketchyard lora: only ESP32 boards in this version"
#endif

#ifndef SY_LORA_FREQ_HZ
#define SY_LORA_FREQ_HZ 869525000UL
#endif
#ifndef SY_LORA_BW_HZ
#define SY_LORA_BW_HZ 125000UL
#endif
#ifndef SY_LORA_SF
#define SY_LORA_SF 7
#endif
#ifndef SY_LORA_CR
#define SY_LORA_CR 6  // 4/6
#endif
#ifndef SY_LORA_SYNC
#define SY_LORA_SYNC 0x12  // privat (SX126x: 0x1424)
#endif
#ifndef SY_LORA_TCXO_MV
#define SY_LORA_TCXO_MV 1800  // 0 = Quarz ohne TCXO
#endif
#ifndef SY_LORA_DBM
#define SY_LORA_DBM 22
#endif
#ifndef SY_LORA_PREAMBLE
#define SY_LORA_PREAMBLE 8
#endif
#ifndef SY_LORA_RX_MS
#define SY_LORA_RX_MS 1500  // Empfangsfenster des Geräts nach jedem Senden
#endif
// Pins: Standard = Heltec Wireless Tracker / WiFi LoRa 32 V3 (ESP32-S3 + SX1262)
#ifndef SY_LORA_NSS
#define SY_LORA_NSS 8
#endif
#ifndef SY_LORA_SCK
#define SY_LORA_SCK 9
#endif
#ifndef SY_LORA_MOSI
#define SY_LORA_MOSI 10
#endif
#ifndef SY_LORA_MISO
#define SY_LORA_MISO 11
#endif
#ifndef SY_LORA_RST
#define SY_LORA_RST 12
#endif
#ifndef SY_LORA_BUSY
#define SY_LORA_BUSY 13
#endif
#ifndef SY_LORA_DIO1
#define SY_LORA_DIO1 14
#endif

namespace sy {

extern volatile bool loraIrq;  // sy_lora_isr.cpp
void loraIsr();
extern DutySnap loraDuty;  // sy_lora_isr.cpp, RTC-Speicher

/** Leistung: höchstens die des Teilbands und die des SX1262 (22 dBm). */
inline int8_t loraDbm(const Eu868Band* band) {
  int8_t dbm = SY_LORA_DBM < band->maxDbm ? SY_LORA_DBM : band->maxDbm;
  return dbm > 22 ? 22 : dbm;
}

/** Funkchip einrichten (SPI, TCXO, Funkwerte, Interrupt). RadioLib-Status (0 = gut). */
inline int16_t loraRadioBegin(SX1262& radio, SPIClass& spi, int8_t dbm) {
  spi.begin(SY_LORA_SCK, SY_LORA_MISO, SY_LORA_MOSI, SY_LORA_NSS);
#if SY_LORA_TCXO_MV == 0
  radio.tcxoVoltage = RadioLibTCXOVoltage_t::VoltageNone;
#elif SY_LORA_TCXO_MV == 1600
  radio.tcxoVoltage = RadioLibTCXOVoltage_t::Voltage1V6;
#elif SY_LORA_TCXO_MV == 1700
  radio.tcxoVoltage = RadioLibTCXOVoltage_t::Voltage1V7;
#elif SY_LORA_TCXO_MV == 1800
  radio.tcxoVoltage = RadioLibTCXOVoltage_t::Voltage1V8;
#elif SY_LORA_TCXO_MV == 2200
  radio.tcxoVoltage = RadioLibTCXOVoltage_t::Voltage2V2;
#elif SY_LORA_TCXO_MV == 2400
  radio.tcxoVoltage = RadioLibTCXOVoltage_t::Voltage2V4;
#elif SY_LORA_TCXO_MV == 2700
  radio.tcxoVoltage = RadioLibTCXOVoltage_t::Voltage2V7;
#elif SY_LORA_TCXO_MV == 3000
  radio.tcxoVoltage = RadioLibTCXOVoltage_t::Voltage3V0;
#elif SY_LORA_TCXO_MV == 3300
  radio.tcxoVoltage = RadioLibTCXOVoltage_t::Voltage3V3;
#else
#error "Sketchyard lora: SY_LORA_TCXO_MV 0, 1600, 1700, 1800, 2200, 2400, 2700, 3000 or 3300"
#endif
  ConfigLoRa_t c;
  c.frequency = SY_LORA_FREQ_HZ;
  c.bandwidth = SY_LORA_BW_HZ;
  c.spreadingFactor = SY_LORA_SF;
  c.codingRate = SY_LORA_CR;
  c.syncWord = SY_LORA_SYNC;
  c.power = dbm;
  c.preambleLength = SY_LORA_PREAMBLE;
  int16_t st = radio.begin(c);
  if (st != RADIOLIB_ERR_NONE) return st;
  radio.setDio1Action(&loraIsr);
  return RADIOLIB_ERR_NONE;
}

/** Sendezeit eines Rahmens in ms (aufgerundet). */
inline uint32_t loraAirMs(SX1262& radio, size_t len) { return (uint32_t)((radio.getTimeOnAir(len) + 999) / 1000); }

}  // namespace sy
