// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// Baustein network: WLAN (ESP8266, ESP32, Pico W) oder Ethernet über lwIP (arduino-pico:
// W5500, W5100S, ENC28J60; ESP32: LAN8720 über RMII, z. B. WT32-ETH01). DHCP, Hostname, Neuverbindung,
// Neustart nach SY_NET_RESTART_S ohne Link.
// WLAN mit mehreren Access-Points gleichen Namens: stärksten zuerst, dann einzeln durchprobieren
// (manche APs lehnen ESP8266 ab – Befund 2026-12-01).
// WLAN-Notfall (SY_AP_AFTER_S): nach so vielen Sekunden ohne WLAN Hotspot „<gerät>-setup“ mit
// Passwort SY_AP_PASSWORD und Einrichtungsseite; dort eingegebene Zugangsdaten werden gespeichert
// (wifisetup.h) und vor den einkompilierten probiert.
#include "platform.h"

#ifndef SY_NETWORK
#if defined(ESP8266) || defined(ESP32) || defined(ARDUINO_RASPBERRY_PI_PICO_W) || defined(ARDUINO_RASPBERRY_PI_PICO_2W)
#define SY_NETWORK 1
#else
#define SY_NETWORK 2
#endif
#endif
#ifndef SY_NET_RESTART_S
#define SY_NET_RESTART_S 60
#endif
#if SY_SLEEP
// Tiefschlaf: Ohne Netz beendet die Wachzeit-Grenze das Aufwachen (Gerät schläft). Ein Neustart würde
// sonst das Startfenster (SY_SLEEP_START_S) immer neu beginnen – das Gerät käme nie zum Schlafen.
#undef SY_NET_RESTART_S
#define SY_NET_RESTART_S 0
#endif
#ifndef SY_IMPROV
#define SY_IMPROV 0
#endif
// ESP32-C3 SuperMini: schlecht abgestimmte Antenne, mit voller Sendeleistung scheitert oft der WLAN-Aufbau.
// Standard 8,5 dBm (34 × 0,25 dBm); die App-Option tx_power überschreibt das.
#if defined(ARDUINO_NOLOGO_ESP32C3_SUPER_MINI) && !defined(SY_WIFI_TX_QDBM)
#define SY_WIFI_TX_QDBM 34
#endif

#if SY_NETWORK == 0
#include "net0.h"  // ohne Netzwerk (z. B. nur LoRa)
#else

