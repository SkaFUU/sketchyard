// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// Baustein lora_gateway: SX1262 im Dauerempfang, Uplinks der Funkgeräte an den Broker (loragw.h), Befehle als
// Downlink im Empfangsfenster des Geräts – nur innerhalb der eigenen Sendezeit (duty.h, EU868). Zustand der
// Geräte (Epochen, letzter Zähler, Downlink-Epoche, Abos) im Flash (NVS "sy_lgw"). Nur EIN Gateway je
// Geräteschlüssel.
#include "loraradio.h"
#include <Preferences.h>
#include <esp_random.h>
#include <esp_app_desc.h>
#include "loragw.h"
#include "mqtt.h"

#ifndef SY_LORA_GW_N
#error "Sketchyard lora_gateway: device list missing (SY_LORA_GW_N)"
#endif
#ifndef SY_LORA_GW_OFFLINE_S
#define SY_LORA_GW_OFFLINE_S 1800  // 3 Diagnose-Intervalle des Geräts ohne Uplink → offline
#endif
#ifndef SY_LORA_GW_REPLY_MS
#define SY_LORA_GW_REPLY_MS 200  // Abstand nach dem Uplink: Gerät schaltet erst auf Empfang
#endif
#ifndef SY_LORA_GW_CMD_TTL_S
#define SY_LORA_GW_CMD_TTL_S 3600  // 1.3: so lange wird ein Befehl ohne Bestätigung wiederholt (s, 0 = bis er ankommt)
#endif
static_assert(SY_LORA_GW_CMD_TTL_S >= 0 && SY_LORA_GW_CMD_TTL_S <= 604800, "SY_LORA_GW_CMD_TTL_S: 0..604800");
#ifndef SY_LORA_GW_RCAP
#define SY_LORA_GW_RCAP 4096  // größte zusammengesetzte Nachricht je Gerät (HA-Discovery)
#endif
// Alle Plätze liegen statisch im RAM (kein Speicher zur Laufzeit). Je Chip:
// - SY_LORA_GW_SLOTS_MAX = Plätze (Liste + Lernplätze), die bei Standardgrößen in SY_LORA_GW_RAM_MAX passen;
//   beim Bauen geprüft: SLOTS_MAX passt, einer mehr nicht.
// - SY_LORA_GW_DYN_DEFAULT = Lernplätze mit Netzschlüssel, wenn SY_LORA_GW_DYN nicht gesetzt ist.
// Die App liest diese Zeilen je Chip: Listengeräte höchstens SLOTS_MAX − Lernplätze.
// Werte gemessen (core 3.3.12, Gateway mit network/ha/ota): Platz etwa 6400 B, Sockel etwa 5400 B; mehr Plätze linken
// nicht (dram0_0_seg). ESP32 und ESP32-S2 nur gebaut, nicht auf Hardware getestet.
#if defined(CONFIG_IDF_TARGET_ESP32S2)
#define SY_LORA_GW_DYN_DEFAULT 3  // ESP32-S2
#elif defined(CONFIG_IDF_TARGET_ESP32)
#define SY_LORA_GW_DYN_DEFAULT 4  // ESP32
#else
#define SY_LORA_GW_DYN_DEFAULT 8  // ESP32-S3, ESP32-C3
#endif
#ifndef SY_LORA_GW_RAM_MAX
#if defined(CONFIG_IDF_TARGET_ESP32S2)
#define SY_LORA_GW_RAM_MAX 45056
#define SY_LORA_GW_SLOTS_MAX 6  // ESP32-S2
#elif defined(CONFIG_IDF_TARGET_ESP32)
#define SY_LORA_GW_RAM_MAX 65536
#define SY_LORA_GW_SLOTS_MAX 9  // ESP32
#else
#define SY_LORA_GW_RAM_MAX 122880
#define SY_LORA_GW_SLOTS_MAX 18  // ESP32-S3, ESP32-C3
#endif
#endif
// A31: Netzschlüssel (Hauptschlüssel, 32 Hex, !secret) → das Gateway lernt Geräte mit abgeleitetem Schlüssel
// auf SY_LORA_GW_DYN statisch reservierten Plätzen. Ohne Netzschlüssel: keine Plätze, kein Lernen.
#ifdef SY_LORA_GW_NETKEY
#ifndef SY_LORA_GW_DYN
#define SY_LORA_GW_DYN SY_LORA_GW_DYN_DEFAULT
#endif
#else
#undef SY_LORA_GW_DYN
#define SY_LORA_GW_DYN 0
#endif
// A33: Netz-ID eines Gateways ohne Netzschlüssel (die App erzeugt sie einmal, lora_gateway.net_id); mit
// Netzschlüssel rechnet das Gateway sie selbst. 0 = nur Geräte mit Netz-ID 0 (und v1).
#ifndef SY_LORA_GW_NET_ID
#define SY_LORA_GW_NET_ID 0
#endif
static_assert(SY_LORA_GW_NET_ID >= 0 && SY_LORA_GW_NET_ID <= 0xFFFF, "Sketchyard lora_gateway: SY_LORA_GW_NET_ID 0..65535");
#if SY_LORA_GW_N <= 0 && SY_LORA_GW_DYN <= 0
#error "Sketchyard lora_gateway: no devices - list devices or set a network key (lora_gateway.net_key)"
#endif

