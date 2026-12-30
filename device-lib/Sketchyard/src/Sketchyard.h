// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// Sketchyard – Bausteine für eigene Arduino-Geräte (MIT).
//
//   #include "sketchyard_config.h"   // von der App erzeugt (Bausteine, Zugangsdaten, Version)
//   #include <Sketchyard.h>
//   Sketchyard node;
//   void setup() { node.begin(); /* eigener Code */ }
//   void loop()  { node.loop();  /* eigener Code, nie lange warten */ }
//
// Bausteine (SY_* aus sketchyard_config.h, ohne App selbst definierbar):
//   network  SY_NETWORK 1 = WLAN, 2 = Ethernet (SY_ETH_CHIP, SY_ETH_CS)
//   ota      SY_OTA: ArduinoOTA, SY_OTA_WINDOW_S nach dem Start nur Netzwerk + OTA,
//            Watchdog SY_WDT_S, Safe-Mode nach SY_SAFE_BOOTS Fehlstarts
//   status   SY_STATUS: Version, Uptime, IP, Reset-Grund (mit Stelle), Safe-Mode → MQTT
//   logs     SY_LOGS: node.log(...) → Serial + MQTT
//   ha       SY_HA: HA-Entitäten (HaSensor, HaSwitch, HaNumber …, siehe sy/ha.h). Discovery und
//            Befehle erst nach begin() (OTA-Fenster), nie im Safe-Mode.
//   time     SY_TIME: Uhrzeit per NTP (Ersatz MQTT), Zeitzone SY_TIME_TZ, Sonnenzeiten (SY_LAT/SY_LON):
//            node.time(), node.timeValid(), node.sun() – siehe sy/time.h
//   lora     SY_LORA: Verbindung über Funk (SX1262) statt Netzwerk – siehe sy/lora.h
//   lora_gateway  SY_LORA_GW: Funkgeräte über dieses Gerät an Broker/HA – siehe sy/loragw_radio.h
//   sleep    SY_SLEEP: Tiefschlaf zwischen den Meldungen, node.sleepWhenDone() – siehe sy/sleep.h
// Nur in der Hauptdatei (.ino) einbinden; Module nutzen  extern Sketchyard node;  und SY_MARK.

#if !defined(SKETCHYARD) && __has_include("sketchyard_config.h")
#include "sketchyard_config.h"
#endif

#include "sy/version.h"

#ifndef SKETCHYARD_DEVICE
#define SKETCHYARD_DEVICE "sketchyard-device"
#endif
#ifndef SKETCHYARD_ID
#define SKETCHYARD_ID SKETCHYARD_DEVICE  // Topic-Name (App setzt die Kleinschreibung mit _)
#endif
#ifndef FW_VERSION
#define FW_VERSION "0.0.0"
#endif
#ifndef SY_OTA
#define SY_OTA 1
#endif
#ifndef SY_OTA_WINDOW_S
#define SY_OTA_WINDOW_S 30
#endif
#ifndef SY_WDT_S
#define SY_WDT_S 8
#endif
#ifndef SY_SAFE_BOOTS
#define SY_SAFE_BOOTS 3
#endif
#ifndef SY_STABLE_S
#define SY_STABLE_S 60
#endif
#ifndef SY_STATUS
#define SY_STATUS 0
#endif
#ifndef SY_LOGS
#define SY_LOGS 0
#endif
#ifndef SY_LOG_LEVEL
#define SY_LOG_LEVEL 1  // 0 Debug, 1 Info, 2 Warnung, 3 Fehler
#endif
#ifndef SY_HA
#define SY_HA 0
#endif
#ifndef SY_TIME
#define SY_TIME 0
#endif
#ifndef SY_TIME_HA
#define SY_TIME_HA 1  // mit ha: Diagnose „Zeit gültig“ und „letzte Synchronisation“
#endif
#ifndef SY_MAX_SUBS  // node.subscribe(): Anzahl fremder Topics (je ein Zeiger RAM); in der YAML unter defines änderbar
#if defined(__AVR__)
#define SY_MAX_SUBS 12
#else
#define SY_MAX_SUBS 32
#endif
#endif
#ifndef SY_MQTT_PORT
#define SY_MQTT_PORT 1883
#endif
#ifndef SY_LORA
#define SY_LORA 0
#endif
#if SY_LORA
// Baustein lora: Verbindung über Funk statt Netzwerk (sy/lora.h); ha läuft darüber unverändert
#ifndef SY_NETWORK
#define SY_NETWORK 0
#endif
#if SY_NETWORK != 0
#error "Sketchyard lora: in this version LoRa replaces the block network (no network block together with lora)"
#endif
#if SY_STATUS || SY_LOGS
#error "Sketchyard lora: status and logs do not go over LoRa (airtime) – switch them off"
#endif
#if SY_TIME
#error "Sketchyard lora: the block time needs the block network"
#endif
#undef SY_OTA_WINDOW_S
#define SY_OTA_WINDOW_S 0  // ohne Netz kein OTA-Fenster (Watchdog und Safe-Mode bleiben)
#ifndef SY_HA_PREFIX
#define SY_HA_PREFIX "homeassistant"
#endif
#elif (SY_STATUS || SY_LOGS || SY_HA) && !defined(SY_MQTT_HOST)
#error "Sketchyard status/logs/ha: SY_MQTT_HOST missing – enter the broker for devices in the settings"
#endif
#ifndef SY_LORA_GW
#define SY_LORA_GW 0
#endif
#if SY_LORA_GW
// Baustein lora_gateway: Funkgeräte (Baustein lora) über dieses Gerät an den Broker (sy/loragw_radio.h)
#if SY_LORA
#error "Sketchyard lora_gateway: a device is either a LoRa device or a gateway, not both"
#endif
#if !SY_HA
#error "Sketchyard lora_gateway: needs the block ha (radio devices appear in Home Assistant through the gateway)"
#endif
#if defined(SY_NETWORK) && SY_NETWORK == 0
#error "Sketchyard lora_gateway: needs the block network"
#endif
#ifndef SY_LORA_GW_VERIFY_S
#define SY_LORA_GW_VERIFY_S 300  // ESP32: neue Firmware nach OTA muss so lange WLAN + MQTT + Funk schaffen, sonst Rückfall
#endif
#endif
#ifndef SY_SLEEP
#define SY_SLEEP 0
#endif
#if SY_SLEEP
// Baustein sleep: Tiefschlaf zwischen den Meldungen (sy/sleep.h)
#ifndef SY_SLEEP_S
#define SY_SLEEP_S 300  // Schlafdauer (0 = nur Weck-Pin bzw. ESP8266: Taster an RST)
#endif
#ifndef SY_SLEEP_AWAKE_S
#define SY_SLEEP_AWAKE_S 30  // höchstens so lange wach je Aufwachen (kein WLAN/Broker → trotzdem schlafen)
#endif
#ifndef SY_SLEEP_START_S
#define SY_SLEEP_START_S 300  // nach dem Einschalten/Flashen: so lange wach ohne Netz (Hotspot/Improv einrichten)
#endif
#ifndef SY_SLEEP_STAY_MAX_S
#define SY_SLEEP_STAY_MAX_S 900  // „Wach bleiben“ (OTA, Schalter in HA) endet spätestens nach 15 min
#endif
#ifndef SY_SLEEP_WAKE_PIN
#define SY_SLEEP_WAKE_PIN -1  // Weck-Pin (-1 = keiner)
#endif
#ifndef SY_SLEEP_WAKE_LEVEL
#define SY_SLEEP_WAKE_LEVEL 0  // Pegel, der weckt (0 = LOW, Taster gegen GND)
#endif
#if defined(ARDUINO_ARCH_RP2040)
#error "Sketchyard sleep: RP2040/RP2350 are not supported (no deep sleep with network wake-up) - use an ESP32 or ESP8266"
#endif
#if SY_LORA_GW
#error "Sketchyard sleep: not together with lora_gateway (the gateway must listen all the time)"
#endif
#if defined(ESP8266) && SY_SLEEP_WAKE_PIN >= 0
#error "Sketchyard sleep: the ESP8266 has no wake pin - a button on RST wakes it (and GPIO16 must be wired to RST for the timer)"
#endif
#if SY_SLEEP_S == 0 && SY_SLEEP_WAKE_PIN < 0 && !defined(ESP8266)
#error "Sketchyard sleep: sleep time 0 needs a wake pin (otherwise the device never wakes)"
#endif
#endif
// SY_MQTT: Nachrichten-Verbindung (MQTT über das Netzwerk oder LoRa) für status/logs/ha
#define SY_MQTT (SY_STATUS || SY_LOGS || SY_HA || SY_LORA)
#ifndef SY_HA_VALUES
#define SY_HA_VALUES 0  // Baustein ha_values: Anzahl der Werte aus HA (setzt die App)
#endif
#if SY_HA_VALUES
#if defined(__AVR__)
#error "Sketchyard ha_values: not on AVR boards (Arduino Mega/Uno) - use an ESP32, ESP8266 or Pico W"
#endif
#if SY_LORA
#error "Sketchyard ha_values: not on LoRa devices (the values come via MQTT over WiFi)"
#endif
#if !SY_HA
#error "Sketchyard ha_values: needs the block ha"
#endif
#endif

#include "sy/platform.h"
#include "sy/core1.h"  // setup1()/loop1(), SyShared, SyQueue (zwei Kerne)
#include "sy/net.h"
#if SY_IMPROV
#include "sy/improv.h"
#endif
#define SY_OTA_NET (SY_OTA && SY_NETWORK != 0)  // OTA übers Netz (ohne Netz: nur Watchdog/Safe-Mode)
#if SY_OTA_NET
#include <ArduinoOTA.h>
#if defined(ESP8266)
#include <ESP8266mDNS.h>
#elif defined(ESP32)
#include <ESPmDNS.h>
#endif
#endif
#if SY_LORA
#include "sy/lora.h"
#elif SY_MQTT
#include "sy/mqtt.h"
#endif
// ESP32: Verbindung zum Broker in Schritten, loop() läuft weiter (sy/tcpdial.h). Mit Tiefschlaf wie bisher am Stück:
// das Gerät ist nur dazu wach und soll schnell fertig werden.
#if defined(ESP32) && SY_MQTT && !SY_LORA && !SY_SLEEP
#define SY_MQTT_ASYNC 1
#include "sy/tcpdial.h"
#else
#define SY_MQTT_ASYNC 0
#endif
#if SY_LORA_GW
#include "sy/loragw_radio.h"
#endif
// LoRa-Gateway (ESP32): neue Firmware nach OTA erst gültig mit WLAN + MQTT + Funk, bis dahin kein OTA (sy/otaverify.h)
#if SY_LORA_GW && defined(ESP32)
#define SY_GW_VERIFY 1
#include "sy/otaverify.h"
#else
#define SY_GW_VERIFY 0
#endif
#if SY_HA
#include "sy/ha.h"
#endif
#if SY_TIME
#include "sy/time.h"
#endif
#if SY_HA_VALUES
#include "sy/havalue.h"
#else
template <class T>
struct SyFalse_ {
  static constexpr bool v = false;
};
/** Ohne Baustein ha_values: eine klare Meldung statt „HaValue was not declared“ und Folgefehlern. */
struct HaValue {
  typedef void (*Callback)(HaValue*);
  template <class T = void>
  explicit HaValue(const char*) {
    static_assert(SyFalse_<T>::v, "HaValue needs the block ha_values (device panel -> Blocks -> Values from Home Assistant)");
  }
  const char* name() const { return ""; }
  const char* c_str() const { return ""; }
  bool valid() const { return false; }
  bool tooLong() const { return false; }
  float toFloat() const { return 0; }
  long toInt(long def = 0) const { return def; }
  bool isOn() const { return false; }
  bool is(const char*) const { return false; }
  uint32_t age() const { return 0; }
  void onChange(Callback) {}
};
#endif
#include "SketchyardPLC.h"  // plc::TON, TOF, TP, R_TRIG, F_TRIG, SR, RS
#include "SketchyardIO.h"   // Pin-Tabelle: io.NAME (Ruhepegel in begin(), Zyklus in loop())
#include "SketchyardWatch.h"  // SY_WATCH/SY_WATCH_RW: Live-Wertetabelle in der App (sy/watch.h)
#if SY_SLEEP
#include "sy/sleep.h"
#endif
#include "sy/sleepdiag.h"  // nur mit SY_SLEEP_DIAG 1 (Messhilfe), sonst ist SY_DIAG(…) leer
#if SY_SLEEP_DIAG && !SY_SLEEP
#error "SY_SLEEP_DIAG needs the sleep block (SY_SLEEP)"
#endif
#if SY_SLEEP && SY_LORA
// LoRa-Stand über den Tiefschlaf (Zähler, Bestätigungen, Befehlswerte): nur nach Tiefschlaf und nur
// einmal gültig (lorasleep.h) – nach Absturz/Reset gilt die Reservierung im Flash (Nonce nie doppelt)
RTC_NOINIT_ATTR static sy::lora::SleepBlock syLoraRtc_;
#endif
// LoRa schläft ohne Abgleich-Marke und ohne „Wach bleiben“ (beides bräuchte retained Nachrichten am Broker)
#define SY_SLEEP_SYNC (SY_SLEEP && SY_MQTT && !SY_LORA)
// A26b/F1: vor dem Schlaf so lange auf die Bestätigung des Brokers warten (TCP-Wiederholung abwarten;
// 200 ms verlor am C3 etwa jedes dritte Aufwachen). Kommt sie nicht: einmal neu verbinden, alles erneut senden.
#ifndef SY_SLEEP_DRAIN_MS
#define SY_SLEEP_DRAIN_MS 2000
#endif
#include <stdarg.h>

