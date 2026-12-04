// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// WLAN-Notfall (Baustein network, nur WLAN): gespeicherte Zugangsdaten und Hotspot mit Portal.
//  - Gespeichert (Portal oder Improv): ESP32 NVS „sy_wifi“, ESP8266/Pico W LittleFS /sy/wifi.
//    Überlebt Neustart und OTA. Reihenfolge beim Verbinden: gespeichert, dann einkompiliert.
//  - Hotspot „<gerät>-setup“ nach SY_AP_AFTER_S ohne WLAN, immer mit Passwort (SY_AP_PASSWORD,
//    mindestens 8 Zeichen) – offen nie. Das Gerät sucht parallel weiter; verbunden → Hotspot nach
//    60 s aus. Portal ohne Internet/CDN: Netze mit Signal, Passwort, „Speichern und neu starten“.
//    Gespeicherte Passwörter werden nie angezeigt (auch nicht in Log oder MQTT).
#include <Arduino.h>
#include "platform.h"
#include "keep.h"

namespace sy {

struct WifiCred {
  char ssid[33] = "";
  char pass[65] = "";
  bool valid() const { return ssid[0] != 0; }
};

inline bool wifiCredOk(const char* ssid, const char* pass) {
  size_t s = strlen(ssid), p = strlen(pass);
  return s >= 1 && s <= 32 && (p == 0 || (p >= 8 && p <= 63));
}

#if defined(ESP32)
inline bool wifiLoad(WifiCred& c) {
  Preferences p;
  if (!p.begin("sy_wifi", true)) return false;
  bool ok = p.getString("ssid", c.ssid, sizeof(c.ssid)) > 0;
  if (ok) p.getString("pass", c.pass, sizeof(c.pass));
  p.end();
  if (!ok) c = WifiCred{};
  return ok && c.valid();
}
inline bool wifiSave(const char* ssid, const char* pass) {
  Preferences p;
  if (!p.begin("sy_wifi", false)) return false;
  bool ok = p.putString("ssid", ssid) > 0;
  p.putString("pass", pass);
  p.end();
  return ok;
}
inline void wifiForget() {
  Preferences p;
  if (p.begin("sy_wifi", false)) {
    p.clear();
    p.end();
  }
}
#elif SY_KEEP
// ESP8266, Pico W: Datei /sy/wifi = ssid \0 pass \0 + Prüfsumme (LittleFS wie die Zählerstände)
inline uint32_t wifiSum(const uint8_t* b, size_t n) {
  uint32_t h = 2166136261u;
  for (size_t i = 0; i < n; i++) h = (h ^ b[i]) * 16777619u;
  return h;
}
inline bool wifiLoad(WifiCred& c) {
  c = WifiCred{};
  if (!keepFs()) return false;
  File f = LittleFS.open("/sy/wifi", "r");
  if (!f) return false;
  uint8_t buf[sizeof(c.ssid) + sizeof(c.pass) + 4];
  size_t n = f.read(buf, sizeof(buf));
  f.close();
  if (n < 6) return false;
  uint32_t sum;
  memcpy(&sum, buf + n - 4, 4);
  if (sum != wifiSum(buf, n - 4)) return false;
  const char* s = reinterpret_cast<const char*>(buf);
  size_t ls = strnlen(s, n - 4);
  if (ls >= sizeof(c.ssid) || ls + 1 >= n - 4) return false;
  const char* p = s + ls + 1;
  size_t lp = strnlen(p, n - 4 - ls - 1);
  if (lp >= sizeof(c.pass)) return false;
  memcpy(c.ssid, s, ls + 1);
  memcpy(c.pass, p, lp);
  c.pass[lp] = 0;
  return c.valid();
}
inline bool wifiSave(const char* ssid, const char* pass) {
  if (!keepFs()) return false;
  if (!LittleFS.exists("/sy")) LittleFS.mkdir("/sy");
  uint8_t buf[33 + 65 + 4];
  size_t ls = strlen(ssid), lp = strlen(pass);
  memcpy(buf, ssid, ls + 1);
  memcpy(buf + ls + 1, pass, lp + 1);
  size_t n = ls + lp + 2;
  uint32_t sum = wifiSum(buf, n);
  memcpy(buf + n, &sum, 4);
  File f = LittleFS.open("/sy/wifi", "w");
  if (!f) return false;
  bool ok = f.write(buf, n + 4) == n + 4;
  f.close();
  return ok;
}
inline void wifiForget() {
  if (keepFs()) LittleFS.remove("/sy/wifi");
}
#else
inline bool wifiLoad(WifiCred& c) {
  c = WifiCred{};
  return false;
}
inline bool wifiSave(const char*, const char*) { return false; }
inline void wifiForget() {}
#endif

/** Text für HTML (SSIDs kommen aus der Luft – nie ungefiltert ausgeben). */
inline void htmlEsc(String& out, const char* s) {
  for (; *s; s++) {
    switch (*s) {
      case '<': out += F("&lt;"); break;
      case '>': out += F("&gt;"); break;
      case '&': out += F("&amp;"); break;
      case '"': out += F("&quot;"); break;
      case '\'': out += F("&#39;"); break;
      default: out += *s;
    }
  }
}

}  // namespace sy
