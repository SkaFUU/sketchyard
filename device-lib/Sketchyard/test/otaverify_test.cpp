// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
// Host-Test Prüfung neuer Firmware nach OTA (sy/otaverify.h) – wie service() im LoRa-Gateway.
//   g++ -std=gnu++17 -Wall -Wextra -I../src otaverify_test.cpp -o /tmp/otaverify_test && /tmp/otaverify_test
#include <stdio.h>
#include <string.h>
#include "sy/otaverify.h"

static int fails = 0, checks = 0;
#define CHECK(c)                                            \
  do {                                                      \
    checks++;                                               \
    if (!(c)) {                                             \
      fails++;                                              \
      printf("FEHLER %s:%d: %s\n", __FILE__, __LINE__, #c); \
    }                                                       \
  } while (0)

using sy::OtaVerify;
static constexpr uint32_t LIMIT = 300000;  // SY_LORA_GW_VERIFY_S = 300

/** Ablauf wie im Gateway: OTA nur, wenn nicht mehr in der Prüfung. */
struct Gw {
  OtaVerify v;
  bool valid = false, rolledBack = false, otaUp = false;
  int validCalls = 0, rollbackCalls = 0;
  void run(uint32_t now, bool net, bool mqtt, bool radio) {
    switch (v.step(now, net, mqtt, radio)) {
      case OtaVerify::VALID: valid = true, validCalls++; break;
      case OtaVerify::ROLLBACK: rolledBack = true, rollbackCalls++; break;
      default: break;
    }
    if (net && !v.pending() && !rolledBack) otaUp = true;
  }
};

int main() {
  {  // USB-Flash / Bootloader ohne Rollback: nichts zu prüfen, OTA sofort
    Gw g;
    g.v.begin(false, 0, LIMIT);
    g.run(10, true, false, false);
    CHECK(!g.v.pending() && g.otaUp && !g.valid && !g.rolledBack);
    CHECK(g.v.step(LIMIT * 2, false, false, false) == OtaVerify::IDLE);
  }
  {  // alles läuft nach 20 s → genau einmal gültig, dann OTA
    Gw g;
    g.v.begin(true, 1000, LIMIT);
    g.run(5000, true, false, false);
    CHECK(g.v.pending() && !g.otaUp);
    CHECK(!strcmp(g.v.missing(), "MQTT broker not reached"));
    g.run(21000, true, true, true);
    CHECK(g.valid && g.validCalls == 1 && !g.v.pending() && g.otaUp);
    g.run(LIMIT * 3, false, false, false);  // später Netz weg: kein Rückfall mehr
    CHECK(!g.rolledBack && g.validCalls == 1);
  }
  {  // WLAN und MQTT, aber Funk nie bereit → Rückfall genau an der Frist, Grund Funk
    Gw g;
    g.v.begin(true, 0, LIMIT);
    for (uint32_t t = 0; t < LIMIT; t += 1000) g.run(t, true, true, false);
    CHECK(!g.rolledBack && g.v.pending() && !g.otaUp);  // kein OTA in der Prüfung
    g.run(LIMIT, true, true, false);
    CHECK(g.rolledBack && g.rollbackCalls == 1 && !g.valid && !g.otaUp);
    CHECK(!strcmp(g.v.missing(), "LoRa radio not ready"));
    g.run(LIMIT + 1000, true, true, true);  // nichts mehr danach (Neustart läuft)
    CHECK(g.rollbackCalls == 1 && !g.valid);
  }
  {  // Broker ganz weg → Grund MQTT
    Gw g;
    g.v.begin(true, 0, LIMIT);
    g.run(LIMIT - 1, true, false, true);
    CHECK(!g.rolledBack);
    g.run(LIMIT, true, false, true);
    CHECK(g.rolledBack && !strcmp(g.v.missing(), "MQTT broker not reached"));
  }
  {  // falsches WLAN → Grund WLAN
    Gw g;
    g.v.begin(true, 0, LIMIT);
    g.run(LIMIT + 5, false, false, true);
    CHECK(g.rolledBack && !strcmp(g.v.missing(), "WiFi not connected"));
  }
  {  // millis()-Überlauf während der Prüfung
    Gw g;
    uint32_t t0 = 0xFFFFFFFFu - 1000;
    g.v.begin(true, t0, LIMIT);
    g.run(t0 + 2000, true, false, true);  // nach dem Überlauf, erst 2 s
    CHECK(!g.rolledBack && g.v.pending());
    g.run(t0 + LIMIT, true, false, true);
    CHECK(g.rolledBack);
  }
  {  // gültig im allerletzten Durchlauf vor der Frist
    Gw g;
    g.v.begin(true, 0, LIMIT);
    g.run(LIMIT - 1, true, true, true);
    CHECK(g.valid && !g.rolledBack);
  }
  {  // Netz-Neustart (SY_NET_RESTART_S = 60 s) wird in der Prüfung zurückgehalten, die Frist entscheidet
    // (Tischtest 2026-12-07: sonst Neustart nach 60 s ohne Grund im Log statt Rückfall nach 300 s mit Grund)
    constexpr uint32_t NET_RESTART = 60000;
    Gw g;
    g.v.begin(true, 0, LIMIT);
    int netRestarts = 0;
    for (uint32_t t = 0; t <= LIMIT && !g.rolledBack; t += 1000) {
      g.run(t, false, false, true);
      if (t > NET_RESTART && !g.rolledBack && !g.v.holdNoNetRestart()) netRestarts++;
    }
    CHECK(netRestarts == 0 && g.rolledBack && !strcmp(g.v.missing(), "WiFi not connected"));
    CHECK(!g.v.holdNoNetRestart());  // nach der Entscheidung wieder normal
    Gw ok;  // ohne Prüfung (USB-Flash, gültige Firmware): Netz-Neustart wie bisher
    ok.v.begin(false, 0, LIMIT);
    CHECK(!ok.v.holdNoNetRestart());
    ok.v.begin(true, 0, LIMIT);
    ok.run(1000, true, true, true);
    CHECK(ok.valid && !ok.v.holdNoNetRestart());
  }
  printf("otaverify_test: %d/%d ok\n", checks - fails, checks);
  return fails ? 1 : 0;
}