/** Stelle im eigenen Code merken – nach einem Watchdog-Reset zeigt der Reset-Grund sie an.
 *  Nur String-Literale verwenden: SY_MARK("pumpe ein"). */
#define SY_MARK(s) node.mark(s)

enum class SyLevel : uint8_t { Debug = 0, Info = 1, Warn = 2, Error = 3 };
#if SY_SLEEP
using SyWake = sy::Wake;  // node.wakeReason() == SyWake::Pin
#endif

class Sketchyard {
public:
  /** In setup() zuerst aufrufen. Wartet das OTA-Fenster ab; im Safe-Mode kehrt es nie zurück. */
  void begin() {
#if defined(SY_CORE1_RP)
    // F_SAFE_ONCE-Start: Kern 1 steht in malloc (sy/core1.h SafeOnceHold) – vor jedem Flash-Zugriff anhalten
    bool held = false;
    sy::core1::Halt early = sy::core1::haltHeld(held);
#endif
    sy::ioBeginAll();  // Pin-Tabelle: Ausgänge sofort in den Ruhepegel (auch im OTA-Fenster/Safe-Mode)
    t0_ = millis();
    bootLogic();
#if defined(SY_CORE1_RP)
    if (held) safeOnce_ = safe_ = true;
#endif
#if SY_SLEEP
    sleepBegin();
#endif
    Serial.begin(115200);  // eigenes Serial.begin danach mit anderer Rate ist erlaubt
    SY_DIAG(if (wake_ == sy::Wake::Start) diagDump());
    noteSelf() = this;    // Meldungen der Pin-Tabelle (z. B. falscher I2C-Chip) als Warnung ins Log
    sy::ioNote() = [](const char* m) { noteSelf()->log(SyLevel::Warn, "%s", m); };
#if SY_NETWORK != 0  // LoRa-Geräte (SY_NETWORK 0) haben kein net.h-Netz und kein netNote
    sy::netNote() = [](char lvl, const char* m) { noteSelf()->emitLog(lvl, m); };  // Hotspot-Meldungen auch übers Netz (Ringpuffer)
#endif
    snprintf(topic_, sizeof(topic_), "sketchyard/%s/dev", SKETCHYARD_ID);
#if SY_SLEEP
    if (wake_ != sy::Wake::Start)  // Aufwachen: kurz (sonst steht alle paar Minuten eine Start-Zeile im Log)
      log(SyLevel::Debug, "%s %s, wake: %s #%lu", SKETCHYARD_DEVICE, FW_VERSION, sy::wakeText(wake_), (unsigned long)wakes_);
    else
#endif
    log(SyLevel::Info, "%s %s, Start: %s%s%s%s", SKETCHYARD_DEVICE, FW_VERSION, resetText_, lastMark_[0] ? " (last: " : "", lastMark_, lastMark_[0] ? ")" : "");
#if SY_LORA
    if (safe_) log(SyLevel::Error, "Safe mode: %lu failed starts – own code does not run, radio silent (USB flashing works)", (unsigned long)boots_ - 1);
#else
    if (safe_) log(SyLevel::Error, "Safe mode: %lu failed starts – only network, status and OTA run", (unsigned long)boots_ - 1);
#endif
#if defined(SY_CORE1_RP)
    // RP: Kern 1 läuft schon (setup1/loop1) – im Safe-Mode anhalten (ESP32: Task startet erst am Ende)
    // Hält Kern 1 malloc/lwIP fest, wäre der Reset mitten in einer Heap-/lwIP-Änderung: einmal neu
    // starten (nur der nächste Start im Safe-Mode, Zähler bleibt). Klappt es auch dann nicht, hart.
    if (safeOnce_) log(SyLevel::Warn, "core 1 reset inside malloc -> restarted into safe mode");
    if (safe_ && sy::core1::used()) {
      sy::core1::Halt h = early != sy::core1::Halt::None ? early : sy::core1::halt(safeOnce_);
      if (h == sy::core1::Halt::Restart) {
        Serial.println("core 1 reset inside malloc -> restart into safe mode");
        Serial.flush();
        restartAs(sy::F_SAFE_ONCE);
      }
      log(SyLevel::Warn, h == sy::core1::Halt::Reset ? "Safe mode: loop1 stopped (core 1 reset)" : "Safe mode: loop1 stopped");
    }
#endif
#if SY_KEEP && !defined(ESP32)
    // Zählerstände (Impuls mit „behalten“): ohne Dateisystem nur im RAM – nach Update/Stromausfall weg
    if (sy::keepFsState() == 0)
      log(SyLevel::Warn, "Counters and persist variables in RAM only: no LittleFS (missing/foreign data) - lost after update/power loss");
    else if (sy::keepFsState() == 2)
      log(SyLevel::Info, "File system for counter values created (area was empty)");
#endif
#if SY_KEEP
    // reset-fester RAM hat KEEP_SLOTS Plätze: weitere Werte nur im Flash (nach Absturz Stand der letzten Sicherung)
    if (sy::keepUsers() > sy::KEEP_SLOTS)
      log(SyLevel::Warn, "Kept values (SyKeep/pulse counters): %u in use, reset-safe RAM holds %u - the others survive a crash only with the last flash save", (unsigned)sy::keepUsers(), (unsigned)sy::KEEP_SLOTS);
#endif
    // Persist-Variablen: ungültiger Datensatz (Typ/Version geändert, beschädigt) → Startwert; doppelter Schlüssel
    sy::persistBeginAll();  // liest alle; doppelte Schlüssel bleiben beim Startwert
    for (sy::PItem* p = sy::PItem::first(); p; p = p->next())
      if (p->from() == sy::PItem::From::Reset) log(SyLevel::Warn, "Persist \"%s\": stored value does not fit (type/version changed or damaged) - start value", p->key());
    for (sy::PItem* p = sy::PItem::first(); p; p = p->next())
      if (p->duplicate()) log(SyLevel::Error, "Persist \"%s\": key already used by another variable (same name or hash) - keeps its start value, is not saved", p->key());
    sy::PItem::lateDuplicate() = nullptr;  // eben gemeldet
    sy::wdtBegin(SY_WDT_S * 1000UL);
#if SY_TIME
    clock_.begin();
#endif
    net_.begin(SKETCHYARD_DEVICE);
#if SY_IMPROV
    improv_.begin(SKETCHYARD_DEVICE, FW_VERSION);
#endif
#if SY_MQTT
    snprintf(avail_, sizeof(avail_), "%s/avail", topic_);
    snprintf(cmdTopic_, sizeof(cmdTopic_), "%s/cmd", topic_);
#if SY_WATCH_ON
    snprintf(watchSet_, sizeof(watchSet_), "%s/watch/set", topic_);
    snprintf(watchW_, sizeof(watchW_), "%s/watch/w", topic_);
#endif
#if SY_HA_VALUES
    haValues_.begin(SKETCHYARD_ID);
    if (!haValues_.subTopic()) log(SyLevel::Error, "Values from HA: device ID too long - no values");
#endif
#if SY_SLEEP_SYNC
    snprintf(awakeTopic_, sizeof(awakeTopic_), "%s/awake", topic_);
    snprintf(syncTopic_, sizeof(syncTopic_), "%s/sync", topic_);
#endif
#if SY_LORA
#if SY_SLEEP
    // immer nehmen (macht den Block ungültig), übernehmen nur nach Tiefschlaf
    bool lw = sy::lora::sleepTake(syLoraRtc_, wake_ != sy::Wake::Start, sy::fwTag(), lwake_);
    if (const char* e = mqtt_.begin(SKETCHYARD_ID, SY_HA_PREFIX, lw ? &lwake_ : nullptr))
#else
    if (const char* e = mqtt_.begin(SKETCHYARD_ID, SY_HA_PREFIX))
#endif
      log(SyLevel::Error, "LoRa: %s", e);
    else if (safe_)
      log(SyLevel::Warn, "LoRa: safe mode - radio asleep, nothing is sent");
    else {
      log(SyLevel::Info, "LoRa: %.3f MHz SF%d BW%lu kHz %d dBm, band %s", SY_LORA_FREQ_HZ / 1e6, SY_LORA_SF, (unsigned long)(SY_LORA_BW_HZ / 1000), mqtt_.powerDbm(), mqtt_.band()->name);
      if (mqtt_.epochIsNew()) log(SyLevel::Warn, "LoRa: new key epoch (new device or flash erased) - the gateway shows it");
#if SY_SLEEP
      if (wake_ != sy::Wake::Start && !mqtt_.resumed()) log(SyLevel::Warn, "LoRa: no state from deep sleep (new firmware or damaged) - starting with HELLO");
#endif
    }
    if (safe_) mqtt_.silence();  // Funkchip zurückgesetzt und schlafen gelegt (begin) – im Safe-Mode kein Senden
#else
    mqtt_.setClient(tcp_);
    mqtt_.setWaitHook(&Sketchyard::mqttWait);
#endif
    mqtt_.onMessage(&Sketchyard::onMsgStatic, this);
#endif
#if SY_HA
#ifdef SY_HA_DEVICE_ID
    sy::Ha::get().device().setUniqueId(SY_HA_DEVICE_ID);  // Umzug: Kennung des alten HA-Geräts
#endif
    sy::Ha::get().begin(mqtt_, SKETCHYARD_ID, avail_, SKETCHYARD_DEVICE, FW_VERSION);
#if SY_TIME && SY_TIME_HA
    haTimeOk_.setName(SY_T("Time valid", "Zeit gültig"));
    haTimeOk_.setEntityCategory(HaEntity::Diagnostic);
    haTimeOk_.setIcon("mdi:clock-check-outline");
    haTimeOk_.setCurrentState(false);
    haTimeSync_.setName(SY_T("Last time sync", "Letzte Zeit-Synchronisation"));
    haTimeSync_.setEntityCategory(HaEntity::Diagnostic);
    haTimeSync_.setDeviceClass("timestamp");
#endif
#if SY_LORA
    // Diagnose am Gerät; zuletzt gesehen, RSSI/SNR am Gateway und Paketverlust meldet das Gateway
    haAir_.setName(SY_T("LoRa airtime used", "LoRa Sendezeit verbraucht"));
    haAir_.setEntityCategory(HaEntity::Diagnostic);
    haAir_.setIcon("mdi:timer-sand");
    haAir_.setUnit("%");
    haAir_.setStateClass("measurement");
    haAir_.setPrecision(1);
    haRej_.setName(SY_T("LoRa rejected downlinks", "LoRa verworfene Befehle"));
    haRej_.setEntityCategory(HaEntity::Diagnostic);
    haRej_.setIcon("mdi:shield-alert-outline");
    haRej_.setStateClass("total_increasing");
    haRep_.setName(SY_T("LoRa repeated packets", "LoRa wiederholte Pakete"));
    haRep_.setEntityCategory(HaEntity::Diagnostic);
    haRep_.setIcon("mdi:repeat");
    haRep_.setStateClass("total_increasing");
    haLost_.setName(SY_T("LoRa lost packets", "LoRa verlorene Pakete"));
    haLost_.setEntityCategory(HaEntity::Diagnostic);
    haLost_.setIcon("mdi:package-variant-remove");
    haLost_.setStateClass("total_increasing");
#endif
#if SY_LORA_GW
    lgwBegin();
#endif
#if SY_SLEEP
    // Befehle retained, Sensoren mit expire_after; Discovery nur beim Start oder nach neuer Firmware
    // LoRa: Befehle wartet das Gateway ab (nicht retained), Befehlswerte über den Schlaf im RTC-Speicher
    sy::Ha::get().setSleepMode(sy::autoExpire(SY_SLEEP_S), !SY_LORA);
    sy::Ha::get().setSkipDiscovery(!sy::needDiscovery(wake_, srtc_.discTag, sy::fwTag()));
    // A26b: unvollständige Discovery dort fortsetzen, wo das letzte Aufwachen aufhörte (sonst immer von vorn)
    if (srtc_.discTag != sy::fwTag() && srtc_.discDone) {
#if SY_LORA
      sy::Ha::get().setDiscoveryResume((uint16_t)srtc_.discDone, !mqtt_.resumed() || lwake_.core.stateOpen);
#else
      sy::Ha::get().setDiscoveryResume((uint16_t)srtc_.discDone);
#endif
    }
#if !SY_LORA
    self_ = this;
    haStay_.setName(SY_T("Stay awake", "Wach bleiben"));
    haStay_.setEntityCategory(HaEntity::Config);
    haStay_.setIcon("mdi:sleep-off");
    haStay_.setRestore(false);  // Zustand kommt vom Merker dev/awake, nicht vom Wiederherstellen
    haStay_.setCurrentState(false);
    haStay_.onCommand([](bool on, HaSwitch*) { self_->publish("awake", on ? "1" : "", true); });
#endif
#endif
#endif
#if SY_GW_VERIFY
    ov_.begin(sy::appPending(), millis(), SY_LORA_GW_VERIFY_S * 1000UL);
    if (ov_.pending()) log(SyLevel::Info, "New firmware: checking WiFi, MQTT and LoRa radio (max. %u s), OTA after that", (unsigned)SY_LORA_GW_VERIFY_S);
#endif
    // OTA-Fenster: erst nur Netzwerk + OTA, damit man auch bei hängendem eigenem Code flashen kann.
    // sleep: nur beim Start (Einschalten, Reset, Flashen), nicht bei jedem Aufwachen
    while (SY_OTA && otaWindow() && millis() - t0_ < SY_OTA_WINDOW_S * 1000UL) {
      mark("sy:ota-fenster");
      service();
      sy::ioLoopAll();  // Laufzeitgrenze und Verriegelung gelten schon im OTA-Fenster
      delay(5);
    }
    if (safe_) sy::ioIdleAll();  // Safe-Mode: alle Ausgänge im Ruhepegel (auch „Start: an“)
    while (safe_) {  // Safe-Mode: eigenes setup()/loop() laufen nicht
      mark("sy:safe-mode");
      service();
      delay(5);
    }
#if SY_HA
    haActive_ = true;  // ab dem ersten node.loop(): Namen usw. aus setup() sind dann gesetzt
#endif
    ready_ = true;  // eigene Callbacks (onMessage, onConnected) erst ab jetzt
#if SY_SLEEP
    awakeT0_ = millis();  // Wachzeit-Grenze ab hier (nach einem OTA-Fenster)
#endif
#if SY_DUAL
    sy::core1::store(sy::core1::runningRef(), 1);  // ab jetzt darf loop1 schalten/melden (nie im Safe-Mode)
    sy::core1::defer();  // RP: Werte, die loop1 schon vorher gesetzt hat, jetzt senden
    if (sy::core1::used()) {
#if defined(ESP32) && (defined(CONFIG_FREERTOS_UNICORE) || portNUM_PROCESSORS < 2)
      log(SyLevel::Info, "loop1: one core - loop1 runs alternately with loop, not in parallel");
#endif
      if (!sy::core1::start())  // ESP32: Task loop1 (RP2040/RP2350: Kern 1 läuft schon, wartet in node.loop1())
        log(SyLevel::Error, "loop1: task could not be created (%u bytes stack) - loop1 does not run", (unsigned)SY_LOOP1_STACK);
    }
#endif
    mark("setup");
  }