namespace sy {

extern volatile uint32_t loraIrqMs;  // sy_lora_isr.cpp: Zeitpunkt des letzten Interrupts

class LoraGateway : public lora::GwIo {
public:
  using Core = lora::Gateway<(SY_LORA_GW_N > 0 ? SY_LORA_GW_N : 0), SY_LORA_GW_RCAP, SY_LORA_GW_DYN>;
  static_assert(sizeof(Core) <= SY_LORA_GW_RAM_MAX,
                "Sketchyard lora_gateway: device slots (list + learned) need too much RAM for this board - "
                "fewer devices in the list (switch them to network: <gateway>) or fewer learn slots (SY_LORA_GW_DYN)");
#ifdef SY_LORA_GW_SLOTS_MAX
  // Grenze für die App genau (Standardgrößen): SLOTS_MAX Plätze passen, einer mehr nicht – gleich, wie sie
  // sich auf Liste und Lernplätze verteilen
  static_assert(sizeof(lora::Gateway<SY_LORA_GW_SLOTS_MAX, 4096, 0>) <= SY_LORA_GW_RAM_MAX &&
                    sizeof(lora::Gateway<SY_LORA_GW_SLOTS_MAX - 1, 4096, 1>) <= SY_LORA_GW_RAM_MAX &&
                    sizeof(lora::Gateway<SY_LORA_GW_SLOTS_MAX + 1, 4096, 0>) > SY_LORA_GW_RAM_MAX,
                "Sketchyard intern: SY_LORA_GW_SLOTS_MAX does not match SY_LORA_GW_RAM_MAX");
#if SY_LORA_GW_RCAP <= 4096
  static_assert((SY_LORA_GW_N > 0 ? SY_LORA_GW_N : 0) + SY_LORA_GW_DYN <= SY_LORA_GW_SLOTS_MAX,
                "Sketchyard lora_gateway: too many device slots for this board (list + learn slots) - "
                "switch list devices to network: <gateway> or use fewer learn slots (SY_LORA_GW_DYN)");
#endif
#endif