#if SY_NETWORK == 1
#if defined(ESP8266)
#include <ESP8266WiFi.h>
#else
#include <WiFi.h>
#endif
#ifndef SY_WIFI_SSID
#error "Sketchyard network (WiFi): SY_WIFI_SSID missing – choose WiFi name and password in the tab Blocks"
#endif
#ifndef SY_WIFI_PASSWORD
#define SY_WIFI_PASSWORD ""
#endif
#if defined(SY_AP_AFTER_S)
#define SY_HOTSPOT 1
#ifndef SY_AP_PASSWORD
#error "Sketchyard network: the hotspot needs a password (secret ap_password, at least 8 characters) – an open hotspot is not intended"
#endif
static_assert(sizeof(SY_AP_PASSWORD) >= 9 && sizeof(SY_AP_PASSWORD) <= 64, "Sketchyard network: the hotspot password (ap_password) must have 8 to 63 characters");
#if defined(ESP8266)
#include <ESP8266WebServer.h>
#else
#include <WebServer.h>
#endif
#include <DNSServer.h>
#else
#define SY_HOTSPOT 0
#endif
#define SY_WIFI_STORE (SY_HOTSPOT || SY_IMPROV)
#if SY_WIFI_STORE
#include "wifisetup.h"
#endif
// A26b/F3: nach dem Tiefschlaf direkt zum letzten AP (Kanal/BSSID nur im RTC-Speicher), Suche nur als Rückfall
#ifndef SY_WIFI_FAST
#if defined(ESP32) && SY_SLEEP
#define SY_WIFI_FAST 1
#else
#define SY_WIFI_FAST 0
#endif
#endif
#ifndef SY_WIFI_FAST_MS
#define SY_WIFI_FAST_MS 3000  // so lange auf den direkten Anschluss warten, dann normal suchen
#endif
#if SY_WIFI_FAST
#if !defined(ESP32)
#error "SY_WIFI_FAST: only ESP32 family (RTC memory)"
#endif
#include <esp_attr.h>
#include <esp_system.h>
#include "wififast.h"
namespace sy {
RTC_NOINIT_ATTR static wfast::Rec rtcWifiFast;  // nur RTC: nie Flash/NVS, nie Log
}
#endif
#elif SY_NETWORK == 2
#define SY_HOTSPOT 0
#define SY_WIFI_STORE 0
#undef SY_IMPROV
#define SY_IMPROV 0  // nur WLAN
#if SY_SLEEP
#error "Sketchyard network: no deep sleep with Ethernet (the PHY stays powered) - use WiFi or switch sleep off"
#endif
#if defined(ESP32)
// ESP32 mit LAN8720 (RMII). Pins und Takt aus der Board-Variante (WT32-ETH01: Adresse 1, MDC 23,
// MDIO 18, Power 16, Takt GPIO0 als Eingang); ohne Variante die WT32-ETH01-Werte.
#ifndef SY_ETH_CHIP
#define SY_ETH_CHIP 8720
#endif
#if SY_ETH_CHIP != 8720
#error "Sketchyard network: on the ESP32 only the LAN8720 (chip lan8720); W5500, W5100S and ENC28J60 only on the Raspberry Pi Pico"
#endif
#if !defined(CONFIG_IDF_TARGET_ESP32)
#error "Sketchyard network: LAN8720 (RMII) only on the classic ESP32 - not on C3/S3"
#endif
#include <ETH.h>
#include <WiFi.h>  // WiFiClient läuft über jede Netzwerk-Schnittstelle
#ifndef ETH_PHY_TYPE
#define ETH_PHY_TYPE ETH_PHY_LAN8720
#endif
#ifndef ETH_PHY_ADDR
#define ETH_PHY_ADDR 1
#endif
#ifndef ETH_PHY_MDC
#define ETH_PHY_MDC 23
#endif
#ifndef ETH_PHY_MDIO
#define ETH_PHY_MDIO 18
#endif
#ifndef ETH_PHY_POWER
#define ETH_PHY_POWER 16
#endif
#ifndef ETH_CLK_MODE
#define ETH_CLK_MODE ETH_CLOCK_GPIO0_IN
#endif
#else
#if !defined(ARDUINO_ARCH_RP2040)
#error "Sketchyard network: Ethernet only on the Raspberry Pi Pico (W5500, W5100S, ENC28J60) and the ESP32 (LAN8720)"
#endif
#ifndef SY_ETH_CHIP
#define SY_ETH_CHIP 5500
#endif
#ifndef SY_ETH_CS
#define SY_ETH_CS 17  // WIZnet W5500-EVB-Pico/-Pico2
#endif
#include <WiFi.h>  // WiFiClient läuft über jede lwIP-Schnittstelle
#include <pico/unique_id.h>
#if SY_ETH_CHIP == 5500
#include <W5500lwIP.h>
#define SY_ETH_CLASS Wiznet5500lwIP
#elif SY_ETH_CHIP == 5100
#include <W5100lwIP.h>
#define SY_ETH_CLASS Wiznet5100lwIP
#elif SY_ETH_CHIP == 28
#include <ENC28J60lwIP.h>
#define SY_ETH_CLASS ENC28J60lwIP
#else
#error "Sketchyard network: SY_ETH_CHIP 5500, 5100 or 28"
#endif
#endif  // ESP32 / arduino-pico
#endif

// 0.23: LAN→WLAN-Rückfall (nur ESP32 mit LAN8720): nach SY_ETH_FALLBACK_S ohne LAN ins WLAN, LAN wieder
// da und 10 s stabil → WLAN aus, MQTT neu über LAN. Ein Neustart ohne Netz erst, wenn beide fehlen.
#if SY_NETWORK == 2 && defined(ESP32) && defined(SY_ETH_WIFI_SSID)
#define SY_ETH_FALLBACK 1
#ifndef SY_ETH_WIFI_PASSWORD
#define SY_ETH_WIFI_PASSWORD ""
#endif
#ifndef SY_ETH_FALLBACK_S
#define SY_ETH_FALLBACK_S 20
#endif
#elif defined(SY_ETH_WIFI_SSID)
#error "Sketchyard network: WiFi fallback only with Ethernet on the ESP32 (LAN8720, e.g. WT32-ETH01)"
#else
#define SY_ETH_FALLBACK 0
#endif