  /** Als erste Zeile von loop1():  node.loop1();
   *  Lebenszeichen für den Watchdog – läuft loop1 SY_LOOP1_WDT_S Sekunden nicht, startet das Gerät neu
   *  (Reset-Grund: sy:loop1-haengt). RP2040/RP2350 starten Kern 1 schon vor setup(): node.loop1()
   *  wartet hier, bis node.begin() fertig ist (OTA-Fenster), im Safe-Mode bleibt Kern 1 hier stehen. */
  void loop1() {
    sy::core1::beat();
    while (!sy::core1::running()) {
#if defined(SY_CORE1_RP)
      if (sy::core1::halted()) sy::core1::park();
#endif
      delay(10);
      sy::core1::beat();
    }
  }
  /** Statt node.loop1(), wenn loop1 schon während des OTA-Fensters laufen muss (z. B. CAN-Empfang,
   *  der keine Nachricht verlieren darf). Wartet nicht auf das Ende von node.begin(); Watchdog-Kopplung
   *  bleibt, im Safe-Mode steht Kern 1 trotzdem. Bis node.begin() fertig ist: HA-Werte aus loop1 gelten
   *  und gehen danach raus, Schalt-Wünsche an SyOutput werden verworfen. RP2040/RP2350; beim ESP32
   *  startet der Task loop1 immer erst nach node.begin(). */
  void loop1Free() {
    sy::core1::beat();
#if defined(SY_CORE1_RP)
    if (sy::core1::halted()) sy::core1::park();
#endif
  }

  /** Am Anfang von loop() aufrufen. Dauert nur wenige Millisekunden. */
  void loop() {
    uint32_t now = millis();
    if (lastLoop_) {
      uint32_t d = now - lastLoop_;
      if (d > loopMax_) loopMax_ = d;
    }
    service();
#if SY_DUAL
    loop1Service();  // Logs aus loop1 ausgeben, Watchdog-Kopplung
#endif
#if SY_SLEEP
    sleepCheck();  // kehrt nicht zurück, wenn das Gerät jetzt schläft
#endif
    mark("sy:io");
    sy::ioLoopAll();  // Eingänge lesen (Prozessabbild für diesen Zyklus), Zeiten der Ausgänge
    if (const char* k = sy::PItem::lateDuplicate()) {  // Variable erst nach begin() angelegt
      sy::PItem::lateDuplicate() = nullptr;
      log(SyLevel::Error, "Persist \"%s\": key already used by another variable (same name or hash) - keeps its start value, is not saved", k);
    }
    mark("loop");
    lastLoop_ = millis();
  }

#if SY_SLEEP
  /** Fertig für dieses Aufwachen: schlafen, sobald alles gesendet und abgeglichen ist (Werte, Logs,
   *  Befehle aus HA). s = Schlafdauer in Sekunden (0 = SY_SLEEP_S). Jedes Mal neu aufrufen. Ohne
   *  Aufruf schläft das Gerät nach SY_SLEEP_AWAKE_S trotzdem. „Wach bleiben“ (OTA, HA) hat Vorrang. */
  void sleepWhenDone(uint32_t s = 0) {
    sleepWanted_ = true;
    sleepFor_ = s ? s : SY_SLEEP_S;
  }
  /** Warum das Gerät läuft: SyWake::Start (Einschalten/Reset/Flashen), ::Timer, ::Pin. */
  sy::Wake wakeReason() const { return wake_; }
  /** Aufwachen seit dem letzten Start. */
  uint32_t wakeCount() const { return wakes_; }
  /** „Wach bleiben“ ist gesetzt (OTA vom Server oder Schalter in HA) – das Gerät schläft nicht. */
  bool stayAwake() const { return stay_; }
#endif

  /** Meldung (printf-Format) an Serial und – mit Baustein logs – an die App. */
  void log(SyLevel lvl, const char* fmt, ...) __attribute__((format(printf, 3, 4))) {
    if ((uint8_t)lvl < SY_LOG_LEVEL) return;
    char line[160];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(line, sizeof(line), fmt, ap);
    va_end(ap);
    static const char L[] = "DIWE";
    if (sy::core1::inLoop1()) {  // Serial und MQTT gehören loop: dort ausgeben (loop1Service)
      sy::core1::queueLog(L[(uint8_t)lvl], line);
      return;
    }
    emitLog(L[(uint8_t)lvl], line);
  }
#define SY_LOGF(lvl, ...) node.log(lvl, __VA_ARGS__)

  void mark(const char* where) {
    if (where == mark_) return;
    mark_ = where;
    sy::persistMark((uint32_t)(uintptr_t)where, sy::checksum(where));
  }

  /** Watchdog füttern, wenn eigener Code einmal länger braucht (z. B. lange Initialisierung). */
  void feed() { sy::wdtFeed(); }

  bool online() { return net_.connected(); }
  bool safeMode() const { return safe_; }
  const char* resetReason() const { return resetText_; }
  const char* lastMark() const { return lastMark_; }
  IPAddress ip() { return net_.ip(); }
#if SY_TIME
  /** Ortszeit (Zeitzone aus dem Baustein time). Vor time.valid nichts schalten! */
  SyTime time() const { return clock_.now(); }
  /** Uhr seit dem Start mindestens einmal gestellt (NTP oder MQTT). */
  bool timeValid() const { return clock_.valid(); }
  /** Sonnenaufgang/-mittag/-untergang heute in Minuten seit Mitternacht (-1 = unbekannt). */
  sy::SunTimes sun() { return clock_.sun(); }
  /** Sekunden seit der letzten Synchronisation (0xFFFFFFFF = noch nie). */
  uint32_t timeSinceSync() const { return clock_.sinceSync(); }
  /** Woher die Zeit zuletzt kam: "ntp", "mqtt" (von der Sketchyard-App) oder "" (noch nie). */
  const char* timeSource() const { return clock_.source(); }
#endif
#if SY_LORA
  /** Funkverbindung (Diagnose: Sendezeit, verworfene Befehle, Zähler …). */
  sy::LoraLink& lora() { return mqtt_; }
#endif
#if SY_LORA_GW
  /** 1.2: LoRa-Gateway lesen (Pakete, zuletzt gehörtes Gerät, Empfang) – z. B. für ein Display. */
  const sy::LoraGateway& loraGateway() const { return lgw_; }
#endif
#if SY_HA
  /** Hauptgerät in HA (Name, Modell, Raum …; Kennung für den Umzug: setUniqueId). */
  HaDevice& haDevice() { return sy::Ha::get().device(); }
#endif

  /** Eigene Nachricht unter sketchyard/<gerät>/dev/<sub> (Grundlage für den HA-Baustein). */
  bool publish(const char* sub, const char* payload, bool retain = false) {
#if SY_MQTT
    char t[96];
    snprintf(t, sizeof(t), "%s/%s", topic_, sub);
    return mqtt_.publish(t, payload, retain);
#else
    (void)sub;
    (void)payload;
    (void)retain;
    return false;
#endif
  }

  /** Befehle von der App (Neustart, Safe-Mode …) – eigene zusätzlich hier anmelden. */
  void onCommand(void (*fn)(const char* cmd)) { userCmd_ = fn; }

  /** Fremdes Topic abonnieren (z. B. Werte einer SPS oder aus HA). Gilt auch nach jeder
   *  Neuverbindung. Nur feste Texte (String-Literale) übergeben. Max. SY_MAX_SUBS Topics. */
  bool subscribe(const char* topic) {
#if SY_MQTT
    if (nSubs_ >= SY_MAX_SUBS) {
      log(SyLevel::Error, "subscribe: SY_MAX_SUBS %u full - %s", (unsigned)SY_MAX_SUBS, topic);
      return false;
    }
    subs_[nSubs_++] = topic;
    if (mqtt_.connected()) mqtt_.subscribe(topic);
    return true;
#else
    (void)topic;
    return false;
#endif
  }
  /** Nachrichten der mit subscribe() abonnierten Topics. */
  void onMessage(void (*fn)(const char* topic, const char* payload)) { userMsg_ = fn; }
  /** Nachricht auf ein beliebiges Topic senden. */
  bool publishTo(const char* topic, const char* payload, bool retain = false) {
#if SY_MQTT
    return mqtt_.publish(topic, payload, retain);
#else
    (void)topic;
    (void)payload;
    (void)retain;
    return false;
#endif
  }
  /** Verbindung zum Broker steht. */
  bool mqttConnected() {
#if SY_MQTT
    return mqtt_.connected();
#else
    return false;
#endif
  }
  /** Wird nach jedem (Neu-)Verbinden mit dem Broker aufgerufen (nach der HA-Discovery). */
  void onConnected(void (*fn)()) { userConn_ = fn; }
  /** Beim Start eines OTA-Updates (nach dem Ruhepegel der Pin-Tabelle): eigene Ausgänge sicher
   *  abschalten, die nicht über SyOutput laufen (während des Updates läuft loop() nicht). Kurz halten,
   *  kein Netz, kein delay. */
  void onOtaStart(void (*fn)()) { otaUser() = fn; }
  /** OTA-Update abgebrochen (Netz weg, falsches Passwort, Flash-Fehler): die alte Firmware läuft weiter,
   *  loop() kommt zurück. Gegenstück zu onOtaStart, z. B. eigene Sperre wieder lösen. Kurz halten, kein Netz. */
  void onOtaError(void (*fn)()) { otaErrUser() = fn; }
  /** Nur wo der Verbindungsaufbau zum Broker blockiert (ESP8266, RP2040/RP2350, ESP32 mit Tiefschlaf; sonst läuft
   *  loop() beim ESP32 ab 1.1 weiter und der Hook wird nicht gebraucht): Antwort abwarten, bis SY_MQTT_CONNACK_MS –
   *  alle ~5 ms aufgerufen – Schutzlogik des Sketches (Endlagen, Pumpenschutz). Kurz halten, kein Netz.
   *  Den TCP-Aufbau selbst kann kein Hook unterbrechen (RP: SY_MQTT_CONNECT_MS begrenzt ihn). */
  void onMqttWait(void (*fn)()) { waitUser() = fn; }
#if SY_MQTT && !SY_LORA
  /** Broker-Verbindung trennen; node.loop() verbindet nach ~2 s neu (eigene Wächter, z. B. „seit
   *  10 min kein Wert vom Fremd-Topic“). Ein toter Broker wird ohnehin nach 1,5 × SY_MQTT_KEEPALIVE erkannt. */
  void mqttReconnect() {
    mqttDrop();
    mqttTry_ = millis();
  }
#endif
#if SY_NETWORK == 2 && !defined(ESP32)
  /** Ethernet-Chip zur Laufzeit neu starten (RP2040/RP2350 + W5500/W5100/ENC28J60), mit RSTn-Pin
   *  über defines SY_ETH_RST. Zähler: ethResets(). */
  bool ethReset() {
    log(SyLevel::Warn, "Ethernet: chip reset");
    return net_.ethReset();
  }
  uint32_t ethResets() const { return net_.ethResets(); }
#endif
#if SY_HA
  /** Umstieg von ArduinoHA: beim ersten Verbinden nach dem Start einmal die alten retained Werte
   *  <base>/<key>/cmd_t bzw. stat_t (auch bri_, rgb_, clr_temp_, temp_, mode_, pct_) lesen, z. B.
   *  base = "aha/Heizung" (Data-Prefix/Geräte-ID wie in der alten Firmware). Gilt nur für Entitäten mit
   *  setRestore(true) und nur, wenn unter dem neuen Sketchyard-Topic nichts liegt (das gewinnt immer).
   *  Die alten Topics bleiben am Broker (Rückweg zur alten Firmware). Fester Text, vor node.begin(). */
  void haLegacyRestore(const char* base) { sy::Ha::get().setLegacyRestore(base); }
#endif

