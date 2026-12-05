// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// Baustein lora: Verbindung über LoRa (SX1262, RadioLib) statt MQTT – gleiche Methoden wie sy::Mqtt, damit
// der Baustein ha unverändert läuft. Das Gateway (A12 Stufe 4) gibt alles an den Broker weiter.
// Nur EU868: Kanal muss ganz in einem Teilband liegen, Sendezeit-Wächter je Teilband (duty.h), Leistung
// höchstens die des Teilbands. Nach jedem Senden 1,5 s Empfangsfenster für Befehle (Downlink).
// Verschlüsselt und signiert (AES-128-CCM, lorawire.h); Zähler im Flash reserviert (alle 64 Pakete ein Schreiben).
// Nur ESP32 (Preferences für die Zähler). Protokoll: docs/lora-protocol.md.
#include <Arduino.h>
#include <SPI.h>
#include <RadioLib.h>
#include <Preferences.h>
#include <bootloader_random.h>
#include <esp_random.h>
#include "duty.h"
#include "loracore.h"
#include "version.h"

#ifndef FW_VERSION
#define FW_VERSION "0.0.0"
#endif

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
#define SY_LORA_RX_MS 1500  // Empfangsfenster nach jedem Senden
#endif
#ifndef SY_LORA_BATCH_MS
#define SY_LORA_BATCH_MS 2000  // so lange auf weitere Nachrichten warten (ein Rahmen statt vieler)
#endif
#ifndef SY_LORA_QUEUE
#define SY_LORA_QUEUE 4096
#endif
#ifndef SY_LORA_KEY
#error "Sketchyard lora: SY_LORA_KEY missing – key per device as !secret (32 hex digits) in the block lora"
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

class LoraLink : public Print {
public:
  using Handler = void (*)(const char* topic, const char* payload, void* ctx);