namespace sy {

/** Netz-Meldungen (Hotspot): Sketchyard leitet sie ins Log (Serial + Ringpuffer → MQTT); ohne Ziel nur Serial. */
inline void (*&netNote())(char, const char*) {
  static void (*f)(char, const char*) = nullptr;
  return f;
}
inline void netSay(char lvl, const char* m) {
  if (netNote())
    netNote()(lvl, m);
  else
    Serial.printf("[%c] %s\n", lvl, m);
}

class Net {
public:
  void begin(const char* hostname) {
    host_ = hostname;
    since_ = millis();
#if SY_NETWORK == 1
    loadCreds();
    WiFi.persistent(false);
    WiFi.mode(WIFI_STA);
#if defined(ESP8266) || defined(ESP32)
    WiFi.setHostname(host_);
    WiFi.setAutoReconnect(false);  // Neuverbindung macht dieser Baustein (mit AP-Auswahl)
#endif
#if defined(ESP32)
    WiFi.setSleep(false);  // Stromsparen machte den C3 zeitweise unerreichbar
#endif
#if SY_WIFI_FAST
    if (esp_reset_reason() == ESP_RST_POWERON) wfast::clear(rtcWifiFast);  // Einschalten: RTC-Inhalt ist Zufall
    if (fastStart()) return;
#endif
    startScan();
#elif defined(ESP32)
    Network.setHostname(host_);  // vor begin: gilt für die neue Schnittstelle
    if (!ETH.begin(ETH_PHY_TYPE, ETH_PHY_ADDR, ETH_PHY_MDC, ETH_PHY_MDIO, ETH_PHY_POWER, ETH_CLK_MODE)) hwError_ = true;
#else
    pico_unique_board_id_t id;
    pico_get_unique_board_id(&id);
    uint8_t mac[6] = {0x02, id.id[3], id.id[4], id.id[5], id.id[6], id.id[7]};  // lokal verwaltet
#ifdef SY_ETH_MAC
    // feste MAC aus der Gerätedefinition (defines: SY_ETH_MAC: "02:00:00:00:00:01"),
    // z. B. vom alten Sketch – die DHCP-Reservierung im Router bleibt gültig
    uint8_t fixed[6];
    if (sy::macFrom(SY_ETH_MAC, fixed)) memcpy(mac, fixed, 6);
#endif
    memcpy(mac_, mac, 6);
    eth_.setHostname(host_);
    ethHwReset();
    if (!eth_.begin(mac)) hwError_ = true;
#endif
  }

#if SY_NETWORK == 2 && !defined(ESP32)
  /** Laufzeit-Neustart des Ethernet-Chips (z. B. nach langer Funkstille / hängendem W5500): lwIP-
   *  Schnittstelle beenden, Chip per RSTn zurücksetzen (defines: SY_ETH_RST, W5500-EVB-Pico: 20),
   *  neu starten. Blockiert ~0,3 s; MQTT verbindet danach selbst neu. true = Chip antwortet. */
  bool ethReset() {
    eth_.end();
    ethHwReset();
    hwError_ = !eth_.begin(mac_);
    ++ethResets_;
    return !hwError_;
  }
  uint32_t ethResets() const { return ethResets_; }
#endif

private:
#if SY_NETWORK == 2 && !defined(ESP32)
  uint8_t mac_[6] = {0};
  uint32_t ethResets_ = 0;
  void ethHwReset() {
#ifdef SY_ETH_RST
    pinMode(SY_ETH_RST, OUTPUT);
    digitalWrite(SY_ETH_RST, LOW);
    delay(2);
    digitalWrite(SY_ETH_RST, HIGH);
    delay(150);  // W5500: PLL stabil nach ≤ 1 ms, Register nach ~50 ms sicher
#endif
  }
#endif

public:

  /** Bei jedem Durchlauf: Zustand weiterschalten, nie lange warten. */
  void loop() {
#if SY_HOTSPOT
    hotspotLoop();
#endif
#if SY_ETH_FALLBACK
    fallbackStep();
#endif
    bool up = connected();
    if (up) {
      since_ = millis();
      if (!wasUp_) {
        wasUp_ = true;
        upAt_ = millis();
        ++connects_;
#if SY_WIFI_STORE
        fromStore_ = ci_ < nCreds_ && creds_[ci_].stored;
#endif
#if SY_WIFI_FAST
        wfast::connected(rtcWifiFast, cred().ssid, ci_, (uint8_t)WiFi.channel(), WiFi.BSSID(), fast_, fwTag());
        fast_ = false;
#endif
      }
      return;
    }
    if (wasUp_) {
      wasUp_ = false;
      since_ = millis();
#if SY_NETWORK == 1
      startScan();
#endif
    }
#if SY_HOTSPOT
    // Mit Hotspot kein schneller Neustart (der würde ihn abschalten): erst nach 30 min ohne WLAN,
    // und nie, während jemand am Hotspot hängt
    if (!SY_SLEEP && millis() - since_ > 1800000UL && !apClients() && !restartAt_) {
      restartAt_ = millis();  // Neustart ohne Netz (Sketchyard: zählt nicht, Zähler bleibt)
      if (!restartAt_) restartAt_ = 1;
      noNet_ = true;
    }
    if (apOn_ && apClients()) return;  // jemand richtet ein → nicht suchen (Kanalwechsel stört)
#if defined(ARDUINO_ARCH_RP2040)
    if (apOn_) return;  // Pico W: Hotspot und WLAN-Suche nicht gleichzeitig
#endif
#elif SY_NET_RESTART_S > 0
    // Neustart ohne Netz über Sketchyard: zählt nicht als Fehlstart (sonst brächte ein Router-Ausfall
    // das Gerät nach wenigen Minuten in den Safe-Mode), setzt den Zähler aber auch nicht zurück
    if (millis() - since_ > SY_NET_RESTART_S * 1000UL && !restartAt_) {
      restartAt_ = millis();
      if (!restartAt_) restartAt_ = 1;
      noNet_ = true;
    }
#endif
#if SY_NETWORK == 1
    wifiStep();
#endif
  }