  /** Neustart ohne als Fehlstart zu zählen. */
  void restart() {
    // ESP32: gewollter Neustart mit Netz (z. B. Befehl über MQTT) → diese Firmware funktioniert; sonst
    // spränge der Bootloader in den ersten 60 s nach einem Update auf die vorherige zurück.
    // Ohne Netz (Portal, lange kein WLAN) bleibt der Rücksprung möglich.
    if (net_.connected()) appValid();
    restartAs(sy::F_CLEAN);
  }

private:
  static Sketchyard*& noteSelf() {
    static Sketchyard* s = nullptr;
    return s;
  }
  typedef void (*OtaFn)();
  static OtaFn& waitUser() {
    static OtaFn f = nullptr;
    return f;
  }
  static void mqttWait() {
    sy::wdtFeed();
    if (waitUser()) waitUser()();
  }
  static OtaFn& otaUser() {  // onOtaStart (statisch: ArduinoOTA.onStart nimmt Lambdas ohne Erfassung)
    static OtaFn f = nullptr;
    return f;
  }
  static OtaFn& otaErrUser() {  // onOtaError
    static OtaFn f = nullptr;
    return f;
  }
  sy::Net net_;
#if SY_IMPROV
  sy::Improv improv_;
#endif
  uint32_t t0_ = 0, lastLoop_ = 0, loopMax_ = 0;
  uint32_t boots_ = 0;
  bool safe_ = false, stable_ = false, otaUp_ = false, ready_ = false;
  bool safeOnce_ = false;  // dieser Start: Neustart nach „Kern 1 in malloc/lwIP“ (F_SAFE_ONCE)
  const char* mark_ = nullptr;
  char lastMark_[33] = "";
  char resetText_[24] = "";
  char topic_[64] = "";
  void (*userCmd_)(const char*) = nullptr;
  void (*userMsg_)(const char*, const char*) = nullptr;
  void (*userConn_)() = nullptr;
  const char* subs_[SY_MAX_SUBS];
  uint8_t nSubs_ = 0;
  bool connPending_ = false;
  sy::Reset reset_ = sy::Reset::PowerOn;
#if SY_GW_VERIFY
  sy::OtaVerify ov_;
  bool noNetHeld_ = false;
#endif

  /** Firmware als gut markieren – im LoRa-Gateway nicht, solange die Prüfung nach OTA läuft (ein Neustart
   *  in dieser Zeit führt dann zur vorherigen Firmware zurück). */
  void appValid() {
#if SY_GW_VERIFY
    if (ov_.pending()) return;
#endif
    sy::markAppValid();
  }
  /** OTA erlaubt? LoRa-Gateway: erst nach der Prüfung (sonst würde die Rückfall-Firmware überschrieben). */
  bool otaAllowed() const {
#if SY_GW_VERIFY
    return !ov_.pending();
#else
    return true;
#endif
  }
#if SY_GW_VERIFY
  void verifyStep() {
    switch (ov_.step(millis(), net_.connected(), mqtt_.connected(), lgw_.radioOk() && !safe_)) {
      case sy::OtaVerify::VALID:
        sy::markAppValid();
        log(SyLevel::Info, "New firmware confirmed (WiFi, MQTT and LoRa radio ok)");
        break;
      case sy::OtaVerify::ROLLBACK:
        log(SyLevel::Error, "New firmware not confirmed within %u s (%s) - back to the previous firmware", (unsigned)SY_LORA_GW_VERIFY_S,
            safe_ ? "safe mode" : ov_.missing());
        flushLogs();
#if SY_MQTT
        mqtt_.drain(200);
#endif
        sy::ioSaveAll();
        sy::rollbackNow();
        log(SyLevel::Error, "No previous firmware to go back to - the new one keeps running");
        sy::markAppValid();  // sonst prüft der Bootloader beim nächsten Reset erneut ohne Ziel
        break;
      default: break;
    }
  }
#endif

  /** OTA-Fenster nach dem Start? (sleep: nicht beim Aufwachen) */
  bool otaWindow() const {
#if SY_SLEEP
    return wake_ == sy::Wake::Start;
#else
    return true;
#endif
  }

  // ---------- Baustein sleep ----------
#if SY_SLEEP
  sy::Wake wake_ = sy::Wake::Start;
  uint32_t wakes_ = 0, sleepFor_ = SY_SLEEP_S, awakeT0_ = 0, stayAt_ = 0;
  sy::SleepRtc srtc_{};
  bool sleepWanted_ = false, stay_ = false, netSeen_ = false;
  uint16_t discSafe_ = 0;  // A26b: Entitäten mit sicher gesendeter Discovery (für das Fortsetzen)
#if SY_SLEEP_SYNC
  bool synced_ = false, syncPending_ = false, stayAck_ = false;
  bool syncRetried_ = false;   // A26b/F2: Marke je Verbindung einmal wiederholt
  bool sleepRetried_ = false;  // A26b/F1: nach fehlgeschlagenem drain einmal neu verbunden
  uint32_t syncNonce_ = 0, syncPrev_ = 0, syncUntil_ = 0;
  char awakeTopic_[72] = "", syncTopic_[72] = "";
#else
  const bool synced_ = true;
#endif
#if SY_LORA
  sy::lora::SleepBlock lwake_;  // Stand aus dem RTC-Speicher (Befehlswerte gehen beim ersten loop() an HA)
  bool lwakeHa_ = true;         // Befehlswerte noch nicht übergeben
  uint32_t lsent0_ = 0;         // Uplinks bis zum Verbinden (Schlaf erst nach mind. einem Uplink)
  bool lpolled_ = false;
#if SY_HA
  bool discAll_ = false;  // Discovery samt Liste ist über Funk hinaus, nicht nur in der Warteschlange
  /** 1.1.3: Discovery-Fortschritt über Funk: safe = Einträge, die nicht mehr in der Warteschlange stehen. */
  void discTrack() {
    sy::Ha& ha = sy::Ha::get();
    mqtt_.discProgress(ha.configsSentCount(), ha.configsSent() && !ha.entsDue(), discSafe_, discAll_);
  }
#endif
#endif
#if SY_HA && !SY_LORA
  HaSwitch haStay_{"sy_stay_awake"};
#endif
  static inline Sketchyard* self_ = nullptr;

#if SY_SLEEP_DIAG
  /** Messhilfe: Ring beim Start ausgeben (C3 USB-CDC: bis 3 s auf den Port warten, sonst nichts). */
  void diagDump() {
    for (uint32_t t = millis(); !Serial && millis() - t < 3000;) delay(10);
    if (Serial) sy::diag::dump(sy::diag::ring(), Serial);
  }
#endif

  void sleepBegin() {
    wake_ = sy::wakeCause(reset_);
    sy::sleepRead(srtc_);
    if (srtc_.magic != sy::SLEEP_MAGIC || wake_ == sy::Wake::Start) srtc_ = {sy::SLEEP_MAGIC, 0, 0, 0};
    else srtc_.wakes++;
    wakes_ = srtc_.wakes;
    sy::sleepWrite(srtc_);
    SY_DIAG(sy::diag::begin((uint16_t)wakes_));
    sy::sleepHoldRelease(SY_SLEEP_WAKE_PIN);  // Ausgänge (C3/C6: Weck-Pin) waren im Schlaf festgehalten; ioBeginAll hat den Pegel gesetzt
  }

#if SY_SLEEP_SYNC
  /** Marke an sich selbst: kommt sie zurück, sind alle retained Nachrichten dieser Verbindung da. */
  void syncSend() {
    syncPrev_ = syncPending_ ? syncNonce_ : 0;  // Wiederholung: die erste Marke kann noch verspätet kommen
    syncNonce_ = (millis() ^ (wakes_ << 12) ^ sy::fwTag()) | 1;
    char b[12];
    snprintf(b, sizeof(b), "%lu", (unsigned long)syncNonce_);
    syncPending_ = true;
    synced_ = false;
    syncUntil_ = millis() + 2500;
    mqtt_.publish(syncTopic_, b);
  }
  void syncDone() {
    SY_DIAG(sy::diag::at(sy::diag::rec().msSync, millis()));
    syncPending_ = false;
    synced_ = true;
    netSeen_ = true;
#if SY_HA
    sy::Ha::get().synced();
    // Spiegel des Merkers dev/awake, keine lokale Änderung (sonst verlöre ein spät gelieferter retained Befehl)
    sy::Ha::get().asDevice([&] { haStay_.setState(stay_); });
#endif
  }
  void stayFrom(bool on) {
    if (on == stay_) return;
    stay_ = on;
    stayAt_ = millis();
    if (on)
      log(SyLevel::Info, "Stay awake (at most %d min)", SY_SLEEP_STAY_MAX_S / 60);
    else
      log(SyLevel::Info, "Stay awake ended");
#if SY_HA
    if (synced_) sy::Ha::get().asDevice([&] { haStay_.setState(on); });
#endif
  }
#endif

  void sleepCheck() {
#if SY_SLEEP_SYNC
    if (syncPending_ && (int32_t)(millis() - syncUntil_) >= 0) {  // Marke kam nicht
      SY_DIAG(sy::diag::rec().flags |= sy::diag::F_SYNC_TIMEOUT);
      if (!syncRetried_ && mqtt_.connected()) {
        syncRetried_ = true;  // A26b/F2: einmal erneut (TCP-Wiederholung kann länger dauern als 2,5 s)
        syncSend();
      } else {
        syncDone();
      }
    }
    if (stayAck_ && mqtt_.connected()) {
      stayAck_ = false;
      mqtt_.publish(syncTopic_, "awake");  // „Wach bleiben“ ist angekommen – die App wartet darauf vor dem OTA
    }
#endif
    sy::SleepIn in;
    in.awakeMs = millis() - awakeT0_;
    // Start ohne Netz (Hotspot/Improv) oder mit noch laufender Discovery: länger wach; sonst die kurze Grenze
#if SY_HA && SY_LORA
    discTrack();
    bool discPending = !discAll_;  // 1.1.3: erst fertig, wenn die Warteschlange sie wirklich gesendet hat
#elif SY_HA
    bool discPending = !sy::Ha::get().configsSent();
#else
    const bool discPending = false;
#endif
    in.capMs = sy::awakeCapS(wake_, netSeen_, discPending, SY_SLEEP_START_S, SY_SLEEP_AWAKE_S) * 1000UL;
    in.userDone = sleepWanted_;
#if SY_LORA
    mqtt_.setSleepGap(sleepWanted_ ? sleepFor_ : SY_SLEEP_S, SY_SLEEP_AWAKE_S);
    in.netUp = mqtt_.connected();
#if SY_HA
    in.sendBusy = sy::Ha::get().busy();
#endif
    in.sendBusy = in.sendBusy || !mqtt_.idle();
    // Wartende Befehle bringt das Gateway nur als Antwort auf einen Uplink: wurde in diesem Aufwachen
    // nichts gesendet, einmal abfragen (kleiner Rahmen nur mit ACK). Abgeglichen = Uplink bestätigt oder
    // aufgegeben, nichts mehr in Arbeit.
    bool up = mqtt_.sent() != lsent0_;
    if (in.netUp && in.userDone && !in.sendBusy && !up && !lpolled_) {
      lpolled_ = true;
      mqtt_.poll();
    }
    in.synced = up && mqtt_.idle();
    if (mqtt_.hasDownlink()) netSeen_ = true;  // Gateway hat geantwortet: Firmware gut, Start-Grenze vorbei
#elif SY_MQTT
    in.netUp = mqtt_.connected();
    in.synced = synced_;
#if SY_HA
    in.sendBusy = sy::Ha::get().busy();
#endif
#if SY_LOGS
    in.sendBusy = in.sendBusy || logCount_;
#endif
#else
    in.netUp = true;
    in.synced = true;
#endif
#if SY_HA && !SY_LORA
    // A26b: Fortschritt der Discovery merken (LoRa: discTrack)
    if (discPending && in.netUp) {
      uint16_t n = sy::Ha::get().configsSentCount();
      if (n > discSafe_) discSafe_ = n;
    }
#endif
    in.stay = stay_;
    in.stayMs = millis() - stayAt_;
    in.stayCapMs = SY_SLEEP_STAY_MAX_S * 1000UL;
    sy::SleepGo go = sy::sleepDecide(in);
#if SY_HA
    // A33: zurückgehaltene Werte (setDeadband/setMinInterval) vor dem Schlafen senden – dann erst im nächsten Durchlauf schlafen
    if ((go == sy::SleepGo::Yes || go == sy::SleepGo::Forced) && sy::Ha::get().flushHeld()) return;
#endif
    switch (go) {
      case sy::SleepGo::StayExpired:
        log(SyLevel::Warn, "Stay awake: limit of %d min reached - flag cleared", SY_SLEEP_STAY_MAX_S / 60);
        publish("awake", "", true);
#if SY_SLEEP_SYNC
        stayFrom(false);
#endif
        awakeT0_ = millis();  // normale Regel ab jetzt (Wachzeit-Grenze neu)
        break;
      case sy::SleepGo::Forced:
        log(SyLevel::Warn, "Sleep: awake for %lu s - sleeping although not everything is done%s", (unsigned long)(in.capMs / 1000), in.netUp ? "" : " (no broker)");
        SY_DIAG(sy::diag::rec().flags |= sy::diag::F_FORCED);
        goSleep(false);
        break;
      case sy::SleepGo::Yes: goSleep(true); break;  // kehrt nur zurück, wenn es einmal neu verbindet (F1)
      default: break;
    }
  }

