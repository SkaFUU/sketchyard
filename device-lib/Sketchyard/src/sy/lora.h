// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// Baustein lora: Verbindung über LoRa (SX1262, RadioLib) statt MQTT – gleiche Methoden wie sy::Mqtt, damit
// der Baustein ha unverändert läuft. Das Gateway (A12 Stufe 4) gibt alles an den Broker weiter.
// Nur EU868: Kanal muss ganz in einem Teilband liegen, Sendezeit-Wächter je Teilband (duty.h), Leistung
// höchstens die des Teilbands. Nach jedem Senden 1,5 s Empfangsfenster für Befehle (Downlink).
// Verschlüsselt und signiert (AES-128-CCM, lorawire.h); Zähler im Flash reserviert (alle 64 Pakete ein Schreiben).
// Nur ESP32 (Preferences für die Zähler). Protokoll: docs/lora-protocol.md.
#include "loraradio.h"
#include <Preferences.h>
#include <bootloader_random.h>
#include <esp_random.h>
#include "loracore.h"
#include "lorasleep.h"
#include "version.h"

#ifndef FW_VERSION
#define FW_VERSION "0.0.0"
#endif

#ifndef SY_LORA_BATCH_MS
#define SY_LORA_BATCH_MS 2000  // so lange auf weitere Nachrichten warten (ein Rahmen statt vieler)
#endif
#ifndef SY_LORA_PRIO_MS
#define SY_LORA_PRIO_MS 200  // 1.3: Antwort auf einen Befehl (Zustand) wartet nur so lange auf weitere
#endif
#ifndef SY_LORA_POLL_S
#define SY_LORA_POLL_S 5  // 1.3: so oft fragt das Gerät nach Befehlen, wenn es sonst nichts sendet (0 = aus)
#endif
#ifndef SY_LORA_SLEEP_FINISH_MS
#define SY_LORA_SLEEP_FINISH_MS 3000  // vor dem Tiefschlaf: Wiederholungen nur in diesem Zeitrahmen beginnen
#endif
#ifndef SY_LORA_QUEUE
#define SY_LORA_QUEUE 4096
#endif
#ifndef SY_LORA_SUBS_MEM
#define SY_LORA_SUBS_MEM 384  // gemerkte Abo-Topics (für HELLO_REQ des Gateways, A31)
#endif
#ifndef SY_LORA_LABEL
#define SY_LORA_LABEL ""  // Anzeigename im HELLO (A31, nur mit SY_LORA_KDF)
#endif
#ifndef SY_LORA_KEY
#error "Sketchyard lora: SY_LORA_KEY missing – key per device as !secret (32 hex digits) in the block lora"
#endif
// A33: Netz-ID des Gateways (Protokoll Version 2). Die App rechnet sie beim Bauen aus (0 = Listengerät, das noch
// in keiner Gateway-Liste steht). Ohne sie kein Bau – ein Gerät 0.20 spricht nur Version 2.
#ifndef SY_LORA_NET_ID
#error "Sketchyard lora: SY_LORA_NET_ID missing – build with Sketchyard 0.20 or newer (the app sets the network ID)"
#endif
#ifndef SY_LORA_CMD_RESERVE_PCT
#define SY_LORA_CMD_RESERVE_PCT 20  // A33 2b: so viel % der Sendezeit bleibt Antworten auf Befehle vorbehalten (0 = aus)
#endif
#ifndef SY_LORA_RESERVE_POLL_MS
#define SY_LORA_RESERVE_POLL_MS 60000UL  // in der Befehls-Reserve: höchstens so oft eine Abfrage (länger, wenn SF/Band es verlangen)
#endif
#ifndef SY_LORA_GW_OFFLINE_S
#define SY_LORA_GW_OFFLINE_S 1800  // so lange ohne Uplink → das Gateway meldet offline (wie loragw_radio.h)
#endif
static_assert(SY_LORA_NET_ID >= 0 && SY_LORA_NET_ID <= 0xFFFF, "SY_LORA_NET_ID: 0..65535");
static_assert(SY_LORA_CMD_RESERVE_PCT >= 0 && SY_LORA_CMD_RESERVE_PCT <= 50, "SY_LORA_CMD_RESERVE_PCT: 0..50");
static_assert(SY_LORA_POLL_S >= 0 && SY_LORA_POLL_S <= 3600, "SY_LORA_POLL_S: 0..3600");
namespace sy {

class LoraLink : public Print {
public:
  using Handler = void (*)(const char* topic, const char* payload, void* ctx);
  /** Größte Eintragsliste (dev/ents): eigene Warteschlange und Empfangspuffer des Gateways (4096), abzüglich Topic und Kopf. */
  static constexpr size_t ENTS_MAX = (SY_LORA_QUEUE < 4096 ? SY_LORA_QUEUE : 4096) - 160;