  bool connected() {
#if SY_NETWORK == 1
#if SY_HOTSPOT && defined(ARDUINO_ARCH_RP2040)
    if (apOn_) return false;  // Pico W meldet im Hotspot-Betrieb WL_CONNECTED
#endif
    return WiFi.status() == WL_CONNECTED;
#elif defined(ESP32)
#if SY_ETH_FALLBACK
    if (fbOn_ && !ethUp()) return WiFi.status() == WL_CONNECTED;
#endif
    return ethUp();
#else
    return !hwError_ && eth_.connected();
#endif
  }
  IPAddress ip() {
#if SY_NETWORK == 1
    return WiFi.localIP();
#elif defined(ESP32)
#if SY_ETH_FALLBACK
    if (fbOn_ && !ethUp()) return WiFi.localIP();
#endif
    return ETH.localIP();
#else
    return eth_.localIP();
#endif
  }
  int rssi() {
#if SY_NETWORK == 1
    return connected() ? WiFi.RSSI() : 0;
#elif SY_ETH_FALLBACK
    return fbOn_ && !ethUp() && WiFi.status() == WL_CONNECTED ? WiFi.RSSI() : 0;
#else
    return 0;
#endif
  }
  /** Zählt Wechsel der Schnittstelle (LAN↔WLAN-Rückfall): Sketchyard verbindet MQTT dann neu. */
  uint32_t gen() const { return gen_; }
  /** Gerade im WLAN-Rückfall (LAN fehlt)? */
  bool onFallback() const {
#if SY_ETH_FALLBACK
    return fbOn_;
#else
    return false;
#endif
  }
  bool hardwareError() const { return hwError_; }
  uint32_t connects() const { return connects_; }

  /** Gespeicherte Zugangsdaten vorhanden (Portal/Improv)? */
  bool hasStored() const {
#if SY_WIFI_STORE
    return nCreds_ && creds_[0].stored;
#else
    return false;
#endif
  }
  /** Verbunden mit den gespeicherten Zugangsdaten (= WLAN am Gerät geändert)? */
  bool fromStore() const {
#if SY_WIFI_STORE
    return fromStore_ && wasUp_;
#else
    return false;
#endif
  }
  bool hotspotOn() const {
#if SY_HOTSPOT
    return apOn_;
#else
    return false;
#endif
  }
  /** Gespeicherte Zugangsdaten löschen. true = sie waren in Gebrauch (Neustart nötig). */
  bool forgetStored() {
#if SY_WIFI_STORE
    bool used = fromStore();
    wifiForget();
    loadCreds();
    return used;
#else
    return false;
#endif
  }
  /** Neue Zugangsdaten speichern (Portal, Improv). false = ungültig oder Speicher fehlt. */
  bool storeCreds(const char* ssid, const char* pass) {
#if SY_WIFI_STORE
    if (!wifiCredOk(ssid, pass) || !wifiSave(ssid, pass)) return false;
    loadCreds();
    return true;
#else
    (void)ssid;
    (void)pass;
    return false;
#endif
  }
  /**
   * Netze suchen für eine Anzeige (Improv): wartet einen laufenden Hintergrund-Suchlauf ab (ESP32 kann
   * nicht zwei gleichzeitig). Ergebnis mit WiFi.SSID(i) usw. lesen, danach scanUiDone().
   */
  int scanUi() {
#if SY_NETWORK == 1
#if defined(ESP8266) || defined(ESP32)
    if (scanning_) {
      uint32_t t = millis();
      while (WiFi.scanComplete() == WIFI_SCAN_RUNNING && millis() - t < 12000UL) {
        wdtFeed();
        delay(50);
      }
      WiFi.scanDelete();
      scanning_ = false;
    }
#endif
    wdtFeed();
    int n = WiFi.scanNetworks();
    wdtFeed();
    return n;
#else
    return 0;
#endif
  }
  void scanUiDone() {
#if SY_NETWORK == 1
#if defined(ESP8266) || defined(ESP32)
    WiFi.scanDelete();
#endif
    if (!connected()) startScan();  // eigene Suche neu beginnen (die abgebrochene fehlt sonst)
#endif
  }