  /** Schlafen. Ohne LoRa: bestätigt der Broker das zuletzt Gesendete nicht, einmal neu verbinden und alles
   *  erneut senden (A26b/F1, mayRetry) – dann kehrt goSleep zurück; nach dem neuen Abgleich schläft das Gerät. */
  void goSleep(bool mayRetry) {
    (void)mayRetry;
    uint32_t s = sleepWanted_ ? sleepFor_ : SY_SLEEP_S;
    log(SyLevel::Debug, "Sleep %lu s", (unsigned long)s);
    mark("sy:sleep");
#if SY_HA
    bool discOk = true;  // A26b/N3: ohne LoRa erst nach bestätigtem drain
#endif
    // geänderte Persist-Variablen in den Flash (RAM ist nach dem Schlaf weg). Zählerstände (SyKeep)
    // liegen im RTC-Speicher; nach dem Aufwachen schreibt SyKeep den Flash einmal je Aufwachen mit
    // Änderung (gut gegen Stromausfall, Verschleiß bei NVS/LittleFS unkritisch)
    sy::persistSaveAll();
    if (netSeen_ && !safe_) {
      // Abgleich mit dem Broker geklappt → kein Fehlstart, Firmware gut (ESP32: sonst spränge der
      // Bootloader nach einem Update beim Aufwachen auf die alte zurück – 60 s „stabil“ erreicht hier keiner)
      sy::BootState p;
      sy::persistRead(p);
      p.boots = 0;
      sy::persistWrite(p);
      appValid();
    }
#if SY_MQTT
    flushLogs();
#if !SY_LORA
    bool wasUp = mqtt_.connected();
#if SY_SLEEP_DIAG
    uint32_t dg0 = millis();
#endif
    bool drained = mqtt_.drain(SY_SLEEP_DRAIN_MS);  // letzte Werte/Logzeilen sicher beim Broker, bevor der Funk aus ist
#if SY_SLEEP_DIAG
    if (!drained) sy::diag::rec().flags |= sy::diag::F_DRAIN_FAIL;
    sy::diag::rec().drain10 = sy::diag::ten(millis() - dg0);
    sy::diag::rec().pubs = sy::diag::u8(mqtt_.diagPubs);
#endif
    if (sy::sleepRetry(drained, wasUp, mayRetry, sleepRetried_)) {
      sleepRetried_ = true;
      SY_DIAG(sy::diag::rec().flags |= sy::diag::F_RETRY);
      mqtt_.disconnect();              // mqttLoop verbindet neu: Abos, Abgleich-Marke, Zustände erneut
      mqttTry_ = millis() - mqttWait_;  // sofort, nicht erst nach der Wartezeit
      return;
    }
#if SY_HA
    discOk = drained;  // nicht bestätigt: Discovery gilt nicht als sicher, nächstes Aufwachen sendet erneut
#endif
#else
    // laufenden Stop-and-wait zu Ende bringen (Wiederholungen nur in den ersten SY_LORA_SLEEP_FINISH_MS)
    for (uint32_t t0 = millis(); mqtt_.finishStep(millis() - t0 < SY_LORA_SLEEP_FINISH_MS);) {
      sy::wdtFeed();
      delay(1);
    }
#endif
#if SY_HA && SY_LORA
    discTrack();  // letzter Rahmen ist jetzt bestätigt oder aufgegeben
#endif
    mqtt_.disconnect();
#endif
#if SY_HA
#if SY_LORA
    const bool discAll = discAll_;  // was noch in der Warteschlange steht, geht mit dem Schlaf verloren
#else
    const bool discAll = sy::Ha::get().configsSent();
#endif
    // ganz gesendet → beim Aufwachen keine Discovery; sonst A26b: beim nächsten Aufwachen ab hier weiter
    sy::discCommit(srtc_.discTag, srtc_.discDone, discOk, discAll, discSafe_, sy::fwTag());
#endif
    sy::sleepWrite(srtc_);
#if SY_LORA
    // Stand für das stille Aufwachen (noch unbestätigter Rahmen und wartende Werte gelten als verloren), Funkchip schlafen legen
    mqtt_.toSleep(syLoraRtc_);
#if SY_HA
    bool full = false;
    syLoraRtc_.haLen = (uint16_t)sy::Ha::get().saveCmdStates(syLoraRtc_.ha, sizeof syLoraRtc_.ha, &full);
    if (full) log(SyLevel::Warn, "LoRa sleep: command values need more than %u bytes - the rest is not restored (SY_LORA_SLEEP_STATE)", (unsigned)sizeof syLoraRtc_.ha);
#endif
    syLoraRtc_.seal(sy::fwTag());
#endif
    SY_DIAG(sy::diag::rec().awake10 = sy::diag::ms16(millis() / 10); sy::diag::rec().flags &= (uint8_t)~sy::diag::F_OPEN);
    sy::deepSleep(s, SY_SLEEP_WAKE_PIN, SY_SLEEP_WAKE_LEVEL);
  }
#endif

  void restartAs(uint32_t flag) {
    sy::ioSaveAll();
    sy::BootState p;
    sy::persistRead(p);
    p.flags |= flag;
    sy::persistWrite(p);
    delay(100);
    sy::restart();
  }

  // ---------- Start: Bootzähler, Safe-Mode ----------
  void bootLogic() {
    sy::BootState p;
    sy::persistRead(p);
    sy::Reset r = sy::resetReason();
    reset_ = r;
    strncpy(resetText_, sy::resetText(r), sizeof(resetText_) - 1);
    if (r == sy::Reset::DeepSleep) p.mark = 0;  // Aufwachen: die letzte Stelle war das Schlafengehen
    if ((p.magic & 0xFFFF0000u) != sy::MAGIC || r == sy::Reset::PowerOn) p = {sy::MAGIC, 0, 0, sy::fwTag()};
    // Merker einer anderen Firmware (neu geflasht per USB oder OTA): Safe-Mode-Befehl und
    // Fehlstarts gelten nicht für die neue Firmware
    if ((p.flags & ~(uint32_t)sy::F_MASK) != sy::fwTag()) {
      p.flags = (p.flags & sy::F_OTA_DONE) | sy::F_FORCE_NORMAL;
      p.mark = 0;
      strncpy(resetText_, "new firmware", sizeof(resetText_) - 1);
    }
    // letzte Stelle (nur wenn Adresse und Prüfsumme passen → gleiche Firmware)
    if (p.mark && sy::plausibleAddr(p.mark) && !(p.flags & sy::F_OTA_DONE)) {
      const char* s = reinterpret_cast<const char*>(p.mark);
      size_t n = 0;
      while (n < sizeof(lastMark_) - 1 && s[n] >= 32 && s[n] < 127) n++;
      if (s[n] == 0 && n && sy::checksum(s) == (p.magic & 0xFFFF)) memcpy(lastMark_, s, n + 1);
    }
    if (p.flags & sy::F_OTA_DONE) strncpy(resetText_, "new firmware", sizeof(resetText_) - 1);
    // Monitor öffnen (USB) und Reset-Taste sind kein Fehlstart – nur wo der Chip das sicher meldet
    // (ESP32-Familie). Absturz, Watchdog, Brownout und ungewollter Neustart zählen weiter; der
    // Neustart ohne Netz (F_KEEP) zählt nicht und lässt den Zähler stehen (sy/boot.h).
    // Der Firmware-Rücksprung nach OTA hängt nicht daran (Bootloader, erst Netz macht sie gültig).
#if defined(ESP32)
    const bool reliable = true;
#else
    const bool reliable = false;
#endif
    p.boots = sy::nextBoots(p.boots, p.flags, sy::resetCounts(r, reliable));
    // mit LoRa auch ohne ota: eine Absturz-Schleife endet sendefrei im Safe-Mode
    safeOnce_ = (p.flags & sy::F_SAFE_ONCE) != 0;  // Zähler läuft normal weiter (kein Zurücksetzen)
    safe_ = (p.flags & sy::F_FORCE_SAFE) || safeOnce_ || ((SY_OTA || SY_LORA) && sy::safeByBoots(p.boots, SY_SAFE_BOOTS));
    if (safe_ && !(p.flags & sy::F_FORCE_SAFE) && p.boots > SY_SAFE_BOOTS + 1) p.boots = SY_SAFE_BOOTS + 1;
    boots_ = p.boots;
    p.flags = sy::fwTag() | (safe_ && (p.flags & sy::F_FORCE_SAFE) ? sy::F_FORCE_SAFE : 0);
    p.mark = 0;
    sy::persistWrite(p);
  }

  void becameStable() {
    stable_ = true;
    if (safe_) return;
    sy::BootState p;
    sy::persistRead(p);
    p.boots = 0;
    sy::persistWrite(p);
    appValid();
    log(SyLevel::Info, "stable for %d s", SY_STABLE_S);
  }

#if SY_TIME
  sy::Clock clock_;
  uint32_t timeSyncs_ = 0;
#if SY_HA && SY_TIME_HA
  HaBinarySensor haTimeOk_{"sy_zeit_gueltig"};
  HaSensor haTimeSync_{"sy_letzte_sync"};
#endif
  /** Neue Synchronisation: einmal ins Log und an HA. */
  void timeChanged() {
    if (clock_.syncs() == timeSyncs_) return;
    bool first = !timeSyncs_;
    timeSyncs_ = clock_.syncs();
    SyTime t = clock_.now();
    if (first)
      log(SyLevel::Info, "Time valid (%s): %04u-%02u-%02u %02u:%02u, UTC%+d min", clock_.source(), t.year, t.month, t.day, t.hour, t.minute, t.utcOffset);
#if SY_HA && SY_TIME_HA
    haTimeOk_.setState(true);
    time_t e = (time_t)t.epoch;
    struct tm u;
    gmtime_r(&e, &u);
    char iso[28];
    snprintf(iso, sizeof(iso), "%04d-%02d-%02dT%02d:%02d:%02d+00:00", u.tm_year + 1900, u.tm_mon + 1, u.tm_mday, u.tm_hour, u.tm_min, u.tm_sec);
    haTimeSync_.setValue(iso);
#endif
  }
#endif