  /** Funk einrichten. Liefert einen Fehlertext (Englisch, für das Log) oder nullptr. Der Schlüssel wird nie ausgegeben.
   *  wake = Stand aus dem Tiefschlaf (lorasleep.h) oder nullptr; passt er, geht es still weiter (kein HELLO, keine Abos). */
  const char* begin(const char* dev, const char* prefix, const lora::SleepBlock* wake = nullptr) {
    uint8_t key[16];
    if (!hexKey(SY_LORA_KEY, key)) return "key must be 32 hex digits";
    core_.beginV2(dev, prefix, key, (uint16_t)SY_LORA_NET_ID);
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
    duty_.load(loraDuty, millis(), esp_rtc_get_time_us());
    dbm_ = loraDbm(band_);
    int16_t st = loraRadioBegin(radio_, spi_, dbm_);
    if (st != RADIOLIB_ERR_NONE) {
      snprintf(err_, sizeof err_, "radio SX1262 not ready (RadioLib %d)", st);
      return err_;
    }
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
    if (wake && !newEpoch_ && core_.resume(wake->core, ep, up, down, &LoraLink::saveUp, &LoraLink::saveDown, this)) {
      quiet_ = true;  // Gateway kennt Gerät und Abos schon (Abos im Flash des Gateways)
      rssi_ = wake->rssi, snr_ = wake->snr, diagRtc_ = wake->diagUs();
      uint64_t nowUs = esp_rtc_get_time_us();
      if (diagRtc_ && nowUs > diagRtc_ && (nowUs - diagRtc_) / 1000 < DIAG_MS)  // Diagnose nicht bei jedem Aufwachen
        lastDiag_ = millis() - (uint32_t)((nowUs - diagRtc_) / 1000), hasDiag_ = true;
      // Auch die Abfrage nicht: sonst fräße sie bei SF12 und 1 % fast die ganze Sendezeit, für Messwerte und
      // Discovery bliebe nichts
      resPollRtc_ = wake->pollUs(), upRtc_ = wake->upUs();
      if (resPollRtc_ && nowUs > resPollRtc_ && (nowUs - resPollRtc_) / 1000 < 0x7FFFFFFFULL)
        resPollAt_ = millis() - (uint32_t)((nowUs - resPollRtc_) / 1000), resPolled_ = true;
    } else {
      core_.setCounters(ep, up ? up : 1, down, &LoraLink::saveUp, &LoraLink::saveDown, this);
    }
    ok_ = true;
    return nullptr;
  }
  /** Safe-Mode: Funkchip schlafen legen, nichts senden und nichts empfangen (bis zum nächsten Start). */
  void silence() {
    if (ok_) radio_.sleep();
    ok_ = false, up_ = false;
  }
  bool radioOk() const { return ok_; }
  /** Nach Tiefschlaf mit dem Stand aus dem RTC-Speicher weiter (kein HELLO, keine Abos nötig). */
  bool resumed() const { return quiet_; }
  /** Vor dem Tiefschlaf: Stand in b (danach füllt der Aufrufer b.ha und versiegelt), Funkchip schlafen legen. */
  void toSleep(lora::SleepBlock& b) {
    b.clear();
    core_.sleepSnap(b.core);
    b.setDiagUs(diagRtc_);
    b.setPollUs(resPollRtc_), b.setUpUs(upRtc_);
    b.rssi = rssi_, b.snr = snr_;
    if (ok_) radio_.sleep();
    ok_ = false, up_ = false;
  }
  /** Tiefschlaf: Schlafdauer und längste Wachzeit (s) – danach richtet sich, wann spätestens ein Uplink nötig ist. */
  void setSleepGap(uint32_t sleepS, uint32_t awakeS) { sleeper_ = sleepS > 0, keepMs_ = keepAliveMs(SY_LORA_GW_OFFLINE_S, sleepS, awakeS); }
  /** Epoche wurde bei diesem Start neu angelegt (neues Gerät oder Flash gelöscht). */
  bool epochIsNew() const { return newEpoch_; }
  /** Wie sy::Mqtt: über Funk gibt es kein retained (Befehle wartet das Gateway bis zum Uplink ab). */
  bool lastRetained() const { return false; }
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
    if (!quiet_) sendHello(millis());
    return true;
  }
  /** A31: HA-Kennung (ha_id) für das HELLO – das Gateway legt das Gerät damit an. Vor connect() setzen. */
  void setHaId(const char* haId) { haId_ = haId; }
  uint8_t lastRc() const { return 0; }
  bool publish(const char* topic, const char* payload, bool retain = false) {
    return connected() && core_.publish(topic, reinterpret_cast<const uint8_t*>(payload), strlen(payload), retain, millis());
  }
  bool beginPublish(const char* topic, size_t len, bool retain) { return connected() && core_.beginPublish(topic, len, retain, millis()); }
  Print* client() { return this; }
  void endPublish() { core_.endPublish(); }
  bool subscribe(const char* topic) {
    if (!connected()) return false;
    remember(topic);  // für HELLO_REQ (auch still nach dem Tiefschlaf)
    return quiet_ || core_.subscribe(topic, millis());
  }
  bool unsubscribe(const char*) { return true; }  // Gateway vergisst Abos beim nächsten HELLO
  /** Abo-Merkliste übergelaufen (einmal je Start true) – für die Log-Warnung. */
  bool takeSubsFull() {
    bool f = subsFull_;
    subsFull_ = false;
    return f;
  }
  void disconnect() { up_ = false; }