  /** Funk einrichten, Zustand laden. Fehlertext (Englisch, Log) oder nullptr. Schlüssel nie im Log.
   *  netKey = Hauptschlüssel (A31) oder nullptr. */
  const char* begin(Mqtt& m, const lora::GwDevice* devs, size_t n, const char* gw, const char* gwHaId, const char* prefix, bool de,
                    const char* netKey = nullptr) {
    m_ = &m;
    core_.begin(devs, n, gw, gwHaId, prefix, this, de, netKey, (uint16_t)SY_LORA_GW_NET_ID);
    core_.setCommandTtl(SY_LORA_GW_CMD_TTL_S * 1000UL);
    for (size_t i = 0; i < core_.count(); i++)
      if (!core_.keyOk(i)) {
        snprintf(err_, sizeof err_, "key of %s must be 32 hex digits", core_.name(i));
        return err_;
      }
    if (core_.netKeyBad()) return "network key must be 32 hex digits";
    band_ = eu868Band(SY_LORA_FREQ_HZ, SY_LORA_BW_HZ);
    if (!band_) return "channel not inside an EU868 sub-band - radio off";
#ifdef SY_LORA_DUTY_PERMILLE
    duty_.setLimit(SY_LORA_DUTY_PERMILLE < band_->dutyPermille ? SY_LORA_DUTY_PERMILLE : band_->dutyPermille);
#else
    duty_.setLimit(band_->dutyPermille);
#endif
    duty_.load(loraDuty, millis(), esp_rtc_get_time_us());
    if (!prefs_.begin("sy_lgw", false)) return "state storage (NVS) not available - radio off";
    for (size_t i = 0; i < core_.count(); i++) load(i);
    loadNet();
    dbm_ = loraDbm(band_);
    int16_t st = loraRadioBegin(radio_, spi_, dbm_);
    if (st != RADIOLIB_ERR_NONE) {
      snprintf(err_, sizeof err_, "radio SX1262 not ready (RadioLib %d)", st);
      return err_;
    }
    loraIrq = false;
    if (radio_.startReceive() != RADIOLIB_ERR_NONE) return "radio does not receive";
    ok_ = true;
    return nullptr;
  }
  void silence() {
    if (ok_) radio_.sleep();
    ok_ = false;
  }
  bool radioOk() const { return ok_; }
  int8_t powerDbm() const { return dbm_; }
  const Eu868Band* band() const { return band_; }
  Core& core() { return core_; }

  /** Nach jedem Verbinden mit dem Broker. */
  void connected() { core_.connected(); }
  /** Nachricht vom Broker: true = Befehl für ein Funkgerät (vorgemerkt). */
  bool message(const char* topic, const char* payload) { return core_.message(topic, payload, millis()); }
  /** A31: nächstes Ereignis fürs Log (nur devId, nie Schlüssel/Nonce/MAC). */
  bool takeEvent(Core::Ev& ev, uint32_t& dev) { return core_.takeEvent(ev, dev); }
  /** A31: Sperrliste wurde beim Start geleert (SY_LORA_GW_CLEAR_BLOCKS, einmal je Firmware) / Anzahl dabei. */
  bool blocksCleared() const { return cleared_; }
  size_t blocksClearedCount() const { return clearedN_; }

  /** In jedem Durchlauf. Blockiert nicht. */
  void loop() {
    if (!ok_) return;
    uint32_t now = millis();
    if (!m_->connected()) core_.disconnected();  // vor dem Empfang: was ab jetzt kommt, geht nicht an den Broker
    switch (st_) {
      case Rx:
        if (!loraIrq) break;
        loraIrq = false;
        {
          uint32_t at = loraIrqMs;
          size_t len = radio_.getPacketLength();
          int16_t rs = radio_.readData(rx_, len <= lora::MAX_FRAME ? len : 0);
          float rssi = radio_.getRSSI(), snr = radio_.getSNR();
          if (rs == RADIOLIB_ERR_NONE && len && len <= lora::MAX_FRAME) {
            frames_++;
            Core::Rx r = core_.receive(rx_, len, (int16_t)rssi, snr, now);
            if (r >= 0) planReply(at);
          } else
            crcErr_++;
        }
        if (st_ == Rx) radio_.startReceive();
        break;
      case Wait:
        if (now - rxAt_ < SY_LORA_GW_REPLY_MS) break;
        if (now - rxAt_ + txAir_ + 100 > SY_LORA_RX_MS) {  // Schleife war zu langsam: Fenster des Geräts zu
          late_++;
          core_.replyDone(false);  // Befehle bleiben für das nächste Fenster
          st_ = Rx;
          radio_.startReceive();
          break;
        }
        loraIrq = false;
        duty_.add(txAir_, now);  // vor dem Senden verbuchen
        duty_.save(loraDuty, now, esp_rtc_get_time_us());
        if (radio_.startTransmit(frame_, txLen_) != RADIOLIB_ERR_NONE) {
          txErr_++;
          core_.replyDone(false);
          st_ = Rx;
          radio_.startReceive();
          break;
        }
        txAt_ = now, st_ = Tx;
        break;
      case Tx:
        if (loraIrq || now - txAt_ > txAir_ * 2 + 500) {
          if (!loraIrq) txTimeout_++;
          core_.replyDone(loraIrq);  // ohne „fertig“ vom Funkchip: Befehle noch einmal senden
          loraIrq = false;
          radio_.finishTransmit();
          radio_.startReceive();
          st_ = Rx;
        }
        break;
    }
    core_.loop(now, SY_LORA_GW_OFFLINE_S * 1000UL);
  }