  // ---------- Netzwerk, OTA, MQTT ----------
#if SY_NETWORK
  // Netz weg/wieder da ins Log: die Zeilen warten im Ringpuffer und kommen nach dem Verbinden über MQTT
  bool netWas_ = false, netEver_ = false;
  uint32_t netAt_ = 0, netGen_ = 0;
  void netWatch() {
    bool up = net_.connected();
    if (up == netWas_) return;
    uint32_t now = millis();
    if (!up)
      log(SyLevel::Warn, "Network lost");
    else if (netEver_)
      log(SyLevel::Info, "Network back after %lu s", (unsigned long)((now - netAt_) / 1000));
    else if (now - t0_ >= 20000UL)
      log(SyLevel::Warn, "Network up only %lu s after start", (unsigned long)((now - t0_) / 1000));
    netAt_ = now;
    netWas_ = up;
    if (up) netEver_ = true;
  }
#endif
  void service() {
    sy::wdtFeed();
    net_.loop();
#if SY_IMPROV
    // Improv-Serial: nur im OTA-Fenster, im Safe-Mode und ohne WLAN (sonst gehört Serial dem Sketch)
    if (!ready_ || safe_ || !net_.connected() || improv_.busy()) improv_.loop(net_);
#endif
#if SY_GW_VERIFY
    // neue Firmware in Prüfung: kein Netz-Neustart, die Prüf-Frist entscheidet (Rückfall mit Grund im Log)
    if (net_.restartWanted() && net_.restartNoNet() && ov_.holdNoNetRestart()) {
      if (!noNetHeld_) noNetHeld_ = true, log(SyLevel::Warn, "WiFi: no network - the new firmware check decides (no restart)");
    } else
#endif
    if (net_.restartWanted()) {
      if (net_.restartNoNet()) {
        // lange kein Netz: kein Fehlstart, setzt den Zähler aber auch nicht zurück (ein Safe-Mode bleibt;
        // er endet nur mit „normal starten“, Neustart-Befehl, Einschalten oder neuer Firmware) und macht
        // keine neue Firmware gültig
#if SY_NETWORK == 1
        log(SyLevel::Warn, "WiFi: restart (no network for a long time)");
#else
        log(SyLevel::Warn, "Network: restart (no network for a long time)");
#endif
        restartAs(sy::F_KEEP);
      } else {
        log(SyLevel::Warn, "WiFi: restart (new credentials)");
        restart();
      }
    }
#if SY_TIME
    if (net_.connected()) clock_.netUp();
    clock_.loop();
    timeChanged();
#endif
    SY_DIAG(auto& dg = sy::diag::rec(); if (net_.connected()) sy::diag::at(dg.msNet, millis()); else if (dg.msNet != sy::diag::NEVER) dg.flags |= sy::diag::F_NET_LOST);
#if SY_NETWORK
    netWatch();
#endif
#if SY_ETH_FALLBACK && SY_MQTT && !SY_LORA
    // LAN↔WLAN gewechselt: die alte Verbindung hängt an der anderen Schnittstelle → sofort neu
    if (net_.gen() != netGen_) {
      netGen_ = net_.gen();
      mqttDrop();
      mqttTry_ = millis() - mqttWait_;
    }
#endif
    if (net_.connected()) {
#if SY_OTA_NET
      if (!otaUp_ && otaAllowed()) startOta();
      if (otaUp_) ArduinoOTA.handle();
#endif
#if SY_MQTT && !SY_LORA
      mqttLoop();
#endif
    }
#if SY_LORA
    if (!safe_) {  // Safe-Mode: Funk schweigt
      mark("sy:lora");
      mqttLoop();  // Funk statt Netz: senden/empfangen ohne Netzwerk
      loraDiag();
    }
#endif
#if SY_LORA_GW
    if (!safe_) {  // Funk unabhängig vom Netz: Uplinks werden auch ohne Broker geprüft und gezählt
      mark("sy:lora-gw");
      lgw_.loop();
      lgwDiag();
    }
#endif
#if SY_GW_VERIFY
    verifyStep();  // nach OTA: gültig mit WLAN + MQTT + Funk, sonst nach SY_LORA_GW_VERIFY_S zurück
#endif
    // stabil = SY_STABLE_S ohne Absturz; mit Netzwerk erst, wenn das Netz steht (sonst kein Rücksprung
    // möglich), ohne Netzwerk-Baustein (z. B. nur LoRa) allein nach der Laufzeit. loop1 (mit
    // Lebenszeichen) muss gerade laufen – ein hängendes loop1 setzt den Fehlstart-Zähler nicht zurück.
    if (!stable_ && (net_.connected() || SY_NETWORK == 0) && millis() - t0_ > SY_STABLE_S * 1000UL &&
        sy::core1::sinceBeat(millis()) <= 5000) becameStable();
  }

#if SY_LORA && SY_HA
  HaSensor haAir_{"sy_lora_airtime"};
  HaSensor haRej_{"sy_lora_rejected"};
  HaSensor haRep_{"sy_lora_repeated"};  // Wiederholungen ohne Bestätigung (A26)
  HaSensor haLost_{"sy_lora_lost"};     // nach 3 Versuchen bzw. ohne Sendezeit aufgegeben
  uint32_t loraDiagAt_ = 0;
  void loraDiag() {
    if (!haActive_ || (loraDiagAt_ && millis() - loraDiagAt_ < 300000UL)) return;  // alle 5 min (Sendezeit)
    loraDiagAt_ = millis();
    if (!loraDiagAt_) loraDiagAt_ = 1;  // nicht |1: kann > millis() sein → Überlauf, doppelte Sendung
    uint16_t pm = mqtt_.airtimePermille();
    haAir_.setValue(pm / 10.0f);
    haRej_.setValue((unsigned long)mqtt_.rejected());
    haRep_.setValue((unsigned long)mqtt_.repeated());
    haLost_.setValue((unsigned long)mqtt_.lost());
    if (mqtt_.waiting()) log(SyLevel::Warn, "LoRa: airtime used up - sending waits (%u blocked)", (unsigned)mqtt_.blocked());
  }
#elif SY_LORA
  void loraDiag() {}
#endif

#if SY_LORA_GW
  // Geräteliste vom Server: SY_LORA_GW_NAME_i (Topic-Name), SY_LORA_GW_KEY_i (32 Hex), SY_LORA_GW_HA_i (HA-Kennung),
  // SY_LORA_GW_LABEL_i (Gerätename in HA)
#define SY_LGW_D(i) {SY_LORA_GW_NAME_##i, SY_LORA_GW_KEY_##i, SY_LORA_GW_HA_##i, SY_LORA_GW_LABEL_##i}
  static const sy::lora::GwDevice* lgwDevices() {
    static const sy::lora::GwDevice d[] = {
#if SY_LORA_GW_N > 0
        SY_LGW_D(0),
#endif
#if SY_LORA_GW_N > 1
        SY_LGW_D(1),
#endif
#if SY_LORA_GW_N > 2
        SY_LGW_D(2),
#endif
#if SY_LORA_GW_N > 3
        SY_LGW_D(3),
#endif
#if SY_LORA_GW_N > 4
        SY_LGW_D(4),
#endif
#if SY_LORA_GW_N > 5
        SY_LGW_D(5),
#endif
#if SY_LORA_GW_N > 6
        SY_LGW_D(6),
#endif
#if SY_LORA_GW_N > 7
        SY_LGW_D(7),
#endif
#if SY_LORA_GW_N > 8
        SY_LGW_D(8),
#endif
#if SY_LORA_GW_N > 9
        SY_LGW_D(9),
#endif
#if SY_LORA_GW_N > 10
        SY_LGW_D(10),
#endif
#if SY_LORA_GW_N > 11
        SY_LGW_D(11),
#endif
#if SY_LORA_GW_N > 12
        SY_LGW_D(12),
#endif
#if SY_LORA_GW_N > 13
        SY_LGW_D(13),
#endif
#if SY_LORA_GW_N > 14
        SY_LGW_D(14),
#endif
#if SY_LORA_GW_N > 15
        SY_LGW_D(15),
#endif
#if SY_LORA_GW_N > 16
#error "Sketchyard lora_gateway: at most 16 radio devices"
#endif
#if SY_LORA_GW_N == 0
        {"", "", ""},
#endif
    };
    return d;
  }
#undef SY_LGW_D
  sy::LoraGateway lgw_;
  HaSensor haGwAir_{"sy_lgw_airtime"};
  HaSensor haGwForeign_{"sy_lgw_foreign"};
  HaSensor haGwForeignNet_{"sy_lgw_foreign_net"};    // A33: fremdes Netz (v2 fremde Netz-ID, v1 ohne passenden Schlüssel)
  HaSensor haGwOwnUnknown_{"sy_lgw_own_unknown"};    // A33: eigene Netz-ID, Gerät unbekannt oder Tag falsch
  uint32_t lgwDiagAt_ = 0, lgwSaveWarn_ = 0;

  void lgwBegin() {
#ifdef SY_LANG_DE
    const bool de = true;
#else
    const bool de = false;
#endif
#ifdef SY_LORA_GW_NETKEY
    const char* netKey = SY_LORA_GW_NETKEY;  // A31: Hauptschlüssel, nie im Log
#else
    const char* netKey = nullptr;
#endif
    const char* e = lgw_.begin(mqtt_, lgwDevices(), SY_LORA_GW_N, SKETCHYARD_ID, sy::Ha::get().device().uniqueId(), SY_HA_PREFIX, de, netKey);
    if (e)
      log(SyLevel::Error, "LoRa gateway: %s", e);
    else if (safe_)
      log(SyLevel::Warn, "LoRa gateway: safe mode - radio asleep, nothing is received or sent");
    else
      log(SyLevel::Info, "LoRa gateway: %.3f MHz SF%d BW%lu kHz %d dBm, band %s, %u devices, %u learn slots", SY_LORA_FREQ_HZ / 1e6, SY_LORA_SF, (unsigned long)(SY_LORA_BW_HZ / 1000),
          lgw_.powerDbm(), lgw_.band()->name, (unsigned)SY_LORA_GW_N, (unsigned)SY_LORA_GW_DYN);
    if (lgw_.blocksCleared())
      log(SyLevel::Warn, "LoRa gateway: block list cleared on start (flag \"clear block list\", once per firmware) - %u device(s) unblocked",
          (unsigned)lgw_.blocksClearedCount());
#ifndef SY_LORA_GW_NETKEY
    log(SyLevel::Info, "LoRa gateway: no network key - blocking works, unblocking only by rebuilding with \"clear block list\"");
#endif
    if (safe_) lgw_.silence();
    haGwAir_.setName(SY_T("LoRa airtime used", "LoRa Sendezeit verbraucht"));
    haGwAir_.setEntityCategory(HaEntity::Diagnostic);
    haGwAir_.setIcon("mdi:timer-sand");
    haGwAir_.setUnit("%");
    haGwAir_.setStateClass("measurement");
    haGwAir_.setPrecision(1);
    haGwForeign_.setName(SY_T("LoRa foreign frames", "LoRa fremde Funkpakete"));
    haGwForeign_.setEntityCategory(HaEntity::Diagnostic);
    haGwForeign_.setIcon("mdi:radio-tower");
    haGwForeign_.setStateClass("total_increasing");
    haGwForeignNet_.setName(SY_T("LoRa foreign network", "LoRa fremdes Netz"));
    haGwForeignNet_.setEntityCategory(HaEntity::Diagnostic);
    haGwForeignNet_.setIcon("mdi:radio-tower");
    haGwForeignNet_.setStateClass("total_increasing");
    haGwOwnUnknown_.setName(SY_T("LoRa own network, unknown", "LoRa eigenes Netz, unbekannt"));
    haGwOwnUnknown_.setEntityCategory(HaEntity::Diagnostic);
    haGwOwnUnknown_.setIcon("mdi:help-network-outline");
    haGwOwnUnknown_.setStateClass("total_increasing");
  }
  void lgwDiag() {
    sy::LoraGateway::Core::Ev ev;
    uint32_t dev;
    while (lgw_.takeEvent(ev, dev)) lgwEvent(ev, dev);
    if (lgw_.saveErrors() != lgwSaveWarn_) {
      lgwSaveWarn_ = lgw_.saveErrors();
      log(SyLevel::Error, "LoRa gateway: state not saved (flash) - commands wait until it works");
    }
    if (!haActive_ || (lgwDiagAt_ && millis() - lgwDiagAt_ < 60000UL)) return;
    lgwDiagAt_ = millis();
    if (!lgwDiagAt_) lgwDiagAt_ = 1;
    haGwAir_.setValue(lgw_.airtimePermille() / 10.0f);
    haGwForeign_.setValue((unsigned long)lgw_.foreign());
    haGwForeignNet_.setValue((unsigned long)lgw_.foreignNet());
    haGwOwnUnknown_.setValue((unsigned long)lgw_.ownUnknown());
  }
  /** A31-Ereignisse: nur devId, nie Schlüssel, Nonce oder MAC. */
  void lgwEvent(sy::LoraGateway::Core::Ev ev, uint32_t dev) {
    using C = sy::LoraGateway::Core;
    const unsigned long id = (unsigned long)dev;
    switch (ev) {
      case C::EV_LEARNED: log(SyLevel::Info, "LoRa gateway: device %08lx learned (network key)", id); break;
      case C::EV_RENAMED: log(SyLevel::Info, "LoRa gateway: device %08lx changed its name/HA id", id); break;
      case C::EV_HELLO_BAD: log(SyLevel::Warn, "LoRa gateway: device %08lx HELLO rejected (name does not match, invalid, HA id not sketchyard_<name> or taken)", id); break;
      case C::EV_UNBOUND_FREED: log(SyLevel::Warn, "LoRa gateway: device %08lx never sent a valid HELLO - learn slot freed", id); break;
      case C::EV_FULL: log(SyLevel::Warn, "LoRa gateway: device %08lx not learned - all learn slots taken (forget a device)", id); break;
      case C::EV_BLOCKED: log(SyLevel::Warn, "LoRa gateway: device %08lx blocked", id); break;
      case C::EV_BLOCK_KNOWN: log(SyLevel::Info, "LoRa gateway: device %08lx was already blocked", id); break;
      case C::EV_BLOCK_FULL: log(SyLevel::Error, "LoRa gateway: block list full - device %08lx not blocked", id); break;
      case C::EV_UNBLOCKED: log(SyLevel::Warn, "LoRa gateway: device %08lx unblocked", id); break;
      case C::EV_NOT_BLOCKED: log(SyLevel::Info, "LoRa gateway: device %08lx was not blocked", id); break;
      case C::EV_UNBLOCK_FAIL: log(SyLevel::Warn, "LoRa gateway: unblock of %08lx rejected (wrong proof) - new challenge", id); break;
      case C::EV_UNBLOCK_EARLY: log(SyLevel::Warn, "LoRa gateway: unblock attempt ignored (at most one per minute)"); break;
      case C::EV_UNBLOCK_NOKEY:
        log(SyLevel::Warn, "LoRa gateway: unblock not possible without network key - rebuild the gateway with \"clear block list\"");
        break;
      case C::EV_FORGOTTEN: log(SyLevel::Info, "LoRa gateway: device %08lx forgotten (slot free, replay protection kept)", id); break;
      case C::EV_FORGET_LIST: log(SyLevel::Warn, "LoRa gateway: device %08lx is in the device list - remove it there and rebuild", id); break;
      case C::EV_FORGET_UNKNOWN: log(SyLevel::Info, "LoRa gateway: forget %08lx - no such learned device", id); break;
      case C::EV_BAD_PAYLOAD: log(SyLevel::Warn, "LoRa gateway: control message ignored (format)"); break;
      case C::EV_SAVE_ERR: log(SyLevel::Error, "LoRa gateway: device %08lx state not saved (flash) - valid until restart", id); break;
      case C::EV_UPGRADED: log(SyLevel::Info, "LoRa gateway: device %08lx moved to protocol v2 (old v1 slot freed, same HA device)", id); break;
      default: break;
    }
  }
#endif

#if SY_OTA_NET
  void startOta() {
    otaUp_ = true;
    ArduinoOTA.setHostname(SKETCHYARD_DEVICE);
#ifdef SKETCHYARD_OTA_PORT
    ArduinoOTA.setPort(SKETCHYARD_OTA_PORT);
#endif
#ifdef SKETCHYARD_OTA_PASSWORD
    ArduinoOTA.setPassword(SKETCHYARD_OTA_PASSWORD);
#endif
#if defined(ARDUINO_ARCH_RP2040)
    // RP2040/RP2350: Update.write(client) nimmt die Firmware ohne Rückruf an, solange Daten kommen –
    // bei großer Firmware (> ~8 s) schlug sonst der Watchdog zu. Ein Timer (Interrupt, 1 s) füttert
    // ihn deshalb, solange der Updater vorankommt. Kommen OTA_STALL_MS lang keine Daten (Netz weg,
    // Sender hängt), hört er auf → Watchdog → Neustart mit der alten Firmware.
    ArduinoOTA.onStart([]() {
      sy::ioSaveAll();  // Zählerstände in den Flash, bevor die neue Firmware kommt
      sy::ioIdleAll();  // während des Updates läuft kein loop() → Ausgänge sicher aus
      if (otaUser()) otaUser()();  // eigene Ausgänge außerhalb der Pin-Tabelle
      otaPos_ = 0;
      otaLast_ = millis();
      add_repeating_timer_ms(-1000, &Sketchyard::otaTick, nullptr, &otaTimer_);
    });
    ArduinoOTA.onError([](ota_error_t) {
      cancel_repeating_timer(&otaTimer_);
      if (otaErrUser()) otaErrUser()();
    });
#else
    ArduinoOTA.onError([](ota_error_t) {
      if (otaErrUser()) otaErrUser()();
    });
    ArduinoOTA.onStart([]() {
      sy::ioSaveAll();  // Zählerstände in den Flash, bevor die neue Firmware kommt
      sy::ioIdleAll();  // während des Updates läuft kein loop() → Ausgänge sicher aus
      if (otaUser()) otaUser()();  // eigene Ausgänge außerhalb der Pin-Tabelle
      sy::wdtFeed();
    });
#endif
    ArduinoOTA.onProgress([](unsigned int, unsigned int) { sy::wdtFeed(); });  // Upload blockiert loop()
    ArduinoOTA.onEnd([]() {
      sy::BootState p;
      sy::persistRead(p);
      p.flags |= sy::F_OTA_DONE;
      sy::persistWrite(p);
    });
    ArduinoOTA.begin();
#if defined(ESP8266) || defined(ESP32)
    MDNS.addServiceTxt("arduino", "tcp", "sy_version", FW_VERSION);
#endif
    log(SyLevel::Info, "Network up: %s, OTA ready", net_.ip().toString().c_str());
  }
#if defined(ARDUINO_ARCH_RP2040)
  static constexpr uint32_t OTA_STALL_MS = 30000;
  static inline repeating_timer_t otaTimer_;
  static inline volatile size_t otaPos_ = 0;
  static inline volatile uint32_t otaLast_ = 0;
  static bool otaTick(repeating_timer_t*) {
    size_t p = Update.progress();
    uint32_t now = millis();
    if (p != otaPos_) {
      otaPos_ = p;
      otaLast_ = now;
    }
    if (now - otaLast_ < OTA_STALL_MS) sy::wdtFeed();  // sonst: Watchdog löst nach SY_WDT_S aus
    return true;
  }
#endif
#endif

#if SY_MQTT
#if SY_LORA
  sy::LoraLink mqtt_;  // gleiche Methoden wie sy::Mqtt
#else
  WiFiClient tcp_;
  sy::Mqtt mqtt_;
#endif
#if SY_MQTT_ASYNC
  sy::MqttDial<WiFiClient> dial_;  // Aufbau in Schritten, loop() läuft weiter
#endif
  uint32_t mqttTry_ = 0, mqttWait_ = 2000, lastState_ = 0, mqttFailAt_ = 0;
  uint16_t mqttFails_ = 0;  // Fehlversuche seit dem letzten Verbinden (eine Warnung je Ausfall)
  char avail_[72] = "", cmdTopic_[72] = "";
#if SY_HA
  bool haActive_ = false, haUp_ = false;
#endif
#if SY_HA_VALUES
  sy::HaValues haValues_;
#endif
#if SY_WATCH_ON
  sy::watch::Watch watch_;
  char watchSet_[80] = "", watchW_[80] = "";
  bool watchSub_ = false, watchSetSub_ = false, watchSaid_ = false;

