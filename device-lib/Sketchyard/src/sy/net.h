#pragma once
// Baustein network: WLAN (ESP8266, ESP32, Pico W) oder Ethernet über lwIP (arduino-pico:
// W5500, W5100S, ENC28J60). DHCP, Hostname, Neuverbindung, Neustart nach SY_NET_RESTART_S ohne Link.
// WLAN mit mehreren Access-Points gleichen Namens: stärksten zuerst, dann einzeln durchprobieren
// (manche APs lehnen ESP8266 ab – Befund 2026-12-01).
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

#if SY_NETWORK == 1
#if defined(ESP8266)
#include <ESP8266WiFi.h>
#else
#include <WiFi.h>
#endif
#ifndef SY_WIFI_SSID
#error "Sketchyard network (WLAN): SY_WIFI_SSID fehlt – im Reiter Bausteine WLAN-Name und Passwort wählen"
#endif
#ifndef SY_WIFI_PASSWORD
#define SY_WIFI_PASSWORD ""
#endif
#elif SY_NETWORK == 2
#if !defined(ARDUINO_ARCH_RP2040)
#error "Sketchyard network: Ethernet gibt es in dieser Version nur für arduino-pico (RP2040/RP2350)"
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
#error "Sketchyard network: SY_ETH_CHIP 5500, 5100 oder 28"
#endif
#endif

namespace sy {

class Net {
public:
  void begin(const char* hostname) {
    host_ = hostname;
    since_ = millis();
#if SY_NETWORK == 1
    WiFi.persistent(false);
    WiFi.mode(WIFI_STA);
#if defined(ESP8266) || defined(ESP32)
    WiFi.setHostname(host_);
    WiFi.setAutoReconnect(false);  // Neuverbindung macht dieser Baustein (mit AP-Auswahl)
#endif
#if defined(ESP32)
    WiFi.setSleep(false);  // Stromsparen machte den C3 zeitweise unerreichbar
#endif
    startScan();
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
    eth_.setHostname(host_);
    if (!eth_.begin(mac)) hwError_ = true;
#endif
  }

  /** Bei jedem Durchlauf: Zustand weiterschalten, nie lange warten. */
  void loop() {
    bool up = connected();
    if (up) {
      since_ = millis();
      if (!wasUp_) {
        wasUp_ = true;
        ++connects_;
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
#if SY_NET_RESTART_S > 0
    if (millis() - since_ > SY_NET_RESTART_S * 1000UL) restart();
#endif
#if SY_NETWORK == 1
    wifiStep();
#endif
  }

  bool connected() {
#if SY_NETWORK == 1
    return WiFi.status() == WL_CONNECTED;
#else
    return !hwError_ && eth_.connected();
#endif
  }
  IPAddress ip() {
#if SY_NETWORK == 1
    return WiFi.localIP();
#else
    return eth_.localIP();
#endif
  }
  int rssi() {
#if SY_NETWORK == 1
    return connected() ? WiFi.RSSI() : 0;
#else
    return 0;
#endif
  }
  bool hardwareError() const { return hwError_; }
  uint32_t connects() const { return connects_; }

private:
  const char* host_ = "";
  uint32_t since_ = 0;
  bool wasUp_ = false;
  bool hwError_ = false;
  uint32_t connects_ = 0;

#if SY_NETWORK == 1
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
#if defined(ESP8266) || defined(ESP32)
    WiFi.disconnect();
    WiFi.scanNetworks(true);  // asynchron
    scanning_ = true;
#else
    scanning_ = false;  // Pico W: direkt verbinden
    WiFi.begin(SY_WIFI_SSID, SY_WIFI_PASSWORD);
    tryStart_ = millis();
#endif
  }

  void wifiStep() {
#if defined(ESP8266) || defined(ESP32)
    if (scanning_) {
      int n = WiFi.scanComplete();
      if (n == WIFI_SCAN_RUNNING) return;
      scanning_ = false;
      for (int i = 0; i < n && nAps_ < 6; i++) {
        if (WiFi.SSID(i) != SY_WIFI_SSID) continue;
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
      WiFi.begin(SY_WIFI_SSID, SY_WIFI_PASSWORD);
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
      WiFi.begin(SY_WIFI_SSID, SY_WIFI_PASSWORD, aps_[cur_].ch, aps_[cur_].bssid);
      txLimit();
    } else if (nAps_ == 0 && cur_ == 0) {
      WiFi.begin(SY_WIFI_SSID, SY_WIFI_PASSWORD);  // nicht gefunden (versteckt?) → normal versuchen
      txLimit();
    } else {
      startScan();  // alle durch → neu suchen
    }
  }
#endif
#else
  SY_ETH_CLASS eth_{SY_ETH_CS};
#endif
};

}  // namespace sy
