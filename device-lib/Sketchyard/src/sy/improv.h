// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// Improv-Serial (https://www.improv-wifi.com/serial/): WLAN über USB einrichten, z. B. direkt nach dem
// Flashen im Browser. Offizielles Protokoll, Version 1. Zuhören nur im OTA-Fenster, im Safe-Mode und
// ohne WLAN – sonst gehören die seriellen Bytes dem eigenen Sketch.
// Zugangsdaten landen wie beim Hotspot im Flash (wifisetup.h); das Passwort wird nie ausgegeben.
#include "net.h"

namespace sy {

class Improv {
public:
  void begin(const char* device, const char* version) {
    device_ = device;
    version_ = version;
  }

  /** Zugangsdaten bekommen, Verbindung läuft noch (dann weiter zuhören, um „verbunden“ zu melden). */
  bool busy() const { return provisioning_; }

  void loop(Net& net) {
    while (Serial.available()) feed((uint8_t)Serial.read(), net);
    if (!provisioning_) return;
    if (net.connected()) {
      provisioning_ = false;
      sendState(4);
      sendUrl(net, 0x01);
    } else if (millis() - provAt_ > 40000UL) {  // Zugangsdaten passen nicht → wieder vergessen
      provisioning_ = false;
      net.forgetStored();
      sendError(0x03);
      sendState(2);
    }
  }

private:
  const char* device_ = "";
  const char* version_ = "";
  uint8_t buf_[9 + 255 + 1];
  uint16_t n_ = 0;
  bool provisioning_ = false;
  uint32_t provAt_ = 0;

  static constexpr const char* HDR = "IMPROV";

  void feed(uint8_t c, Net& net) {
    if (n_ < 6) {
      if (c == (uint8_t)HDR[n_]) {
        buf_[n_++] = c;
      } else {
        n_ = c == 'I' ? 1 : 0;
        if (n_) buf_[0] = c;
      }
      return;
    }
    buf_[n_++] = c;
    if (n_ == 7 && c != 1) {  // nur Version 1
      n_ = 0;
      return;
    }
    if (n_ < 9) return;
    uint16_t total = 9 + buf_[8] + 1;
    if (n_ < total) return;
    n_ = 0;
    uint8_t sum = 0;
    for (uint16_t i = 0; i < total - 1; i++) sum += buf_[i];
    if (sum != buf_[total - 1]) {
      sendError(0x01);
      return;
    }
    if (buf_[7] != 0x03) return;  // nur RPC-Befehle kommen vom Client
    handle(buf_ + 9, buf_[8], net);
  }

  void handle(const uint8_t* d, uint8_t len, Net& net) {
    if (len < 2 || d[1] + 2 > len) {
      sendError(0x01);
      return;
    }
    uint8_t cmd = d[0];
    const uint8_t* p = d + 2;
    uint8_t plen = d[1];
    switch (cmd) {
      case 0x01: {  // WLAN-Zugangsdaten
        char ssid[33], pass[65];
        if (plen < 1 || p[0] > 32 || 1 + p[0] + 1 > plen || p[1 + p[0]] > 63 || 2 + p[0] + p[1 + p[0]] > plen) {
          sendError(0x01);
          return;
        }
        memcpy(ssid, p + 1, p[0]);
        ssid[p[0]] = 0;
        memcpy(pass, p + 2 + p[0], p[1 + p[0]]);
        pass[p[1 + p[0]]] = 0;
        bool ok = net.storeCreds(ssid, pass);
        memset(pass, 0, sizeof(pass));
        if (!ok) {
          sendError(0x03);
          return;
        }
        sendError(0x00);
        sendState(3);  // verbinde …
        net.retryNow();
        provisioning_ = true;
        provAt_ = millis();
        break;
      }
      case 0x02:  // aktueller Zustand
        if (net.connected()) {
          sendState(4);
          sendUrl(net, 0x02);
        } else {
          sendState(provisioning_ ? 3 : 2);
        }
        break;
      case 0x03: {  // Geräteinfo: Firmware, Version, Chip, Gerätename
        const char* s[] = {"Sketchyard", version_, chipFamily(), device_};
        sendResult(0x03, s, 4);
        break;
      }
      case 0x04: {  // gefundene Netze, je eine Antwort, dann eine leere
        int n = net.scanUi();
        for (int i = 0; i < n && i < 20; i++) {
          String ss = WiFi.SSID(i);
          if (!ss.length()) continue;
          char rssi[8];
          snprintf(rssi, sizeof(rssi), "%d", (int)WiFi.RSSI(i));
          const char* s[] = {ss.c_str(), rssi, isOpen(i) ? "NO" : "YES"};
          sendResult(0x04, s, 3);
        }
        net.scanUiDone();
        sendResult(0x04, nullptr, 0);
        break;
      }
      default:
        sendError(0x02);
    }
  }

  static bool isOpen(int i) {
#if defined(ESP32)
    return WiFi.encryptionType(i) == WIFI_AUTH_OPEN;
#else
    return WiFi.encryptionType(i) == ENC_TYPE_NONE;
#endif
  }

  static const char* chipFamily() {
#if defined(ESP8266)
    return "ESP8266";
#elif defined(CONFIG_IDF_TARGET_ESP32C3)
    return "ESP32-C3";
#elif defined(CONFIG_IDF_TARGET_ESP32S2)
    return "ESP32-S2";
#elif defined(CONFIG_IDF_TARGET_ESP32S3)
    return "ESP32-S3";
#elif defined(CONFIG_IDF_TARGET_ESP32C6)
    return "ESP32-C6";
#elif defined(ESP32)
    return "ESP32";
#elif defined(PICO_RP2350)
    return "RP2350";
#else
    return "RP2040";
#endif
  }

  void send(uint8_t type, const uint8_t* data, uint8_t len) {
    uint8_t h[9] = {'I', 'M', 'P', 'R', 'O', 'V', 1, type, len};
    uint8_t sum = 0;
    for (uint8_t b : h) sum += b;
    for (uint8_t i = 0; i < len; i++) sum += data[i];
    Serial.write(h, 9);
    if (len) Serial.write(data, len);
    Serial.write(sum);
    Serial.write('\n');
    Serial.flush();
  }
  void sendState(uint8_t s) { send(0x01, &s, 1); }
  void sendError(uint8_t e) { send(0x02, &e, 1); }
  void sendResult(uint8_t cmd, const char* const* s, uint8_t n) {
    uint8_t d[250];
    uint16_t k = 2;
    for (uint8_t i = 0; i < n; i++) {
      size_t l = strlen(s[i]);
      if (k + 1 + l > sizeof(d)) break;
      d[k++] = (uint8_t)l;
      memcpy(d + k, s[i], l);
      k += l;
    }
    d[0] = cmd;
    d[1] = (uint8_t)(k - 2);
    send(0x04, d, (uint8_t)k);
  }
  // Ergebnis ohne Adresse: das Gerät hat keine eigene Webseite (Bedienung über App/HA)
  void sendUrl(Net&, uint8_t cmd) { sendResult(cmd, nullptr, 0); }
};

}  // namespace sy