  /** Sofort neu verbinden, gespeicherte Zugangsdaten zuerst (Improv). */
  void retryNow() {
#if SY_NETWORK == 1
#if SY_WIFI_FAST
    fast_ = false;
    wfast::clear(rtcWifiFast);  // neue Zugangsdaten: normal suchen
#endif
    ci_ = 0;
    since_ = millis();
    wasUp_ = false;
#if SY_HOTSPOT && defined(ARDUINO_ARCH_RP2040)
    if (apOn_) apStop();
#endif
    startScan();
#endif
  }
  /** Portal oder lange kein Netz: Neustart gewollt (Sketchyard sichert dann Zählerstände und startet neu). */
  bool restartWanted() const { return restartAt_ && (int32_t)(millis() - restartAt_) >= 0; }
  /** Der gewollte Neustart kommt von „lange kein Netz“ (nicht vom Portal). */
  bool restartNoNet() const { return noNet_; }

private:
  const char* host_ = "";
  uint32_t since_ = 0, upAt_ = 0, restartAt_ = 0;
  bool wasUp_ = false, noNet_ = false;
  bool hwError_ = false;
  uint32_t connects_ = 0, gen_ = 0;

#if SY_NETWORK == 2 && defined(ESP32)
  bool ethUp() { return !hwError_ && ETH.linkUp() && ETH.hasIP(); }
#endif
#if SY_ETH_FALLBACK
  bool fbOn_ = false;
  uint32_t ethDownAt_ = 0, ethUpAt_ = 0;
  void fallbackStep() {
    uint32_t now = millis();
    if (ethUp()) {
      ethDownAt_ = 0;
      if (!ethUpAt_) ethUpAt_ = now ? now : 1;  // nicht now|1: das kann > now sein → now - x läuft über
      if (fbOn_ && now - ethUpAt_ > 10000UL) {  // LAN stabil zurück → WLAN aus
        WiFi.disconnect(true);
        WiFi.mode(WIFI_OFF);
        fbOn_ = false;
        ++gen_;
        netSay('I', "LAN back - WiFi fallback off");
      }
      return;
    }
    ethUpAt_ = 0;
    if (!ethDownAt_) ethDownAt_ = now ? now : 1;
    if (!fbOn_ && now - ethDownAt_ > (uint32_t)(SY_ETH_FALLBACK_S) * 1000UL) {
      WiFi.mode(WIFI_STA);
      WiFi.setSleep(false);
      WiFi.setAutoReconnect(true);
      WiFi.begin(SY_ETH_WIFI_SSID, SY_ETH_WIFI_PASSWORD);
      fbOn_ = true;
      ++gen_;
      char m[56];
      snprintf(m, sizeof(m), "No LAN for %u s - WiFi fallback on", (unsigned)(SY_ETH_FALLBACK_S));
      netSay('W', m);
    }
  }
#endif

#if SY_NETWORK == 1
  struct Cred {
    const char* ssid;
    const char* pass;
    bool stored;
  };
  Cred creds_[2];
  uint8_t nCreds_ = 0, ci_ = 0;
#if SY_WIFI_STORE
  WifiCred saved_;
  bool fromStore_ = false;
#endif

  /** Reihenfolge: gespeichert (Portal/Improv), dann einkompiliert. */
  void loadCreds() {
    nCreds_ = 0;
    ci_ = 0;
#if SY_WIFI_STORE
    if (wifiLoad(saved_)) creds_[nCreds_++] = {saved_.ssid, saved_.pass, true};
#endif
    // leerer Name = „WLAN später“ (Improv/Hotspot): nur als Platzhalter, wenn nichts gespeichert ist
    if (SY_WIFI_SSID[0] || !nCreds_) creds_[nCreds_++] = {SY_WIFI_SSID, SY_WIFI_PASSWORD, false};
  }
  /** Noch keine Zugangsdaten (WLAN später per USB/Hotspot): nicht verbinden, nur warten */
  bool noCreds() const { return !cred().ssid[0]; }
  const Cred& cred() const { return creds_[ci_ < nCreds_ ? ci_ : 0]; }
  void nextCred() { ci_ = (uint8_t)((ci_ + 1) % nCreds_); }

  struct Ap {
    uint8_t bssid[6];
    int32_t ch;
    int32_t rssi;
  };
  Ap aps_[6];
  int nAps_ = 0, cur_ = -1;
  uint32_t tryStart_ = 0;
  bool scanning_ = false;

  void startScan() {
    nAps_ = 0;
    cur_ = -1;
    if (noCreds()) {
      scanning_ = false;
      tryStart_ = millis();  // in 12/20 s wieder nachsehen (Improv/Hotspot kann inzwischen Daten gespeichert haben)
      return;
    }
#if defined(ESP8266) || defined(ESP32)
    WiFi.disconnect();
    WiFi.scanNetworks(true);  // asynchron
    scanning_ = true;
#else
    scanning_ = false;  // Pico W: direkt verbinden
    WiFi.begin(cred().ssid, cred().pass);
    tryStart_ = millis();
#endif
  }

#if SY_WIFI_FAST
  bool fast_ = false;
  /** Direkt zum letzten AP (Kanal/BSSID aus dem RTC-Speicher). false = kein gültiger Eintrag → normal suchen. */
  bool fastStart() {
    if (noCreds() || !wfast::use(rtcWifiFast, cred().ssid, ci_, fwTag())) return false;
    nAps_ = 0;
    cur_ = -1;
    scanning_ = false;
    fast_ = true;
    tryStart_ = millis();
    WiFi.begin(cred().ssid, cred().pass, rtcWifiFast.ch, rtcWifiFast.bssid);
    txLimit();
    return true;
  }
#endif