  // ---------- Diagnose ----------
  uint16_t airtimePermille() { return duty_.usedPermilleOfBudget(millis()); }
  uint32_t frames() const { return frames_; }
  uint32_t foreign() const { return core_.foreign(); }
  /** A33: fremdes Netz / eigenes Netz, unbekannt (Teilmengen von foreign). */
  uint32_t foreignNet() const { return core_.foreignNet(); }
  uint32_t ownUnknown() const { return core_.ownUnknown(); }
  uint32_t crcErrors() const { return crcErr_; }
  /** Antworten, die nicht gingen: Sendezeit aufgebraucht / Fenster des Geräts zu kurz / zu spät. */
  uint32_t blocked() const { return blocked_; }
  uint32_t tooLong() const { return tooLong_; }
  uint32_t late() const { return late_; }
  uint32_t saveErrors() const { return core_.saveErrors(); }

  // ---------- 1.2: Funkgeräte für den Sketch (node.loraGateway(), z. B. Anzeige am Gateway) ----------
  /** Alle Plätze für Funkgeräte (Liste + gelernt); deviceName(i) ist bei einem freien Platz leer. */
  size_t devices() const { return core_.slots(); }
  /** Platz des zuletzt gehörten Geräts, -1 = seit dem Start noch keines. */
  int lastDevice() const { return core_.lastDevice(); }
  /** Anzeigename wie in Home Assistant, "" = Platz frei oder Gerät noch ohne Namen. */
  const char* deviceName(int i) const { return valid(i) ? core_.label((size_t)i) : ""; }
  /** Empfang des letzten Pakets (dBm, dB); 0 = seit dem Start nicht gehört. */
  int16_t deviceRssi(int i) const { return valid(i) ? core_.rssi((size_t)i) : 0; }
  float deviceSnr(int i) const { return valid(i) ? core_.snr((size_t)i) : 0; }
  /** Sekunden seit dem letzten Paket, 0xFFFFFFFF = seit dem Start nicht gehört. */
  uint32_t deviceAge(int i) const { return valid(i) ? core_.ageS((size_t)i, millis()) : 0xFFFFFFFFu; }