  /** Funk einrichten. Liefert einen Fehlertext (Englisch, für das Log) oder nullptr. Der Schlüssel wird nie ausgegeben. */
  const char* begin(const char* dev, const char* prefix) {
    uint8_t key[16];
    if (!hexKey(SY_LORA_KEY, key)) return "key must be 32 hex digits";
    core_.begin(dev, prefix, key);
    memset(key, 0, sizeof key);
    band_ = eu868Band(SY_LORA_FREQ_HZ, SY_LORA_BW_HZ);
    if (!band_) return "channel not inside an EU868 sub-band - sending off";
#ifdef SY_LORA_DUTY_PERMILLE
    // nur strenger als das Teilband (Test, Rücksicht auf andere Funknetze)
    duty_.setLimit(SY_LORA_DUTY_PERMILLE < band_->dutyPermille ? SY_LORA_DUTY_PERMILLE : band_->dutyPermille);
#else
    duty_.setLimit(band_->dutyPermille);
#endif
    // Sendezeit der letzten Stunde über den Neustart (RTC): eine Absturz-Schleife bleibt im Budget
    duty_.load(loraDuty, millis());
    int8_t dbm = SY_LORA_DBM < band_->maxDbm ? SY_LORA_DBM : band_->maxDbm;
    if (dbm > 22) dbm = 22;  // SX1262
    dbm_ = dbm;
    spi_.begin(SY_LORA_SCK, SY_LORA_MISO, SY_LORA_MOSI, SY_LORA_NSS);
#if SY_LORA_TCXO_MV == 0
    radio_.tcxoVoltage = RadioLibTCXOVoltage_t::VoltageNone;
#elif SY_LORA_TCXO_MV == 1600
    radio_.tcxoVoltage = RadioLibTCXOVoltage_t::Voltage1V6;
#elif SY_LORA_TCXO_MV == 1700
    radio_.tcxoVoltage = RadioLibTCXOVoltage_t::Voltage1V7;
#elif SY_LORA_TCXO_MV == 1800
    radio_.tcxoVoltage = RadioLibTCXOVoltage_t::Voltage1V8;
#elif SY_LORA_TCXO_MV == 2200
    radio_.tcxoVoltage = RadioLibTCXOVoltage_t::Voltage2V2;
#elif SY_LORA_TCXO_MV == 2400
    radio_.tcxoVoltage = RadioLibTCXOVoltage_t::Voltage2V4;
#elif SY_LORA_TCXO_MV == 2700
    radio_.tcxoVoltage = RadioLibTCXOVoltage_t::Voltage2V7;
#elif SY_LORA_TCXO_MV == 3000
    radio_.tcxoVoltage = RadioLibTCXOVoltage_t::Voltage3V0;
#elif SY_LORA_TCXO_MV == 3300
    radio_.tcxoVoltage = RadioLibTCXOVoltage_t::Voltage3V3;
#else
#error "Sketchyard lora: SY_LORA_TCXO_MV 0, 1600, 1700, 1800, 2200, 2400, 2700, 3000 or 3300"
#endif
    ConfigLoRa_t c;
    c.frequency = SY_LORA_FREQ_HZ;
    c.bandwidth = SY_LORA_BW_HZ;
    c.spreadingFactor = SY_LORA_SF;
    c.codingRate = SY_LORA_CR;
    c.syncWord = SY_LORA_SYNC;
    c.power = dbm_;
    c.preambleLength = SY_LORA_PREAMBLE;
    int16_t st = radio_.begin(c);
    if (st != RADIOLIB_ERR_NONE) {
      snprintf(err_, sizeof err_, "radio SX1262 not ready (RadioLib %d)", st);
      return err_;
    }
    radio_.setDio1Action(&loraIsr);
    radio_.standby();
    // Zähler: Epoche + Reservierung aus dem Flash (nach Neustart dort weiter), letzter angenommener Downlink.
    // Fehlt die Epoche (neues Gerät, Flash gelöscht), gibt es eine neue zufällige – damit wiederholt sich
    // keine Nonce, obwohl der Zähler wieder bei 1 beginnt (docs/lora-protocol.md).
    prefs_.begin("sy_lora", false);
    uint32_t ep = prefs_.getULong("ep", 0);
    if (!ep) {
      ep = makeEpoch();
      prefs_.remove("dn");  // Downlink-Zähler gehörte zur alten Epoche
      if (prefs_.putULong("ep", ep) != sizeof(uint32_t)) return "counter storage (NVS) not writable - sending off";
      newEpoch_ = true;
    }
    uint32_t up = prefs_.getULong("up", 1), down = prefs_.getULong("dn", 0);
    core_.setCounters(ep, up ? up : 1, down, &LoraLink::saveUp, &LoraLink::saveDown, this);
    ok_ = true;
    return nullptr;
  }
  /** Safe-Mode: Funkchip schlafen legen, nichts senden und nichts empfangen (bis zum nächsten Start). */
  void silence() {
    if (ok_) radio_.sleep();
    ok_ = false, up_ = false;
  }
  bool radioOk() const { return ok_; }
  /** Epoche wurde bei diesem Start neu angelegt (neues Gerät oder Flash gelöscht). */
  bool epochIsNew() const { return newEpoch_; }
  uint32_t epoch() const { return core_.epoch(); }
  int8_t powerDbm() const { return dbm_; }
  const Eu868Band* band() const { return band_; }

  // ---------- wie sy::Mqtt ----------
  void onMessage(Handler h, void* ctx) {
    handler_ = h;
    ctx_ = ctx;
  }
  bool connected() const { return ok_ && up_; }
  /** „Verbinden“: Funk bereit → HELLO senden. Die Gegenstelle bestätigt nichts (nur Uplink + Fenster). */
  bool connect(const char*, uint16_t, const char*, const char*, const char*, const char*, const char*) {
    if (!ok_) return false;
    up_ = true;
    core_.hello(SKETCHYARD_LIB_VERSION, FW_VERSION, millis());
    return true;
  }
  uint8_t lastRc() const { return 0; }
  bool publish(const char* topic, const char* payload, bool retain = false) {
    return connected() && core_.publish(topic, reinterpret_cast<const uint8_t*>(payload), strlen(payload), retain, millis());
  }
  bool beginPublish(const char* topic, size_t len, bool retain) { return connected() && core_.beginPublish(topic, len, retain, millis()); }
  Print* client() { return this; }
  void endPublish() { core_.endPublish(); }
  bool subscribe(const char* topic) { return connected() && core_.subscribe(topic, millis()); }
  bool unsubscribe(const char*) { return true; }  // Gateway vergisst Abos beim nächsten HELLO
  void disconnect() { up_ = false; }