  void wifiStep() {
#if SY_WIFI_FAST
    if (fast_) {
      if (millis() - tryStart_ <= SY_WIFI_FAST_MS) return;
      fast_ = false;  // AP weg, Kanal gewechselt …: Eintrag verwerfen, normal suchen (F4: Pause zählen)
      wfast::failed(rtcWifiFast, fwTag());
      startScan();
      return;
    }
#endif
#if defined(ESP8266) || defined(ESP32)
    if (scanning_) {
      int n = WiFi.scanComplete();
      if (n == WIFI_SCAN_RUNNING) return;
      scanning_ = false;
#if SY_HOTSPOT
      if (n > 0) takeSeen(n);
#endif
      for (int i = 0; i < n && nAps_ < 6; i++) {
        if (WiFi.SSID(i) != cred().ssid) continue;
        memcpy(aps_[nAps_].bssid, WiFi.BSSID(i), 6);
        aps_[nAps_].ch = WiFi.channel(i);
        aps_[nAps_].rssi = WiFi.RSSI(i);
        nAps_++;
      }
      WiFi.scanDelete();
      for (int a = 0; a < nAps_; a++)  // stärkster zuerst
        for (int b = a + 1; b < nAps_; b++)
          if (aps_[b].rssi > aps_[a].rssi) {
            Ap t = aps_[a];
            aps_[a] = aps_[b];
            aps_[b] = t;
          }
      next();
      return;
    }
    if (millis() - tryStart_ > 12000UL) next();  // dieser AP klappt nicht → nächster
#else
    if (millis() - tryStart_ > 20000UL) {
      WiFi.disconnect();
      nextCred();
      if (!noCreds()) WiFi.begin(cred().ssid, cred().pass);
      tryStart_ = millis();
    }
#endif
  }

#if defined(ESP8266) || defined(ESP32)
  /** Sendeleistung begrenzen (Option tx_power): nach WiFi.begin, sonst setzt der Treiber sie zurück. */
  static void txLimit() {
#ifdef SY_WIFI_TX_QDBM
#if defined(ESP32)
    WiFi.setTxPower((wifi_power_t)(SY_WIFI_TX_QDBM));  // Einheit 0,25 dBm
#else
    WiFi.setOutputPower((SY_WIFI_TX_QDBM) / 4.0f);
#endif
#endif
  }
  void next() {
    cur_++;
    tryStart_ = millis();
    if (cur_ < nAps_) {
      WiFi.begin(cred().ssid, cred().pass, aps_[cur_].ch, aps_[cur_].bssid);
      txLimit();
    } else if (nAps_ == 0 && cur_ == 0 && !noCreds()) {
      WiFi.begin(cred().ssid, cred().pass);  // nicht gefunden (versteckt?) → normal versuchen
      txLimit();
    } else {
      nextCred();   // alle APs dieser Zugangsdaten durch → nächste Zugangsdaten
      startScan();  // neu suchen
    }
  }
#endif

#if SY_HOTSPOT
  // ---------- Hotspot mit Einrichtungsseite ----------
#if defined(ESP8266)
  ESP8266WebServer web_{80};
#else
  WebServer web_{80};
#endif
  DNSServer dns_;
  bool apOn_ = false, apNoted_ = false;
  uint32_t apAt_ = 0, apOffAt_ = 0, apClientAt_ = 0;
  char apName_[33] = "";
  struct Seen {
    char ssid[33];
    int8_t rssi;
    bool open;
  };
  Seen seen_[12];
  uint8_t nSeen_ = 0;
  char msg_[96] = "";

  uint8_t apClients() {
    if (!apOn_) return 0;
    uint8_t n = WiFi.softAPgetStationNum();
    if (n) apClientAt_ = millis();
    return n;
  }

  void hotspotLoop() {
    bool up = connected();
    if (apOn_) {
      dns_.processNextRequest();
      web_.handleClient();
      if (up && wasUp_ && millis() - upAt_ > 60000UL) apStop();  // WLAN wieder da → Hotspot nach 1 min aus
#if defined(ARDUINO_ARCH_RP2040)
      // Pico W kann nicht gleichzeitig suchen: ohne Besucher alle 5 min eine Minute lang das WLAN probieren
      else if (!up && !apClients() && millis() - apClientAt_ > 300000UL && millis() - apAt_ > 300000UL) apStop();
#endif
      return;
    }
    if (up) apNoted_ = false;  // Pico W: WLAN in der Suchminute zurück (AP schon aus) → nächster Ausfall wieder ins Log
    if (up || restartAt_) return;
    if (millis() - since_ < (uint32_t)(SY_AP_AFTER_S) * 1000UL) return;
#if defined(ARDUINO_ARCH_RP2040)
    if (apOffAt_ && millis() - apOffAt_ < 60000UL) return;
#endif
    apStart();
  }