  // ---------- GwIo ----------
  bool publish(const char* topic, const uint8_t* p, size_t len, bool retain) override {
    if (!m_->beginPublish(topic, len, retain)) return false;
    size_t w = m_->client()->write(p, len);
    m_->endPublish();
    return w == len;
  }
  bool subscribe(const char* topic) override { return m_->subscribe(topic); }
  bool saveGuard(uint32_t dev, const lora::UpGuard::State& s) override { return prefs_.putBytes(key('g', dev), &s, sizeof s) == sizeof s; }
  bool saveCounter(uint32_t dev, uint32_t epoch, uint32_t ctr, uint32_t downEpoch) override {
    uint32_t v[3] = {epoch, ctr, downEpoch};
    return prefs_.putBytes(key('c', dev), v, sizeof v) == sizeof v;
  }
  // WLAN läuft → esp_random() liefert echte Zufallszahlen (RF-Rauschen); den Funkchip nicht fragen,
  // er steht gerade im Empfang.
  uint32_t random32() override { return esp_random(); }
  bool saveSubs(uint32_t dev, const char* buf, size_t len) override {
    if (!len) return prefs_.remove(key('s', dev)) || !prefs_.isKey(key('s', dev));
    return prefs_.putBytes(key('s', dev), buf, len) == len;
  }
  // A31: geschrieben nur beim Lernen (Namen melden), Sperren, Entsperren, Vergessen – nie je Paket.
  bool loadGuard(uint32_t dev, lora::UpGuard::State& g) override {
    return prefs_.isKey(key('g', dev)) && prefs_.getBytes(key('g', dev), &g, sizeof g) == sizeof g;
  }
  bool loadCounter(uint32_t dev, uint32_t& epoch, uint32_t& ctr, uint32_t& downEpoch) override {
    uint32_t c[3];
    if (!prefs_.isKey(key('c', dev)) || prefs_.getBytes(key('c', dev), c, sizeof c) != sizeof c) return false;
    epoch = c[0], ctr = c[1], downEpoch = c[2];
    return true;
  }
  bool saveDyn(uint32_t dev, const char* rec, size_t len) override {
    if (!len) return prefs_.remove(key('n', dev)) || !prefs_.isKey(key('n', dev));
    return prefs_.putBytes(key('n', dev), rec, len) == len;
  }
  bool saveDynList(const uint32_t* ids, size_t n) override {
    if (!n) return prefs_.remove("dyn") || !prefs_.isKey("dyn");
    return prefs_.putBytes("dyn", ids, n * sizeof *ids) == n * sizeof *ids;
  }
  bool saveVer(uint32_t dev, uint8_t v) override { return prefs_.putBytes(key('v', dev), &v, 1) == 1; }
  // 1.1.1: eigener Eintrag, den ältere Versionen nicht kennen und nicht lesen (zurück auf 1.1.0 geht)
  bool saveMiss(uint32_t dev, uint8_t v) override {
    if (!v) return prefs_.remove(key('m', dev)) || !prefs_.isKey(key('m', dev));
    return prefs_.putBytes(key('m', dev), &v, 1) == 1;
  }
  bool saveBlocks(const uint32_t* ids, size_t n) override {
    if (!n) return prefs_.remove("blk") || !prefs_.isKey("blk");
    return prefs_.putBytes("blk", ids, n * sizeof *ids) == n * sizeof *ids;
  }

private:
  enum State : uint8_t { Rx, Wait, Tx };
  SPIClass spi_{HSPI};
  SX1262 radio_{new Module(SY_LORA_NSS, SY_LORA_DIO1, SY_LORA_RST, SY_LORA_BUSY, spi_)};
  Preferences prefs_;
  Mqtt* m_ = nullptr;
  Core core_;
  DutyCycle duty_{0};
  const Eu868Band* band_ = nullptr;
  bool ok_ = false, cleared_ = false;
  size_t clearedN_ = 0;
  int8_t dbm_ = 0;
  State st_ = Rx;
  uint32_t rxAt_ = 0, txAt_ = 0, txAir_ = 0;
  size_t txLen_ = 0;
  uint32_t frames_ = 0, crcErr_ = 0, blocked_ = 0, tooLong_ = 0, late_ = 0, txErr_ = 0, txTimeout_ = 0;
  uint8_t rx_[lora::MAX_FRAME], frame_[lora::MAX_FRAME];
  char err_[64];
  char key_[12];