  size_t write(uint8_t b) override { return core_.write(&b, 1); }
  size_t write(const uint8_t* b, size_t n) override { return core_.write(b, n); }

  /** In jedem Durchlauf: senden (wenn erlaubt), Empfangsfenster, Befehle verteilen. Blockiert nicht. */
  void loop() {
    if (!ok_) return;
    uint32_t now = millis();
    switch (st_) {
      case Idle: {
        if (now - lastDiag_ > DIAG_MS || !lastDiag_) {
          lastDiag_ = now | 1;
          if (up_) core_.diag(rssi_, snr_, duty_.usedPermilleOfBudget(now), now);
        }
        if (!core_.due(now, SY_LORA_BATCH_MS)) break;
        size_t fl = core_.stage();
        if (!fl) break;
        uint32_t air = airMs(fl);
        if (!duty_.allowed(air, now)) {
          if (!waiting_) blocked_++;
          waiting_ = true;
          if (duty_.waitMs(air, now) == 0xFFFFFFFFUL) core_.dropStaged();  // passt nie
          break;
        }
        waiting_ = false;
        size_t n = core_.seal(frame_);
        if (!n) {
          saveErr_++;  // Zähler nicht gesichert → lieber nicht senden
          break;
        }
        loraIrq = false;
        duty_.add(air, now);  // vor dem Senden verbuchen (auch wenn es scheitert)
        duty_.save(loraDuty);
        if (radio_.startTransmit(frame_, n) != RADIOLIB_ERR_NONE) {
          txErr_++;
          radio_.standby();
          break;
        }
        txAt_ = now, txAir_ = air, st_ = Tx;
        break;
      }
      case Tx:
        if (loraIrq || now - txAt_ > txAir_ * 2 + 500) {
          if (!loraIrq) txTimeout_++;  // kein „gesendet“ vom Funkchip
          loraIrq = false;
          radio_.finishTransmit();
          radio_.startReceive();
          rxUntil_ = millis() + SY_LORA_RX_MS;
          st_ = Rx;
        }
        break;
      case Rx:
        if (loraIrq) {
          loraIrq = false;
          size_t len = radio_.getPacketLength();
          if (len && len <= lora::MAX_FRAME && radio_.readData(rx_, len) == RADIOLIB_ERR_NONE) {
            float r = radio_.getRSSI(), s = radio_.getSNR();
            if (core_.receive(rx_, len, handler_, ctx_) == Core::RX_OK) {
              rssi_ = (int8_t)(r < -128 ? -128 : r > 0 ? 0 : r);
              snr_ = s;
              lastDown_ = millis() | 1;
            }
          }
          radio_.startReceive();
        }
        if ((int32_t)(millis() - rxUntil_) >= 0) {
          radio_.standby();
          st_ = Idle;
        }
        break;
    }
  }