  void apStart() {
    snprintf(apName_, sizeof(apName_), "%s-setup", host_);
#if defined(ARDUINO_ARCH_RP2040)
    scanSync();  // vorher: im Hotspot-Betrieb kann der Pico W nicht suchen
    WiFi.disconnect();
    WiFi.mode(WIFI_AP);
#else
    WiFi.mode(WIFI_AP_STA);
#endif
    if (!WiFi.softAP(apName_, SY_AP_PASSWORD)) {
      char m[64];
      snprintf(m, sizeof(m), "Hotspot %s could not be started", apName_);
      netSay('W', m);
#if defined(ARDUINO_ARCH_RP2040)
      WiFi.mode(WIFI_STA);
      startScan();
#endif
      apOffAt_ = millis();
      since_ = millis();  // in SY_AP_AFTER_S wieder versuchen
      return;
    }
    apOn_ = true;
    apAt_ = apClientAt_ = millis();
    IPAddress ip = WiFi.softAPIP();
    dns_.start(53, "*", ip);  // jede Adresse → diese Seite (Handy öffnet sie von selbst)
    web_.on("/", HTTP_GET, [this]() { page(); });
    web_.on("/scan", HTTP_GET, [this]() {
      scanSync();
      redirect();
    });
    web_.on("/save", HTTP_POST, [this]() { save(); });
    web_.onNotFound([this]() { redirect(); });
    web_.begin();
    char m[112];
    snprintf(m, sizeof(m), "No WiFi for %lu s - hotspot %s on, setup at http://%s/", (unsigned long)((millis() - since_) / 1000), apName_,
             ip.toString().c_str());
    // ins Log nur einmal je Ausfall (Pico W: an/aus alle ~6 min verdrängte sonst „Network lost“ aus dem Ringpuffer)
    if (apNoted_)
      Serial.printf("[W] %s\n", m);
    else
      netSay('W', m);
    apNoted_ = true;
  }

  void apStop() {
    web_.stop();
    dns_.stop();
    WiFi.softAPdisconnect(true);
    apOn_ = false;
    apOffAt_ = millis();
    WiFi.mode(WIFI_STA);
    if (connected()) {
      apNoted_ = false;
      netSay('I', "Hotspot off");
    } else
      Serial.println(F("[I] Hotspot off (WiFi search)"));
    if (!connected()) {
      since_ = millis() - (uint32_t)(SY_AP_AFTER_S) * 1000UL;  // nach der Pause gleich wieder Hotspot
      startScan();
    }
  }

  void takeSeen(int n) {
    nSeen_ = 0;
    for (int i = 0; i < n && nSeen_ < 12; i++) {
      String s = WiFi.SSID(i);
      if (!s.length() || s.length() > 32) continue;
      int8_t r = (int8_t)constrain(WiFi.RSSI(i), -127, 0);
      int k = 0;
      while (k < nSeen_ && strcmp(seen_[k].ssid, s.c_str())) k++;
      if (k < nSeen_) {  // gleicher Name, mehrere APs: stärksten merken
        if (r > seen_[k].rssi) seen_[k].rssi = r;
        continue;
      }
      strncpy(seen_[nSeen_].ssid, s.c_str(), 32);
      seen_[nSeen_].ssid[32] = 0;
      seen_[nSeen_].rssi = r;
#if defined(ESP8266)
      seen_[nSeen_].open = WiFi.encryptionType(i) == ENC_TYPE_NONE;
#elif defined(ESP32)
      seen_[nSeen_].open = WiFi.encryptionType(i) == WIFI_AUTH_OPEN;
#else
      seen_[nSeen_].open = WiFi.encryptionType(i) == ENC_TYPE_NONE;
#endif
      nSeen_++;
    }
    for (int a = 0; a < nSeen_; a++)  // stärkstes zuerst
      for (int b = a + 1; b < nSeen_; b++)
        if (seen_[b].rssi > seen_[a].rssi) {
          Seen t = seen_[a];
          seen_[a] = seen_[b];
          seen_[b] = t;
        }
  }

  void scanSync() {
#if defined(ESP8266) || defined(ESP32)
    if (scanning_) return;  // läuft schon, Ergebnis kommt über wifiStep
#endif
    wdtFeed();
    int n = WiFi.scanNetworks();
    wdtFeed();
    if (n > 0) takeSeen(n);
#if defined(ESP8266) || defined(ESP32)
    WiFi.scanDelete();
#endif
  }

  void redirect() {
    web_.sendHeader(F("Location"), String(F("http://")) + WiFi.softAPIP().toString() + F("/"), true);
    web_.send(302, F("text/plain"), "");
  }

