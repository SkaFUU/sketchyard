// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
// Host-Test WLAN eingehend QoS 1 (A26, sy/mqtt.h): Abo mit QoS 1, PUBACK nach dem Callback (auch für
// zu große Nachrichten), keiner bei QoS 0 oder getrennter Verbindung; "qos":1 nur bei Befehls-Entitäten;
// drain() vor dem Tiefschlaf (Ping-Rundlauf, höchstens 200 ms, Befehle dabei normal).
//   g++ -std=gnu++17 -Wall -Wextra -Ifakeha -I../src mqttqos_test.cpp -o /tmp/mq && /tmp/mq
#include <stdio.h>
#include <string>
#include <vector>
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
static std::vector<std::string> got;
static bool retainedSeen = false, dropInCb = false;

static void onMsg(const char* t, const char* p, void*) {
  got.push_back(std::string(t) + "=" + p);
  retainedSeen = mq.lastRetained();
  if (dropInCb) net.up = false;
}
static std::string tx() {
  std::string s((const char*)net.tx, net.txLen);
  net.txLen = 0;
  return s;
}
static std::string puback(uint16_t pid) { return std::string("\x40\x02", 2) + (char)(pid >> 8) + (char)(pid & 0xff); }
static void connect() {
  const uint8_t ack[] = {0x20, 2, 0, 0};
  net.feed(ack, 4);
  CHECK(mq.connect("b", 1883, "sy-t", nullptr, nullptr, nullptr, nullptr));
  tx();
}
static void loop(int n = 3) {
  for (int k = 0; k < n; k++) {
    fakeNow += 5;
    mq.loop();
    sy::Ha::get().loop();
  }
}

static HaSwitch relay("relay");
static HaButton knopf("knopf");
static HaSensor temp("temp");

int main() {
  mq.setClient(net);
  mq.onMessage(&onMsg, nullptr);
  connect();

  // --- Abo fordert QoS 1 an ---
  CHECK(mq.subscribe("sketchyard/t/ha/+/c/#"));
  std::string s = tx();
  CHECK(s.size() > 2 && (uint8_t)s[0] == 0x82 && s.back() == 1);

  // --- QoS 1: Callback mit richtigem Topic/Payload (Paket-ID nicht im Payload), dann PUBACK ---
  net.publishQ("sketchyard/t/ha/relay/c/st", "ON", false, 0x1234);
  loop();
  CHECK(got.size() == 1 && got[0] == "sketchyard/t/ha/relay/c/st=ON" && !retainedSeen);
  CHECK(tx() == puback(0x1234));

  // --- retained QoS 1: Merker im Callback, PUBACK ---
  got.clear();
  net.publishQ("sketchyard/t/ha/relay/c/st", "OFF", true, 0x00FF);
  loop();
  CHECK(got.size() == 1 && got[0] == "sketchyard/t/ha/relay/c/st=OFF" && retainedSeen);
  CHECK(tx() == puback(0x00FF));

  // --- QoS 0: kein PUBACK ---
  got.clear();
  net.publish("sketchyard/t/ha/relay/c/st", "ON", false);
  loop();
  CHECK(got.size() == 1 && tx().empty());

  // --- zu groß für den Puffer: kein Callback, aber PUBACK (sonst hängt die Nachricht beim Broker) ---
  got.clear();
  std::string big(600, 'x');
  net.publishQ("sketchyard/t/ha/relay/c/st", big.c_str(), false, 0x0102);
  loop();
  CHECK(got.empty());
  CHECK(tx() == puback(0x0102));
  // danach geht es normal weiter
  net.publishQ("sketchyard/t/ha/relay/c/st", "ON", false, 7);
  loop();
  CHECK(got.size() == 1 && got[0] == "sketchyard/t/ha/relay/c/st=ON");
  CHECK(tx() == puback(7));

  // --- leeres Payload mit QoS 1 (Löschen eines retained Befehls) ---
  got.clear();
  net.publishQ("sketchyard/t/ha/relay/c/st", "", false, 9);
  loop();
  CHECK(got.size() == 1 && got[0] == "sketchyard/t/ha/relay/c/st=");
  CHECK(tx() == puback(9));

  // --- Callback trennt die Verbindung: kein PUBACK ---
  got.clear();
  dropInCb = true;
  net.publishQ("sketchyard/t/ha/relay/c/st", "ON", false, 11);
  mq.loop();
  CHECK(got.size() == 1 && tx().empty());
  dropInCb = false;
  mq.disconnect();
  net.rxPos = net.rxLen = 0;

  // --- drain() vor dem Tiefschlaf: PINGREQ, wartet auf PINGRESP; Befehle dabei normal (Callback + PUBACK) ---
  connect();
  got.clear();
  net.publishQ("sketchyard/t/ha/relay/c/st", "ON", true, 21);
  const uint8_t pong[] = {0xD0, 0};
  net.feed(pong, 2);
  uint32_t t0 = fakeNow;
  CHECK(mq.drain(200));
  CHECK(got.size() == 1 && got[0] == "sketchyard/t/ha/relay/c/st=ON" && retainedSeen && fakeNow - t0 < 200);
  s = tx();
  CHECK(s == std::string("\xC0\x00", 2) + puback(21));  // Ping, dann PUBACK des Befehls
  got.clear();
  // keine Antwort: nach höchstens 200 ms weiter
  t0 = fakeNow;
  CHECK(!mq.drain(200));
  CHECK(fakeNow - t0 >= 200 && fakeNow - t0 < 210);
  tx();
  // danach wieder normal (Callback + PUBACK)
  net.publishQ("sketchyard/t/ha/relay/c/st", "OFF", false, 22);
  loop();
  CHECK(got.size() == 1 && tx() == puback(22));
  mq.disconnect();
  CHECK(!mq.drain(200));  // getrennt: sofort false
  net.rxPos = net.rxLen = 0;
  net.txLen = 0;

  // --- Discovery: "qos":1 nur bei Entitäten mit Befehls-Topic ---
  sy::Ha& ha = sy::Ha::get();
  ha.begin(mq, "t", "sketchyard/t/dev/avail", "T", "1.0");
  connect();
  ha.connected();
  for (int k = 0; k < 600; k++) loop(1);
  std::string all((const char*)net.tx, net.txLen);
  auto cfg = [&](const char* comp, const char* key) {
    std::string t = std::string("homeassistant/") + comp + "/sketchyard_t/" + key + "/config";
    size_t a = all.find(t);
    if (a == std::string::npos) return std::string();
    size_t b = all.find("\"origin\"", a);
    return all.substr(a, b == std::string::npos ? std::string::npos : b - a);
  };
  std::string r = cfg("switch", "relay"), k = cfg("button", "knopf"), te = cfg("sensor", "temp");
  CHECK(!r.empty() && r.find("\"qos\":1") != std::string::npos);
  CHECK(!k.empty() && k.find("\"qos\":1") != std::string::npos);
  CHECK(!te.empty() && te.find("\"qos\"") == std::string::npos);
  CHECK(ha.configsSent());

  printf("%d Prüfungen, %d Fehler\n", checks, fails);
  return fails ? 1 : 0;
}