  // ---------- Diagnose ----------
  /** Verbrauchte Sendezeit der letzten Stunde in ‰ des erlaubten Budgets (1000 = voll, Senden wartet). */
  uint16_t airtimePermille() { return duty_.usedPermilleOfBudget(millis()); }
  /** Wie oft Senden auf Sendezeit warten musste. */
  uint32_t blocked() const { return blocked_; }
  /** Verworfene Downlinks (falscher Schlüssel, verändert, Wiederholung). */
  uint32_t rejected() const { return core_.rejected(); }
  /** Verworfene Nachrichten (Warteschlange voll). */
  uint32_t dropped() const { return core_.drops(); }
  uint32_t sent() const { return core_.sent(); }
  int8_t lastRssi() const { return rssi_; }
  float lastSnr() const { return snr_; }
  /** Millis des letzten gültigen Downlinks (0 = noch keiner). */
  uint32_t lastDownlink() const { return lastDown_; }
  bool waiting() const { return waiting_; }
  /** Nächster Uplink-Zähler (Test: läuft nach Neustart weiter, nie doppelt). */
  uint32_t upCounter() const { return core_.upCounter(); }
  /** Fehler: Senden nicht gestartet / kein „gesendet“ vom Chip / Zähler nicht gesichert. */
  uint32_t txErrors() const { return txErr_; }
  uint32_t txTimeouts() const { return txTimeout_; }
  uint32_t saveErrors() const { return saveErr_; }
  uint32_t budgetMs() const { return duty_.budgetMs(); }
  uint32_t usedMs() { return duty_.usedMs(millis()); }

private:
  using Core = lora::Core<SY_LORA_QUEUE>;
  static constexpr uint32_t DIAG_MS = 600000UL;  // DIAG alle 10 min
  enum State : uint8_t { Idle, Tx, Rx };
  SPIClass spi_{HSPI};
  SX1262 radio_{new Module(SY_LORA_NSS, SY_LORA_DIO1, SY_LORA_RST, SY_LORA_BUSY, spi_)};
  Preferences prefs_;
  Core core_;
  DutyCycle duty_{0};
  const Eu868Band* band_ = nullptr;
  Handler handler_ = nullptr;
  void* ctx_ = nullptr;
  bool ok_ = false, up_ = false, waiting_ = false, newEpoch_ = false;
  int8_t dbm_ = 0, rssi_ = 0;
  float snr_ = 0;
  State st_ = Idle;
  uint32_t txAt_ = 0, txAir_ = 0, rxUntil_ = 0, lastDiag_ = 0, lastDown_ = 0;
  uint32_t blocked_ = 0, txErr_ = 0, saveErr_ = 0, txTimeout_ = 0;
  uint8_t frame_[lora::MAX_FRAME], rx_[lora::MAX_FRAME];
  char err_[48];
  uint32_t airMs(size_t len) { return (uint32_t)((radio_.getTimeOnAir(len) + 999) / 1000); }
  static bool saveUp(uint32_t v, void* ctx) { return static_cast<LoraLink*>(ctx)->prefs_.putULong("up", v) == sizeof(uint32_t); }
  static bool saveDown(uint32_t v, void* ctx) { return static_cast<LoraLink*>(ctx)->prefs_.putULong("dn", v) == sizeof(uint32_t); }
  /** Zufällige Epoche ≠ 0: Hardware-Zufall des ESP32 (Rauschquelle eingeschaltet, Funk ist aus) gemischt
   *  mit dem Breitband-Rauschen des Funkchips. */
  uint32_t makeEpoch() {
    bootloader_random_enable();
    uint32_t e = 0;
    for (int i = 0; i < 4; i++) e ^= esp_random();
    bootloader_random_disable();
    for (int i = 0; i < 4; i++) e ^= (uint32_t)radio_.randomByte() << (8 * i);
    return e ? e : 1;
  }
  static bool hexKey(const char* s, uint8_t k[16]) {
    if (strlen(s) != 32) return false;
    for (int i = 0; i < 32; i++) {
      char c = s[i];
      int v = c >= '0' && c <= '9' ? c - '0' : c >= 'a' && c <= 'f' ? c - 'a' + 10 : c >= 'A' && c <= 'F' ? c - 'A' + 10 : -1;
      if (v < 0) return false;
      if (i & 1)
        k[i / 2] |= (uint8_t)v;
      else
        k[i / 2] = (uint8_t)(v << 4);
    }
    return true;
  }
};

}  // namespace sy
