// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
// Host-Test HA im Schlaf-Betrieb über LoRa (A26, sy/ha.h setSleepMode(…, false)): keine retained Befehle,
// kein Löschen, kein Abgleich; Befehlswerte über den Schlaf per saveCmdStates/wakeQuiet (RTC-Speicher);
// stilles Aufwachen ohne Abos, ohne Wiederherstellen über den Broker, ohne erneutes Senden der Zustände.
//   g++ -std=gnu++17 -Wall -Wextra -Ifakeha -I../src lorasleepha_test.cpp -o /tmp/lsha && /tmp/lsha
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

struct Pub {
  std::string topic, payload;
  bool retain;
};
static FakeClient net;
static sy::Mqtt mq;
static int subs = 0;  // SUBSCRIBE-Pakete seit dem letzten sent()

static std::vector<Pub> sent() {
  std::vector<Pub> r;
  size_t i = 0;
  subs = 0;
  while (i < net.txLen) {
    uint8_t type = net.tx[i++];
    size_t len = 0, mul = 1;
    for (int k = 0; k < 4; k++) {
      uint8_t b = net.tx[i++];
      len += (b & 0x7f) * mul;
      mul *= 128;
      if (!(b & 0x80)) break;
    }
    if ((type & 0xF0) == 0x30) {
      size_t tl = (net.tx[i] << 8) | net.tx[i + 1];
      Pub p;
      p.topic.assign(reinterpret_cast<const char*>(net.tx + i + 2), tl);
      p.payload.assign(reinterpret_cast<const char*>(net.tx + i + 2 + tl), len - 2 - tl);
      p.retain = type & 1;
      r.push_back(p);
    } else if ((type & 0xF0) == 0x80)
      subs++;
    i += len;
  }
  net.txLen = 0;
  return r;
}
static const Pub* find(const std::vector<Pub>& v, const std::string& topic) {
  for (auto& p : v)
    if (p.topic == topic) return &p;
  return nullptr;
}
static void onMsg(const char* t, const char* p, void*) { sy::Ha::get().message(t, p); }
static void pump(uint32_t ms = 10) {
  for (uint32_t k = 0; k < ms; k += 5) {
    fakeNow += 5;
    mq.loop();
    sy::Ha::get().loop();
  }
}
static void connect() {
  const uint8_t ack[] = {0x20, 2, 0, 0};
  net.feed(ack, 4);
  CHECK(mq.connect("b", 1883, "sy-t", nullptr, nullptr, nullptr, nullptr));
  sy::Ha::get().connected();
}
static void down() {
  mq.disconnect();
  sy::Ha::get().disconnected();
}

static HaSwitch relay("relay");
static HaSwitch fixed("fixed");  // setRestore(false): kommt nicht in den RTC-Speicher
static HaNumber level("level");
static HaSensor temp("temp");
static HaSensor batt("batt");
static HaSwitch lock("lock");  // Callback lässt nur AUS zu
static int calls = 0;
static bool last = false;
static const char* CMD = "sketchyard/t/ha/relay/c/st";

/** Neues Aufwachen = RAM neu: Werte und Merker der Entität wie nach dem Start. */
struct Peek : HaSwitch {
  static void freshBoot(HaEntity& e) {
    (e.*(&Peek::flag))(F_SET | F_HASVAL | F_TOUCHED | F_LOCAL | F_STATE, false);
  }
};