  bool valid(int i) const { return i >= 0 && (size_t)i < core_.slots() && core_.used((size_t)i) && core_.bound((size_t)i); }
  const char* key(char c, uint32_t dev) {
    snprintf(key_, sizeof key_, "%c%08lx", c, (unsigned long)dev);
    return key_;
  }
  void load(size_t i) {
    uint8_t v = 0;  // A33: Listenplatz auf v2 festgelegt → Stand unter der devId v2
    if (i < core_.count() && prefs_.isKey(key('v', core_.id(i))) && prefs_.getBytes(key('v', core_.id(i)), &v, 1) == 1) core_.restoreVer(i, v);
    uint32_t id = core_.storeId(i);
    lora::UpGuard::State g;
    bool hasG = prefs_.getBytes(key('g', id), &g, sizeof g) == sizeof g;
    uint32_t c[3] = {0, 0, 0};  // Epoche, Zähler, Downlink-Epoche
    if (prefs_.isKey(key('c', id))) prefs_.getBytes(key('c', id), c, sizeof c);
    static char subs[Core::SUBS];
    size_t sl = prefs_.isKey(key('s', id)) ? prefs_.getBytes(key('s', id), subs, sizeof subs) : 0;
    core_.restore(i, hasG ? &g : nullptr, c[0], c[1], c[2], subs, sl);
    uint8_t m = 0;
    if (prefs_.isKey(key('m', id)) && prefs_.getBytes(key('m', id), &m, 1) != 1) m = 1;
    core_.restoreMiss(i, m);
  }
  /** A31: Sperrliste und gelernte Geräte laden. SY_LORA_GW_CLEAR_BLOCKS leert die Sperrliste einmal je
   *  Firmware-Abbild (Notausgang ohne Netzschlüssel: „Sperrliste leeren“ in der App, Gateway neu bauen). */
  void loadNet() {
    static uint32_t ids[Core::BLOCKS > SY_LORA_GW_DYN ? Core::BLOCKS : SY_LORA_GW_DYN];
    size_t n = prefs_.isKey("blk") ? prefs_.getBytes("blk", ids, Core::BLOCKS * sizeof *ids) / sizeof *ids : 0;
#ifdef SY_LORA_GW_CLEAR_BLOCKS
    const uint8_t* sha = esp_app_get_description()->app_elf_sha256;
    uint8_t done[8] = {};
    bool same = prefs_.getBytes("clr", done, sizeof done) == sizeof done && !memcmp(done, sha, sizeof done);
    if (!same) {
      cleared_ = true, clearedN_ = n;
      n = 0;
      prefs_.remove("blk");
      prefs_.putBytes("clr", sha, sizeof done);
    }
#endif
    core_.restoreBlocks(ids, n);
    if (!core_.netKeyOk()) return;  // ohne Netzschlüssel keine gelernten Geräte (Einträge bleiben im Flash)
    n = prefs_.isKey("dyn") ? prefs_.getBytes("dyn", ids, SY_LORA_GW_DYN * sizeof *ids) / sizeof *ids : 0;
    static char rec[Core::NAME + Core::LABEL + Core::HAID + 2];
    for (size_t k = 0; k < n; k++) {
      size_t rl = prefs_.isKey(key('n', ids[k])) ? prefs_.getBytes(key('n', ids[k]), rec, sizeof rec) : 0;
      int s = rl ? core_.restoreDyn(ids[k], rec, rl) : -1;
      if (s >= 0) load((size_t)s);
    }
  }
  /** Antwort im Fenster des Geräts einplanen – oder auslassen (Sendezeit, Fenster zu kurz). */
  void planReply(uint32_t rxAt) {
    uint32_t now = millis();
    // 1.3: So oft darf jedes Gerät nach Befehlen fragen – je mehr Geräte, desto seltener (Sendezeit des Gateways)
    core_.setPollS(gatewayPollS(duty_.budgetMs(), loraAirMs(radio_, lora::HDR + lora::ACK_DOWN + lora::TAG), (uint32_t)core_.active()));
    size_t fl = core_.stageReply();
    if (!fl) return;  // nichts wartet
    uint32_t air = loraAirMs(radio_, fl);
    if (SY_LORA_GW_REPLY_MS + air + 100 > SY_LORA_RX_MS) {  // passt nie ins Fenster (SF zu hoch / zu lang)
      tooLong_++;
      core_.skipReply();
      return;
    }
    if (!duty_.allowed(air, now)) {
      blocked_++;
      core_.skipReply();
      return;
    }
    txLen_ = core_.sealReply(frame_);  // gleich versiegeln: Befehle, die in der Wartezeit kommen, gehen später;
                                       // ausgetragen werden sie erst nach dem Senden (replyDone)
    if (!txLen_) return;
    txAir_ = air, rxAt_ = rxAt, st_ = Wait;
    radio_.standby();
  }
};

}  // namespace sy