  void page() {
    String h;
    h.reserve(2600);
    h += F("<!DOCTYPE html><html lang=" SY_T("en", "de") "><head><meta charset=utf-8><meta name=viewport content='width=device-width,initial-scale=1'><title>");
    htmlEsc(h, host_);
    h += F(" – " SY_T("WiFi", "WLAN") "</title><style>body{font-family:sans-serif;max-width:28em;margin:1em auto;padding:0 1em;color:#222}"
           "label.n{display:flex;justify-content:space-between;padding:.6em;border:1px solid #ccc;border-radius:6px;margin:.3em 0}"
           "input[type=text],input[type=password]{width:100%;box-sizing:border-box;padding:.6em;font-size:1em;margin:.3em 0}"
           "button{width:100%;padding:.8em;font-size:1em;margin-top:.8em;background:#1565c0;color:#fff;border:0;border-radius:6px}"
           ".m{background:#fff3cd;padding:.6em;border-radius:6px}small{color:#666}</style></head><body><h2>");
    htmlEsc(h, host_);
    h += F("</h2>");
    if (msg_[0]) {
      h += F("<p class=m>");
      htmlEsc(h, msg_);
      h += F("</p>");
    }
    h += F("<p>" SY_T("The device cannot reach its WiFi. Choose the network and enter the password.", "Das Gerät erreicht sein WLAN nicht. Wähle das Netz und gib das Passwort ein.") "</p><form method=post action=/save>");
    for (uint8_t i = 0; i < nSeen_; i++) {
      h += F("<label class=n><span><input type=radio name=s value=\"");
      htmlEsc(h, seen_[i].ssid);
      h += F("\"> ");
      htmlEsc(h, seen_[i].ssid);
      h += seen_[i].open ? F(" <small>(" SY_T("open", "offen") ")</small>") : F("");
      h += F("</span><small>");
      h += constrain(2 * (seen_[i].rssi + 100), 0, 100);
      h += F(" %</small></label>");
    }
    h += F("<label class=n><span><input type=radio name=s value=\"\"> " SY_T("other network:", "anderes Netz:") "</span></label>"
           "<input type=text name=o maxlength=32 placeholder='" SY_T("WiFi name", "WLAN-Name") "' autocapitalize=off>"
           "<input type=password name=p maxlength=63 placeholder='" SY_T("Password", "Passwort") "' autocomplete=off>"
           "<button>" SY_T("Save and restart", "Speichern und neu starten") "</button></form><p><a href=/scan>" SY_T("Search again", "Neu suchen") "</a></p><p><small>" SY_T("Stored: ", "Gespeichert: "));
    if (hasStored()) {
      htmlEsc(h, creds_[0].ssid);  // nur der Name, nie das Passwort
    } else {
      h += F("–");
    }
    h += F("</small></p></body></html>");
    web_.send(200, F("text/html; charset=utf-8"), h);
  }

  void save() {
    String s = web_.arg("s");
    if (!s.length()) s = web_.arg("o");
    String p = web_.arg("p");
    if (!wifiCredOk(s.c_str(), p.c_str())) {
      strncpy(msg_, SY_T("Please choose a network; the password has 8 to 63 characters (open network: empty).", "Bitte ein Netz wählen; das Passwort hat 8 bis 63 Zeichen (offenes Netz: leer)."), sizeof(msg_) - 1);
      redirect();
      return;
    }
    if (!storeCreds(s.c_str(), p.c_str())) {
      strncpy(msg_, SY_T("Saving failed (no file system on the device?).", "Speichern ging nicht (kein Dateisystem auf dem Gerät?)."), sizeof(msg_) - 1);
      redirect();
      return;
    }
    p = String();
    String h;
    h.reserve(400);
    h += F("<!DOCTYPE html><html lang=" SY_T("en", "de") "><head><meta charset=utf-8><meta name=viewport content='width=device-width,initial-scale=1'></head>"
           "<body style='font-family:sans-serif;max-width:28em;margin:1em auto;padding:0 1em'><h2>" SY_T("Saved", "Gespeichert") "</h2><p>" SY_T("The device restarts and connects to “", "Das Gerät startet neu und verbindet sich mit „"));
    htmlEsc(h, s.c_str());
    h += F(SY_T("”. If that works, this hotspot goes off; otherwise it comes back after a few minutes.", "“. Klappt es, geht dieser Hotspot aus; sonst kommt er nach ein paar Minuten wieder.") "</p></body></html>");
    web_.send(200, F("text/html; charset=utf-8"), h);
    Serial.printf("[W] WiFi \"%s\" stored on the device - restart\n", s.c_str());
    restartAt_ = millis() + 1500;  // Seite noch ausliefern
    if (!restartAt_) restartAt_ = 1;
  }
#endif
#elif !defined(ESP32)
  SY_ETH_CLASS eth_{SY_ETH_CS};
#endif
};

}  // namespace sy
#endif  // SY_NETWORK != 0