  /** SY_WATCH: Abos (sobald Variablen angemeldet sind), Liste und geänderte Werte senden. */
  void watchLoop() {
    if (!watchSaid_) {
      watchSaid_ = true;
      if (sy::watch::list().dropped)
        log(SyLevel::Warn, "SY_WATCH: %u variables more than %u - not shown", (unsigned)sy::watch::list().dropped, (unsigned)SY_WATCH_MAX);
      if (const char* ln = sy::watch::list().longName)
        log(SyLevel::Warn, "SY_WATCH: name \"%.39s...\" is empty or longer than %u characters - not shown", ln, (unsigned)sy::watch::WATCH_NAME_MAX);
      if (const char* d = sy::watch::duplicate()) log(SyLevel::Error, "SY_WATCH: name \"%s\" is used twice - writing goes to the first one", d);
    }
    if (!sy::watch::count()) return;
    if (!watchSub_) {
      if (!watchSetSub_) mqtt_.subscribe(watchSet_);
      mqtt_.subscribe(watchW_);
      watchSub_ = watchSetSub_ = true;
    }
    watch_.loop(millis(), [this](const char* sub, const char* p) { return publish(sub, p); });
  }
  /** Schreiben aus der App: nur RW-Variablen in ihren Grenzen; jede Änderung ins Log (wer, alt → neu). */
  void watchWrite(const char* payload) {
    sy::watch::Watch::Result r = watch_.write(payload);
    if (r.err == sy::watch::Err::Ok)
      log(SyLevel::Info, "Watch: %s %s -> %s (by %s)", r.name, r.old_, r.new_, r.who);
    else
      log(SyLevel::Warn, "Watch: writing \"%s\" refused (%s)", r.name, sy::watch::errName(r.err));
    char a[128];
    sy::watch::Watch::ack(a, sizeof a, r);
    publish("watch/ack", a);
  }
#endif

#if !SY_LORA
  /** Verbindung trennen, auch mitten im Aufbau. */
  void mqttDrop() {
#if SY_MQTT_ASYNC
    dial_.abort();
#endif
    mqtt_.disconnect();
  }
#endif

  void mqttLoop() {
    if (!mqtt_.connected()) {
#if SY_HA
      if (haUp_) sy::Ha::get().disconnected();
      haUp_ = false;
#endif
      SY_DIAG(if (sy::diag::rec().msBroker != sy::diag::NEVER) sy::diag::rec().flags |= sy::diag::F_BROKER_LOST);
#if SY_MQTT_ASYNC
      if (!dial_.active()) {
        if (millis() - mqttTry_ < mqttWait_) return;
        dial_.start(mqtt_, SY_MQTT_HOST, SY_MQTT_PORT);
      }
#else
      if (millis() - mqttTry_ < mqttWait_) return;
      mqttTry_ = millis();
#endif
      mark("sy:mqtt-verbinden");
      sy::wdtFeed();
#if SY_SLEEP
      // kein Last Will: jeder Schlaf trennte sonst „offline“ – tote Geräte zeigt expire_after der Sensoren
      const char* will = nullptr;
#else
      const char* will = avail_;
#endif
      char cid[48];
      snprintf(cid, sizeof(cid), "sy-%s", SKETCHYARD_ID);
#ifdef SY_MQTT_USER
      const char* user = SY_MQTT_USER;
#else
      const char* user = nullptr;
#endif
#ifdef SY_MQTT_PASSWORD
      const char* pass = SY_MQTT_PASSWORD;
#else
      const char* pass = nullptr;
#endif
#if SY_LORA
      const char* host = "lora";  // LoRa: kein Broker, Funk bereit genügt
#if SY_HA
      mqtt_.setHaId(sy::Ha::get().device().uniqueId());  // A31: Gateway legt gelernte Geräte damit an
#endif
#else
      const char* host = SY_MQTT_HOST;
#endif
#if SY_MQTT_ASYNC
      sy::Step st = dial_.step(mqtt_, tcp_, cid, user, pass, will, "offline");
      if (st == sy::Step::Busy) return;
      mqttTry_ = millis();  // Wartezeit zählt ab dem Ende des Versuchs
      bool up = st == sy::Step::Ok;
#else
      bool up = mqtt_.connect(host, SY_MQTT_PORT, cid, user, pass, will, "offline");
#endif
      if (!up) {
        mqttWait_ = mqttWait_ < 60000 ? mqttWait_ * 2 : 60000;
        if (!mqttFails_) {
          mqttFailAt_ = millis();
#if SY_LORA
          Serial.printf("[W] MQTT %s:%d not reachable (rc %u)\n", host, SY_MQTT_PORT, mqtt_.lastRc());
#else
          // Ringpuffer: kommt nach dem Verbinden; rc 0 = keine TCP-Verbindung (sonst Antwort des Brokers, z. B. 5 = Anmeldung)
          if (mqtt_.lastRc())
            log(SyLevel::Warn, "MQTT %s:%d refused (rc %u)", host, SY_MQTT_PORT, mqtt_.lastRc());
          else
            log(SyLevel::Warn, "MQTT %s:%d not reachable", host, SY_MQTT_PORT);
#endif
        }
        if (mqttFails_ < 0xFFFF) mqttFails_++;
        return;
      }
      mqttWait_ = 2000;
#if !SY_LORA
      if (mqttFails_)
        log(SyLevel::Info, "MQTT connected after %lu s (%u attempts failed)", (unsigned long)((millis() - mqttFailAt_) / 1000), (unsigned)mqttFails_);
      else
        Serial.println("[I] MQTT connected");  // nur seriell: „WLAN einrichten“ (Improv) wartet auf diese Zeile oder „refused (rc …)“
#endif
      mqttFails_ = 0;
      SY_DIAG(auto& dg = sy::diag::rec(); sy::diag::at(dg.msBroker, millis()); if (dg.conns < 255) dg.conns++);
#if SY_WATCH_ON
      // Anforderung der App schon vor „online“ abonnieren: Sie fragt an, sobald das Gerät online ist – das Abo nach
      // setup() und HA-Discovery kam dafür zu spät. Schreiben (watch/w) und Antworten erst in watchLoop().
      watchSub_ = false;
      watchSetSub_ = sy::watch::count() > 0;  // SY_WATCH erst in setup(): Abo in watchLoop()
      if (watchSetSub_) mqtt_.subscribe(watchSet_);
#endif
#if SY_LORA && SY_SLEEP
      lsent0_ = mqtt_.sent();
      if (!mqtt_.resumed())  // still aufgewacht: "online" liegt retained, Abos hält das Gateway
#endif
        mqtt_.publish(avail_, "online", true);
      mqtt_.subscribe(cmdTopic_);
#if SY_HA_VALUES
      if (const char* t = haValues_.subTopic()) mqtt_.subscribe(t);  // retained Werte kommen gleich danach
#endif
#if SY_SLEEP_SYNC
      mqtt_.subscribe(awakeTopic_);
      mqtt_.subscribe(syncTopic_);
      synced_ = false;
      syncPending_ = false;
      syncRetried_ = false;
      syncPrev_ = 0;
#endif
#if SY_TIME
      mqtt_.subscribe("sketchyard/time");  // Ersatz für NTP: die App sendet die Zeit jede Minute
#endif
      for (uint8_t i = 0; i < nSubs_; i++) mqtt_.subscribe(subs_[i]);
#if SY_LORA_GW
      if (!safe_) lgw_.connected();  // Abos der Funkgeräte erneuern, Diagnose-Discovery
#endif
      connPending_ = true;
      lastState_ = 0;
#if SY_SLEEP_SYNC && !SY_HA
      syncSend();  // ohne HA: Abos stehen, Marke gleich senden
#endif
    }
    mqtt_.loop();
#if SY_LORA
    if (mqtt_.takeSubsFull())
      log(SyLevel::Warn, "LoRa: subscription memory full (SY_LORA_SUBS_MEM %u) - after a gateway request some subscriptions return only at the next start",
          (unsigned)SY_LORA_SUBS_MEM);
#endif
#if SY_HA_VALUES
    if (ready_) HaValue::poll();  // onChange erst nach setup(), nie mitten im Empfang
#endif
#if SY_HA
    if (haActive_ && mqtt_.connected()) {
      if (!haUp_) {
        mark("sy:ha-discovery");
#if SY_LORA && SY_SLEEP
        // still aufgewacht: Befehlswerte aus dem RTC-Speicher (nach setup(), damit die Callbacks stehen)
        if (lwakeHa_ && mqtt_.resumed()) sy::Ha::get().wakeQuiet(lwake_.ha, lwake_.haLen);
        lwakeHa_ = false;
#endif
        sy::Ha::get().connected();
        haUp_ = true;
#if SY_SLEEP_SYNC
        syncSend();  // nach den HA-Abos: kommt die Marke zurück, sind die retained Befehle da
#endif
      }
      sy::Ha::get().loop();
    }
#endif
    if (connPending_ && ready_ && mqtt_.connected()) {
      connPending_ = false;
      if (userConn_) userConn_();
    }
#if SY_WATCH_ON
    if (ready_ && mqtt_.connected()) watchLoop();
#endif
#if SY_STATUS
    if (!lastState_ || millis() - lastState_ > 60000UL) publishState();
#endif
#if SY_LOGS
    flushLogs();
#endif
  }