  size_t write(uint8_t b) override { return core_.write(&b, 1); }
  size_t write(const uint8_t* b, size_t n) override { return core_.write(b, n); }

  /** In jedem Durchlauf: senden (wenn erlaubt), Empfangsfenster, Befehle verteilen. Blockiert nicht. */
  void loop() {
    if (!ok_) return;
    uint32_t now = millis();
    if (core_.takeHelloReq() && up_) {  // A31: Gateway kennt uns (noch) nicht mit Namen → HELLO + alle Abos neu
      sendHello(now);
      for (size_t o = 0; o < subsLen_; o += strlen(subs_ + o) + 1) core_.subscribe(subs_ + o, now);
    }
    switch (st_) {
      case Idle: {
        if (now - lastDiag_ > DIAG_MS || !hasDiag_) {
          lastDiag_ = now, hasDiag_ = true;
          diagRtc_ = esp_rtc_get_time_us();
          if (up_) core_.diag(rssi_, snr_, duty_.usedPermilleOfBudget(now), now);
        }
        if (core_.retryDue()) {  // Bestätigung fehlt: dieselben Bytes noch einmal (zählt voll ins Budget)
          sendRetry(now);
          break;
        }
        bool prio = core_.prioQueued();
        if (!core_.due(now, prio ? SY_LORA_PRIO_MS : SY_LORA_BATCH_MS)) {
          if (!pollDue(now)) break;
          core_.pollCyclic();
          if (!core_.due(now, SY_LORA_BATCH_MS)) break;  // Messwerte gehen gleich: das ist auch eine Abfrage
        }
        // A33 2b: Befehls-Reserve – ist die Sendezeit bis auf die Reserve verbraucht, gehen nur noch Antworten
        // auf Befehle und Abfragen hinaus (ein Schalter aus HA kommt an, auch wenn Messwerte das Budget füllen)
        bool prioOnly = reserveHit(now);
        // Messwerte warten: trotzdem je resPollMs() eine Abfrage (nur ACK), sonst öffnet sich kein
        // Empfangsfenster und ein Befehl aus HA käme nie an (HW-Test A33). Früher, wenn das Gateway das Gerät sonst
        // offline meldet (SF12 und 1 %: resPollMs() ist länger als dessen 30 min)
        if (prioOnly && resPollMs() != 0xFFFFFFFFUL && (!resPolled_ || now - resPollAt_ >= resPollMs() || keepDue()))  // passt keine: nie
          core_.poll(), resPollAt_ = now, resPollRtc_ = esp_rtc_get_time_us(), resPolled_ = true;
        // Antwort auf einen Befehl vor einer vollen Warteschlange (z. B. Discovery): in einem eigenen Rahmen
        size_t fl = prio && !prioOnly && core_.queued() > lora::MAX_PLAIN - lora::ACK_UP ? core_.stage(true) : 0;
        if (!fl) fl = core_.stage(prioOnly);
        if (!fl) {
          if (prioOnly && !waiting_) blocked_++, waiting_ = true;  // Messwerte warten auf Sendezeit
          break;
        }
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
        transmit(n, air, now);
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
            core_.setPrio(true);  // A33 2b: was die Befehle jetzt senden (Zustände), hat Vorrang
            Core::RxResult rr = core_.receive(rx_, len, handler_, ctx_);
            core_.setPrio(false);
            if (rr == Core::RX_OK) {
              rssi_ = (int8_t)(r < -128 ? -128 : r > 0 ? 0 : r);
              snr_ = s;
              lastDown_ = millis(), hasDown_ = true;
              // Bestätigt: mehr als diese eine Antwort schickt das Gateway nicht – Fenster zu, der Zustand geht gleich hinaus
              if (!core_.unconfirmed()) rxUntil_ = millis();
            }
          }
          radio_.startReceive();
        }
        if ((int32_t)(millis() - rxUntil_) >= 0) {
          radio_.standby();
          st_ = Idle;
          core_.windowClosed();  // ohne Bestätigung: Wiederholung oder verloren
        }
        break;
    }
  }
  /** Nichts in Arbeit: nichts wartet, kein Senden, kein Empfangsfenster, keine Wiederholung (Schlaf erlaubt). */
  bool idle() const { return !ok_ || (st_ == Idle && !core_.pending() && !core_.retryDue()); }
  /**
   * Vor dem Tiefschlaf (wie drain() bei WLAN): einen laufenden Stop-and-wait zu Ende bringen. Ein laufendes
   * Senden/Empfangsfenster läuft immer fertig; eine fällige Wiederholung nur, solange mayRetry (Zeitrahmen
   * des Aufrufers) und das Sendezeit-Budget es erlauben. Keine neuen Rahmen, kein DIAG; Befehle im Fenster
   * werden normal verteilt. true = noch in Arbeit (weiter aufrufen), false = fertig.
   */
  bool finishStep(bool mayRetry) {
    if (!ok_) return false;
    if (st_ == Idle) {
      if (!core_.retryDue() || !mayRetry) return false;
      sendRetry(millis());
      return true;
    }
    loop();
    return true;
  }
  /** 1.1.3: Discovery-Fortschritt vor dem Schlaf (lorasleep.h discProgress). */
  void discProgress(uint16_t sent, bool allSent, uint16_t& safe, bool& all) const { lora::discProgress(core_, sent, allSent, safe, all); }
  /** Abfrage-Rahmen (nur ACK): Gateway bestätigt und bringt wartende Befehle. */
  void poll() {
    if (connected()) core_.poll();
  }

  /** 1.3: Abstand der Abfragen nach Befehlen in ms (0 = das Gerät fragt nicht ab). */
  uint32_t pollMs() {
    if (!SY_LORA_POLL_S || sleeper_ || !core_.gwPollS()) return 0;
    if (!pollMin_) pollMin_ = cyclicPollMin(duty_.budgetMs(), airMs(lora::HDR + lora::ACK_POLL + lora::TAG));
    return cyclicPollMs(SY_LORA_POLL_S * 1000UL, core_.gwPollS(), pollMin_, core_.pollMissed(), core_.gwAck());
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
  /** Wiederholungen (Bestätigung fehlte) / aufgegebene Rahmen (3 Versuche oder kein Budget). */
  uint32_t repeated() const { return core_.repeated(); }
  uint32_t lost() const { return core_.lost(); }
  int8_t lastRssi() const { return rssi_; }
  float lastSnr() const { return snr_; }
  /** Millis des letzten gültigen Downlinks; vorher hasDownlink() prüfen. */
  uint32_t lastDownlink() const { return lastDown_; }
  bool hasDownlink() const { return hasDown_; }
  /** A33: Netz-ID (Protokoll Version 2) und Kennung im Rahmen. */
  uint16_t netId() const { return lora::netOf(core_.id()); }
  uint32_t devId() const { return core_.id(); }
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
  bool ok_ = false, up_ = false, waiting_ = false, newEpoch_ = false, quiet_ = false, hasDiag_ = false, hasDown_ = false;
  uint64_t diagRtc_ = 0, resPollRtc_ = 0, upRtc_ = 0;  // upRtc_: letzter Uplink
  uint32_t keepMs_ = keepAliveMs(SY_LORA_GW_OFFLINE_S, 0, 0);
  bool upWake_ = false;                                // in diesem Aufwachen schon gesendet: dann höchstens alle 5 min
  bool keepDue() const {
    uint64_t ms = (esp_rtc_get_time_us() - upRtc_) / 1000;
    return upRtc_ && ms >= keepMs_ && (!upWake_ || ms >= 300000);
  }
  int8_t dbm_ = 0, rssi_ = 0;
  float snr_ = 0;
  State st_ = Idle;
  uint32_t txAt_ = 0, txAir_ = 0, rxUntil_ = 0, lastDiag_ = 0, lastDown_ = 0;
  uint32_t blocked_ = 0, txErr_ = 0, saveErr_ = 0, txTimeout_ = 0, resPollAt_ = 0;
  bool resPolled_ = false;
  uint8_t frame_[lora::MAX_FRAME], rx_[lora::MAX_FRAME];
  char err_[48];
  const char* haId_ = nullptr;
  char subs_[SY_LORA_SUBS_MEM];  // gemerkte Abos (Topic ‖ 0 …) für HELLO_REQ
  size_t subsLen_ = 0;
  bool subsFull_ = false, subsFullLogged_ = false;
  uint32_t airMs(size_t len) { return loraAirMs(radio_, len); }
  bool sleeper_ = false;
  uint32_t pollMin_ = 0, pollJitter_ = 0;
  /** Zyklische Abfrage fällig: Gerät bleibt wach, hat Abos, sendete so lange nichts, und Sendezeit ist genug da. */
  bool pollDue(uint32_t now) {
    uint32_t ms = pollMs();
    return ms && up_ && subsLen_ && now - txAt_ >= ms + pollJitter_ && !reserveHit(now);
  }
  /** Würde ein voller Rahmen in die Befehls-Reserve reichen? (Schätzung vor dem Zusammenstellen) */
  bool reserveHit(uint32_t now) {
    if (!SY_LORA_CMD_RESERVE_PCT) return false;
    size_t q = core_.queued() + lora::ACK_UP, full = lora::HDR + (q < lora::MAX_PLAIN ? q : lora::MAX_PLAIN) + lora::TAG;
    uint64_t limit = (uint64_t)duty_.budgetMs() * (100 - SY_LORA_CMD_RESERVE_PCT) / 100;
    return duty_.usedMs(now) + airMs(full) > limit;
  }
  /** Abstand der Abfragen in der Reserve (sy::reservePollMs): SF7/10 %: 60 s; SF12/10 %: ~3,2 min; SF12/1 %: ~63 min. */
  uint32_t resPollMs() {
    if (!resPollMs_) resPollMs_ = reservePollMs(duty_.budgetMs(), SY_LORA_CMD_RESERVE_PCT, airMs(lora::HDR + lora::ACK_UP + lora::TAG), SY_LORA_RESERVE_POLL_MS);
    return resPollMs_;
  }
  uint32_t resPollMs_ = 0;
  /** HELLO; mit abgeleitetem Schlüssel (SY_LORA_KDF, A31) dazu Name, Anzeigename und HA-Kennung. */
  void sendHello(uint32_t now) {
#ifdef SY_LORA_KDF
    core_.hello(SKETCHYARD_LIB_VERSION, FW_VERSION, now, core_.dev(), SY_LORA_LABEL, haId_);
#else
    core_.hello(SKETCHYARD_LIB_VERSION, FW_VERSION, now);
#endif
  }
  void remember(const char* t) {
    for (size_t o = 0; o < subsLen_; o += strlen(subs_ + o) + 1)
      if (!strcmp(subs_ + o, t)) return;
    size_t l = strlen(t) + 1;
    if (subsLen_ + l > sizeof subs_) {  // voll: dieses Abo kommt nach HELLO_REQ erst mit dem nächsten Start
      if (!subsFullLogged_) subsFull_ = subsFullLogged_ = true;  // Warnung einmal je Start (loop)
      return;
    }
    memcpy(subs_ + subsLen_, t, l);
    subsLen_ += l;
  }
  void sendRetry(uint32_t now) {
    size_t rl = core_.retryLen();
    uint32_t air = airMs(rl);
    if (!duty_.allowed(air, now)) {
      core_.retryBlocked();  // nicht verschieben: Rahmen gilt als verloren
      return;
    }
    core_.retried();
    memcpy(frame_, core_.retryFrame(), rl);
    transmit(rl, air, now);
  }
  void transmit(size_t n, uint32_t air, uint32_t now) {
    loraIrq = false;
    duty_.add(air, now);  // vor dem Senden verbuchen (auch wenn es scheitert)
    duty_.save(loraDuty, now, esp_rtc_get_time_us());
    if (radio_.startTransmit(frame_, n) != RADIOLIB_ERR_NONE) {
      txErr_++;
      radio_.standby();
      core_.windowClosed();  // nicht gesendet: wie ohne Bestätigung
      return;
    }
    upRtc_ = esp_rtc_get_time_us(), upWake_ = true;
    txAt_ = now, txAir_ = air, st_ = Tx;
    pollJitter_ = esp_random() % 512;  // zwei Geräte fragen nicht dauernd gleichzeitig
  }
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
