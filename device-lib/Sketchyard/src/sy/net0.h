// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// SY_NETWORK 0: Gerät ohne Netzwerk (z. B. nur LoRa). Gleiche Methoden wie sy::Net, nie verbunden,
// kein Neustart wegen fehlendem Netz.
#include "platform.h"

#define SY_HOTSPOT 0
#define SY_WIFI_STORE 0
#undef SY_IMPROV
#define SY_IMPROV 0

namespace sy {

class Net {
public:
  void begin(const char*) {}
  void loop() {}
  bool connected() { return false; }
  IPAddress ip() { return IPAddress(); }
  int rssi() { return 0; }
  bool hardwareError() const { return false; }
  uint32_t connects() const { return 0; }
  bool hasStored() const { return false; }
  bool fromStore() const { return false; }
  bool hotspotOn() const { return false; }
  bool forgetStored() { return false; }
  bool storeCreds(const char*, const char*) { return false; }
  int scanUi() { return 0; }
  void scanUiDone() {}
  void retryNow() {}
  bool restartWanted() const { return false; }
  bool restartNoNet() const { return false; }
};

}  // namespace sy