  void publishState() {
    lastState_ = millis();
    char js[512];
    int n = snprintf(js, sizeof(js),
                     "{\"version\":\"%s\",\"lib\":\"%s\",\"uptime\":%lu,\"ip\":\"%s\",\"reset\":\"%s\",\"at\":\"%s\",\"safe_mode\":%s,"
                     "\"boots\":%lu,\"loop_max_ms\":%lu,\"heap\":%lu,\"stable\":%s",
                     FW_VERSION, SKETCHYARD_LIB_VERSION, (unsigned long)(millis() / 1000), net_.ip().toString().c_str(), resetText_, lastMark_, safe_ ? "true" : "false",
                     (unsigned long)boots_, (unsigned long)loopMax_, (unsigned long)sy::freeHeap(), stable_ ? "true" : "false");
#if SY_NETWORK == 1
    // nur WLAN hat ein Signal (Ethernet: kein rssi statt 0)
    // wie ESPHome: Signal in % (-100 dBm = 0 %, -50 dBm = 100 %), Neuverbindungen seit dem Start
    int r = net_.rssi();
    int pct = r ? constrain(2 * (r + 100), 0, 100) : 0;
    n += snprintf(js + n, sizeof(js) - n, ",\"rssi\":%d,\"rssi_pct\":%d,\"reconnects\":%lu", r, pct, (unsigned long)(net_.connects() ? net_.connects() - 1 : 0));
#if SY_WIFI_STORE
    // WLAN am Gerät geändert (Portal/Improv): nur ob, nie Name oder Passwort
    n += snprintf(js + n, sizeof(js) - n, ",\"wifi_stored\":%s,\"wifi_from_store\":%s", net_.hasStored() ? "true" : "false", net_.fromStore() ? "true" : "false");
#endif
#endif
#if SY_SLEEP
    n += snprintf(js + n, sizeof(js) - n, ",\"wake\":\"%s\",\"wakes\":%lu,\"sleep_s\":%lu,\"stay_awake\":%s", sy::wakeText(wake_), (unsigned long)wakes_,
                  (unsigned long)(sleepWanted_ ? sleepFor_ : SY_SLEEP_S), stay_ ? "true" : "false");
#endif
    float tc;
    if (sy::chipTemp(tc)) n += snprintf(js + n, sizeof(js) - n, ",\"temp\":%.1f", tc);
    snprintf(js + n, sizeof(js) - n, "}");
    publish("state", js, true);
  }

  static void onMsgStatic(const char* topic, const char* payload, void* ctx) { static_cast<Sketchyard*>(ctx)->onMsg(topic, payload); }
  void onMsg(const char* topic, const char* payload) {
#if SY_HA_VALUES
    // immer übernehmen – auch vor setup()-Ende und nach der Abgleich-Marke (aedes liefert retained spät)
    if (haValues_.message(topic, payload, mqtt_.lastRetained())) return;
#endif
#if SY_SLEEP_SYNC
    if (!strcmp(topic, syncTopic_)) {
      uint32_t n = strtoul(payload, nullptr, 10);
      if (syncPending_ && (n == syncNonce_ || (syncPrev_ && n == syncPrev_))) {
        SY_DIAG(sy::diag::rec().flags |= sy::diag::F_SYNC_OK);
        syncDone();
      }
      return;
    }
    if (!strcmp(topic, awakeTopic_)) {
      bool on = !strcmp(payload, "1");
      stayFrom(on);
      if (on) stayAck_ = true;  // Bestätigung für die App (OTA wartet darauf), gesendet in sleepCheck()
      return;
    }
#endif
#if SY_HA
    if (haActive_ && sy::Ha::get().message(topic, payload)) return;
#endif
#if SY_LORA_GW
    if (!safe_ && lgw_.message(topic, payload)) return;  // Befehl für ein Funkgerät: wartet auf dessen Uplink
#endif
#if SY_TIME
    if (!strcmp(topic, "sketchyard/time")) {
      clock_.fromMqtt(payload);
      return;
    }
#endif
#if SY_WATCH_ON
    if (!strcmp(topic, watchSet_)) {
      watch_.set(payload, millis());
      return;
    }
    if (!strcmp(topic, watchW_)) {
      watchWrite(payload);
      return;
    }
#endif
    if (strcmp(topic, cmdTopic_)) {
      if (ready_ && userMsg_) userMsg_(topic, payload);
      return;
    }
    sy::BootState p;
    if (!strcmp(payload, "restart")) {
      log(SyLevel::Warn, "Restart on command");
      flushLogs();
      restart();
    } else if (!strcmp(payload, "normal")) {
      log(SyLevel::Warn, "Normal start on command");
      flushLogs();
      sy::ioSaveAll();
      sy::persistRead(p);
      p.flags = sy::fwTag() | sy::F_FORCE_NORMAL;
      sy::persistWrite(p);
      appValid();  // Befehl kam übers Netz → Firmware gut (kein Rücksprung; Gateway: erst nach der Prüfung)
      delay(100);
      sy::restart();
    } else if (!strcmp(payload, "safe")) {
      log(SyLevel::Warn, "Safe mode on command");
      flushLogs();
      sy::ioSaveAll();
      sy::persistRead(p);
      p.flags = sy::fwTag() | sy::F_FORCE_SAFE;
      sy::persistWrite(p);
      appValid();
      delay(100);
      sy::restart();
    } else if (!strcmp(payload, "state")) {
      publishState();
#if SY_HA
    } else if (!strcmp(payload, "discovery")) {
      if (haUp_) {
#if SY_SLEEP
        sy::Ha::get().setSkipDiscovery(false);  // ausdrücklich verlangt → auch beim Aufwachen senden
        sy::discRestart(srtc_.discTag, srtc_.discDone, discSafe_);
#if SY_LORA
        discAll_ = false;
#endif
#endif
        sy::Ha::get().connected();  // HA-Discovery und Zustände neu senden (z. B. Gateway neu)
#if SY_SLEEP_SYNC
        syncSend();
#endif
      }
#endif
#if SY_WIFI_STORE
    } else if (!strcmp(payload, "wifi_forget")) {
      bool used = net_.forgetStored();
      log(SyLevel::Warn, used ? "Stored WiFi deleted - restart with the compiled-in one" : "Stored WiFi deleted");
      if (used) {
        flushLogs();
        restart();
      }
      publishState();
#endif
    } else if (userCmd_) {
      userCmd_(payload);
    }
  }
#endif

  void emitLog(char lvl, const char* line) {
    Serial.printf("[%c] %s\n", lvl, line);
#if SY_LOGS
    queueLog(lvl, line);
#endif
  }

  // ---------- loop1 (zwei Kerne): Logs ausgeben, Watchdog-Kopplung ----------
#if SY_DUAL
  uint32_t loop1Lost_ = 0, loop1Drops_ = 0, loop1Events_ = 0, loop1DropsAt_ = 0, loop1EventsAt_ = 0;
  bool loop1Hint_ = false, loop1DropsSaid_ = false, loop1EventsSaid_ = false;
  void loop1Service() {
    sy::core1::LogLine l;
    for (uint8_t i = 0; i < SY_LOOP1_LOG_N && sy::core1::logs().pop(l); i++) emitLog(l.lvl, l.text);
    char m[64];
    uint32_t lost = sy::core1::logs().dropped();
    if (lost != loop1Lost_) {
      snprintf(m, sizeof(m), "loop1: %lu log lines lost", (unsigned long)(lost - loop1Lost_));
      loop1Lost_ = lost;
      emitLog('W', m);
    }
    uint32_t drops = sy::core1::load(sy::core1::textDrops());
    // loop lief zu selten (oder kein Speicher): Werte aus loop1 verworfen – höchstens alle 10 s eine Zeile
    // Merker statt „millis() | 1“: der Zeitstempel läge sonst 1 ms vorn → Unterlauf, doppelte Zeile
    if (drops != loop1Drops_ && (!loop1DropsSaid_ || millis() - loop1DropsAt_ >= 10000UL)) {
      snprintf(m, sizeof(m), "loop1: %lu HA values dropped", (unsigned long)(drops - loop1Drops_));
      loop1Drops_ = drops;
      loop1DropsAt_ = millis();
      loop1DropsSaid_ = true;
      emitLog('W', m);
    }
    uint32_t ev = sy::core1::load(sy::core1::eventDrops());
    if (ev != loop1Events_ && (!loop1EventsSaid_ || millis() - loop1EventsAt_ >= 10000UL)) {  // HaEvent/Trigger/Tag aus loop1: nur aus loop senden (SyQueue)
      snprintf(m, sizeof(m), "loop1: %lu HA events not sent - send events from loop", (unsigned long)(ev - loop1Events_));
      loop1Events_ = ev;
      loop1EventsAt_ = millis();
      loop1EventsSaid_ = true;
      emitLog('W', m);
    }
#if defined(SY_CORE1_RP) && SY_LOOP1_WDT_S
    // RP: kein Lebenszeichen ohne node.loop1() – einmal darauf hinweisen (kein Reset)
    if (!loop1Hint_ && sy::core1::used() && !sy::core1::load(sy::core1::beatRef()) && millis() - t0_ >= SY_LOOP1_WDT_S * 1000UL) {
      loop1Hint_ = true;
      emitLog('W', "loop1 watchdog inactive: call node.loop1() in loop1()");
    }
#endif
#if SY_LOOP1_WDT_S
    // loop1 hängt (nur wenn es ein Lebenszeichen gab: node.loop1() bzw. ESP32-Task): loop füttert den
    // Watchdog nicht mehr → echter Watchdog-Reset, die Stelle zeigt der Reset-Grund
    if (sy::core1::sinceBeat(millis()) > SY_LOOP1_WDT_S * 1000UL) {
      log(SyLevel::Error, "loop1 has not run for %u s - watchdog restart", (unsigned)SY_LOOP1_WDT_S);
      mark("sy:loop1-haengt");
      for (;;) delay(100);
    }
#endif
  }
#endif

  // ---------- Logs: Ringpuffer bis MQTT steht, Ratenbegrenzung ----------
#if SY_LOGS
  static constexpr int LOG_N = 16;
  char logBuf_[LOG_N][120];
  uint8_t logHead_ = 0, logCount_ = 0;
  uint32_t logDropped_ = 0, tokens_ = 20, lastRefill_ = 0;

  void queueLog(char lvl, const char* line) {
    uint32_t now = millis();
    tokens_ += (now - lastRefill_) / 100;  // 10 Zeilen/s, max. 20 auf einmal
    lastRefill_ = now;
    if (tokens_ > 20) tokens_ = 20;
    if (!tokens_) {
      logDropped_++;
      return;
    }
    tokens_--;
    char* slot = logBuf_[(logHead_ + logCount_) % LOG_N];
    if (logCount_ == LOG_N) {
      logHead_ = (logHead_ + 1) % LOG_N;  // ältesten überschreiben
      logDropped_++;
    } else
      logCount_++;
    snprintf(slot, 120, "%c|%lu|%s", lvl, (unsigned long)(now / 1000), line);
  }
  void flushLogs() {
    if (!mqtt_.connected()) return;
    if (logDropped_) {
      char m[48];
      snprintf(m, sizeof(m), "W|%lu|%lu lines dropped", (unsigned long)(millis() / 1000), (unsigned long)logDropped_);
      publish("log", m);
      logDropped_ = 0;
    }
    while (logCount_) {
      if (!publish("log", logBuf_[logHead_])) return;
      logHead_ = (logHead_ + 1) % LOG_N;
      logCount_--;
    }
  }
#else
  void flushLogs() {}
#endif
};