int main() {
  mq.setClient(net);
  mq.onMessage(&onMsg, nullptr);
  sy::Ha& ha = sy::Ha::get();
  ha.begin(mq, "t", "sketchyard/t/dev/avail", "T", "1.0");
  ha.setSleepMode(sy::autoExpire(300), false);  // LoRa
  relay.setCurrentState(false);
  relay.onCommand([](bool on, HaSwitch*) { calls++, last = on; });
  fixed.setRestore(false);
  fixed.setCurrentState(true);
  level.setMin(0);
  lock.onCommand([](bool, HaSwitch* s) { s->setState(false); });
  level.setCurrentState(10);
  temp.setUnit("°C");

  // --- erster Start: Discovery ohne "retain", Sensoren mit expire_after ---
  connect();
  pump(3000);
  CHECK(!ha.busy() && !ha.syncWaiting() && ha.configsSent());
  auto v = sent();
  const Pub* c = find(v, "homeassistant/switch/sketchyard_t/relay/config");
  CHECK(c && c->payload.find("\"retain\"") == std::string::npos);
  c = find(v, "homeassistant/sensor/sketchyard_t/temp/config");
  CHECK(c && c->payload.find("\"expire_after\":660") != std::string::npos);

  // --- Befehl über das Gateway: gilt, kein Löschen des Befehls-Topics ---
  net.publish(CMD, "ON", false);
  pump();
  CHECK(calls == 1 && last && relay.getCurrentState());
  v = sent();
  CHECK(!find(v, CMD));
  c = find(v, "sketchyard/t/ha/relay/s/st");
  CHECK(c && c->payload == "ON");
  level.setState(42);
  lock.setState(true);  // vom Sketch, z. B. vor einer Sperre
  pump();
  sent();

  // --- Schlafengehen: Befehlswerte in den RTC-Puffer ---
  uint8_t buf[256];
  bool full = true;
  size_t n = ha.saveCmdStates(buf, sizeof buf, &full);
  CHECK(!full && n > 0);
  std::string s((const char*)buf, n);
  CHECK(s.find(std::string("relay\0st\0ON\0", 12)) != std::string::npos);
  CHECK(s.find(std::string("level\0", 6)) != std::string::npos);
  CHECK(s.find("fixed") == std::string::npos && s.find("temp") == std::string::npos);
  CHECK(sent().empty());  // nichts gesendet beim Sichern
  {
    uint8_t tiny[8];
    bool f2 = false;
    size_t t2 = ha.saveCmdStates(tiny, sizeof tiny, &f2);
    CHECK(f2 && t2 == 0);
  }
  down();

  // --- Aufwachen still: Werte aus dem Puffer, keine Abos, nichts gesendet, sofort bereit ---
  Peek::freshBoot(relay);
  Peek::freshBoot(level);
  Peek::freshBoot(lock);
  relay.setCurrentState(false);
  level.setCurrentState(10);
  calls = 0;
  ha.setSkipDiscovery(true);
  ha.wakeQuiet(buf, n);
  CHECK(calls == 1 && last && relay.getCurrentState());  // Callback wie beim Wiederherstellen
  batt.setValue(77);                                       // im setup() vor dem Verbinden gemessen
  CHECK(level.getCurrentState() == 42);
  connect();
  pump(100);
  CHECK(!ha.busy());
  v = sent();
  // nur der vor dem Verbinden gesetzte Wert; keine Abos (Gateway hält sie), nichts sonst erneut
  CHECK(v.size() == 2 && find(v, "sketchyard/t/ha/batt/s/st") && subs == 0);
  const Pub* lk = find(v, "sketchyard/t/ha/lock/s/st");  // Callback änderte den Wert → gesendet
  CHECK(lk && lk->payload == "OFF" && !lock.getCurrentState());
  // ein echter Wert in diesem Aufwachen wird gesendet
  temp.setValue(21.5);
  pump();
  v = sent();
  CHECK(v.size() == 1 && find(v, "sketchyard/t/ha/temp/s/st"));
  // Befehl in diesem Aufwachen gilt normal
  net.publish(CMD, "OFF", false);
  pump();
  CHECK(calls == 2 && !relay.getCurrentState());
  v = sent();
  CHECK(!find(v, CMD) && find(v, "sketchyard/t/ha/relay/s/st"));
  down();

  // --- Sketch setzt selbst einen Wert vor dem Wiederherstellen → der gewinnt ---
  n = ha.saveCmdStates(buf, sizeof buf);
  Peek::freshBoot(relay);
  relay.setState(true);  // im setup() (noch nicht verbunden)
  calls = 0;
  ha.wakeQuiet(buf, n);  // gespeichert: OFF
  CHECK(calls == 0 && relay.getCurrentState());

  // --- kaputter/abgeschnittener Puffer: nichts passiert, kein Absturz ---
  {
    const uint8_t bad[] = {'r', 'e', 'l', 'a', 'y', 0, 's', 't'};
    calls = 0;
    ha.wakeQuiet(bad, sizeof bad);
    ha.wakeQuiet(bad, 0);
    CHECK(calls == 0);
  }

  // --- Discovery war beim letzten Mal unvollständig → trotz stillem Aufwachen senden ---
  ha.setSkipDiscovery(false);
  connect();
  pump(200);
  v = sent();
  CHECK(find(v, "homeassistant/switch/sketchyard_t/relay/config") && subs == 0);
  CHECK(ha.configsSent());
  auto cfgs = [](const std::vector<Pub>& w) {
    std::vector<std::string> r;
    for (auto& p : w)
      if (!p.topic.compare(0, 14, "homeassistant/") && p.topic.size() > 7 && !p.topic.compare(p.topic.size() - 7, 7, "/config")) r.push_back(p.topic);
    return r;
  };
  size_t total = cfgs(v).size();
  CHECK(total >= 6 && ha.configsSentCount() == total);
  down();

  // --- A26b (H3): Discovery passt nicht in ein Aufwachen → nächstes Aufwachen setzt fort ---
  ha.setSkipDiscovery(false);
  net.slowEvery = 8;  // langsames Netz: ein Durchlauf schafft nur einen Teil
  connect();
  CHECK(ha.configsSentCount() == 0);
  pump(5);  // genau ein Durchlauf
  auto part = cfgs(sent());
  size_t k = ha.configsSentCount();
  CHECK(part.size() >= 1 && part.size() < total && k == part.size() && !ha.configsSent());
  down();  // Schlafen mitten in der Discovery
  net.slowEvery = 0;
  ha.setSkipDiscovery(false);
  ha.setDiscoveryResume((uint16_t)k);  // aus dem RTC-Speicher
  connect();
  pump(200);
  auto rest = cfgs(sent());
  CHECK(rest.size() == total - k);
  for (auto& t : part)
    for (auto& r : rest) CHECK(t != r);  // nichts doppelt
  CHECK(ha.configsSent() && ha.configsSentCount() == total);
  // HA-Neustart danach: wieder alles (Fortsetzen gilt nur einmal)
  net.publish("homeassistant/status", "online", false);
  pump(200);
  CHECK(cfgs(sent()).size() == total);
  down();

  printf("%d Prüfungen, %d Fehler\n", checks, fails);
  return fails ? 1 : 0;
}
