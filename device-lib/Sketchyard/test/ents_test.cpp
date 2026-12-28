// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
// Host-Test 0.23: Liste der Discovery-Topics (sketchyard/<id>/dev/ents) nach der Discovery-Runde,
// mit Anzahl; später angelegte Entitäten → Discovery nachholen und Liste neu; HA-Neustart → neu.
//   g++ -std=gnu++17 -Wall -Wextra -Ifakeha -I../src ents_test.cpp -o /tmp/ents && /tmp/ents
#include <stdio.h>
#include <string>
#include "sy/ha.h"

static int fails = 0, checks = 0;
#define CHECK(c)                                            \
  do {                                                      \
    checks++;                                               \
    if (!(c)) {                                             \
      fails++;                                              \
      printf("FEHLER %s:%d: %s\n", __FILE__, __LINE__, #c); \
    }                                                       \
  } while (0)

static FakeClient net;
static sy::Mqtt mq;
static std::string all;

static void loop(int n = 3) {
  for (int k = 0; k < n; k++) {
    fakeNow += 5;
    mq.loop();
    sy::Ha::get().loop();
    all.append((const char*)net.tx, net.txLen);
    net.txLen = 0;
  }
}
static size_t count(const std::string& s, const std::string& w) {
  size_t n = 0;
  for (size_t p = s.find(w); p != std::string::npos; p = s.find(w, p + 1)) n++;
  return n;
}

static HaSensor temp("temp");
static HaSwitch relay("relay");

int main() {
  mq.setClient(net);
  sy::Ha& ha = sy::Ha::get();
  ha.begin(mq, "t", "sketchyard/t/dev/avail", "T", "1.0");
  const uint8_t ack[] = {0x20, 2, 0, 0};
  net.feed(ack, 4);
  CHECK(mq.connect("b", 1883, "sy-t", nullptr, nullptr, nullptr, nullptr));
  ha.connected();
  bool sawDue = false;
  for (int k = 0; k < 2000 && (ha.busy() || !ha.ready() || !ha.configsSent()); k++) {
    if (ha.entsDue()) {  // 1.1: Discovery fertig, Liste noch nicht: das Gerät darf nicht schlafen
      sawDue = true;
      CHECK(ha.busy());
      CHECK(all.find("dev/ents") == std::string::npos);
    }
    loop(1);
  }
  CHECK(sawDue);
  CHECK(!ha.entsDue() && !ha.busy());
  loop(5);
  CHECK(ha.configsSent());
  CHECK(count(all, "sketchyard/t/dev/ents") == 1);
  CHECK(all.find("{\"n\":2,\"e\":[\"switch/sketchyard_t/relay\",\"sensor/sketchyard_t/temp\"]}") != std::string::npos);
  // nicht retained: Kopfbyte 0x30 direkt vor der Länge des Topics
  size_t p = all.find("sketchyard/t/dev/ents");
  CHECK(p != std::string::npos && p >= 4);
  all.clear();
  loop(20);
  CHECK(all.find("dev/ents") == std::string::npos);  // nur einmal pro Runde

  // --- später (nach dem Verbinden) angelegte Entität: Discovery nachholen + Liste neu ---
  static HaSensor late("late");
  loop(20);
  CHECK(all.find("homeassistant/sensor/sketchyard_t/late/config") != std::string::npos);
  CHECK(all.find("homeassistant/sensor/sketchyard_t/temp/config") == std::string::npos);  // alte nicht neu
  CHECK(count(all, "sketchyard/t/dev/ents") == 1);
  CHECK(all.find("{\"n\":3,\"e\":[\"sensor/sketchyard_t/late\",\"switch/sketchyard_t/relay\",\"sensor/sketchyard_t/temp\"]}") != std::string::npos);
  // Liste erst nach der Discovery der neuen Entität
  CHECK(all.find("sensor/sketchyard_t/late/config") < all.find("dev/ents"));
  all.clear();

  // --- HA neu gestartet → alles neu, Liste neu ---
  ha.message("homeassistant/status", "online");
  loop(40);
  CHECK(count(all, "/config") == 3);
  CHECK(count(all, "sketchyard/t/dev/ents") == 1);
  all.clear();

  // --- Verbindung weg: keine Liste ---
  ha.disconnected();
  loop(10);
  CHECK(all.find("dev/ents") == std::string::npos);

  printf("%d Prüfungen, %d Fehler\n", checks, fails);
  return fails ? 1 : 0;
}
