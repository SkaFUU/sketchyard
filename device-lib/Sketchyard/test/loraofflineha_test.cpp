// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
// Host-Test LoRa-Gateway ohne Broker mit der echten Ha-Klasse (1.1.1): Ha → Protokollkern des Geräts → Gateway →
// Broker und zurück. Die Discovery eines neu geflashten Geräts fällt in einen Broker-Ausfall; danach müssen alle
// Einträge und die Liste (dev/ents) am Broker stehen, ohne dass am Gerät etwas passiert.
//   g++ -std=gnu++17 -Wall -Wextra -Ifakeha -I../src loraofflineha_test.cpp -o /tmp/loha && /tmp/loha
#include <stdio.h>
#include <map>
#include <string>
#include <vector>
#define SY_MQTT_KEEPALIVE 3600  // Zeitsprünge von 10 min trennen den Mqtt des Prüfstands nicht
#include "sy/ha.h"
#include "sy/loracore.h"
#include "sy/loragw.h"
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

namespace L = sy::lora;
struct Io : L::GwIo {
  bool online = true;
  std::map<std::string, std::string> kept;
  uint32_t rng = 0x2468ACE1u;
  uint32_t random32() override { return rng ^= rng << 13, rng ^= rng >> 17, rng ^= rng << 5, rng; }
  bool publish(const char* t, const uint8_t* p, size_t l, bool) override {
    if (online) kept[t] = std::string((const char*)p, l);
    return online;
  }
  bool subscribe(const char*) override { return online; }
  bool saveGuard(uint32_t, const L::UpGuard::State&) override { return true; }
  bool saveCounter(uint32_t, uint32_t, uint32_t, uint32_t) override { return true; }
  bool saveSubs(uint32_t, const char*, size_t) override { return true; }
  bool saveMiss(uint32_t, uint8_t) override { return true; }
};
static Io io;
static L::Gateway<1> gw;
static L::Core<8192> dev;
static int asked = 0;
static const char* CMD = "sketchyard/t/dev/cmd";
static bool save(uint32_t, void*) { return true; }
/** Befehle am Gerät wie Sketchyard::onMsg. */
static void onMsg(const char* t, const char* p, void*) {
  sy::Ha& ha = sy::Ha::get();
  if (strcmp(t, CMD))
    ha.message(t, p);
  else if (!strcmp(p, "discovery"))
    asked++, ha.setSkipDiscovery(false), ha.connected();
}
/** ms lang laufen: was Ha sendet, geht als Funkrahmen zum Gateway. down = Broker fällt nach so vielen Rahmen aus. */
static int run(uint32_t ms, int down = -1) {
  uint8_t f[L::MAX_FRAME], dn[L::MAX_FRAME];
  int frames = 0;
  for (uint32_t k = 0; k < ms; k += 5) {
    fakeNow += 5;
    mq.loop();
    sy::Ha::get().loop();
    for (auto& p : sent()) CHECK(dev.publish(p.topic.c_str(), (const uint8_t*)p.payload.data(), p.payload.size(), p.retain, fakeNow));
    while (dev.stage()) {
      if (frames++ == down) io.online = false, gw.disconnected();
      size_t n = dev.seal(f);
      CHECK(gw.receive(f, n, -80, 7.0f, fakeNow) >= 0);
      size_t a = gw.stageReply() ? gw.sealReply(dn) : 0;
      gw.replyDone(true);
      CHECK(a && dev.receive(dn, a, onMsg, nullptr) == 0);
      dev.windowClosed();
    }
    gw.loop(fakeNow, 3600000);
  }
  return frames;
}
static void hours(int h) {
  for (int i = 0; i < 6 * h; i++) {
    static const uint8_t pong[] = {0xD0, 0};
    fakeNow += 600000;
    net.feed(pong, 2);
    dev.poll(), run(500);
  }
}

static HaSwitch relay("relay");
static HaNumber level("level");
static HaSensor temp("temp"), hum("hum"), batt("batt");
static HaBinarySensor door("door");
static const char* CFGS[] = {"switch/sketchyard_t/relay", "number/sketchyard_t/level", "sensor/sketchyard_t/temp", "sensor/sketchyard_t/hum", "sensor/sketchyard_t/batt", "binary_sensor/sketchyard_t/door"};
static size_t there() {
  size_t n = 0;
  for (const char* c : CFGS) n += io.kept.count(std::string("homeassistant/") + c + "/config");
  return n;
}

int main() {
  static const L::GwDevice DEVS[] = {{"t", "000102030405060708090a0b0c0d0e0f", "sketchyard_t", "T"}};
  uint8_t k[16];
  L::hexKey(DEVS[0].key, k);
  gw.begin(DEVS, 1, "gateway", "sketchyard_gateway", "homeassistant", &io, false);
  gw.connected();
  dev.begin("t", "homeassistant", k);
  dev.setCounters(0x11110001u, 1, 0, save, save, nullptr);

  mq.setClient(net);
  sy::Ha& ha = sy::Ha::get();
  ha.begin(mq, "t", "sketchyard/t/dev/avail", "T", "1.0");
  relay.setCurrentState(true);
  temp.setUnit("°C");
  temp.setValue(21.5);
  const uint8_t ack[] = {0x20, 2, 0, 0};
  net.feed(ack, 4);
  CHECK(mq.connect("b", 1883, "sy-t", nullptr, nullptr, nullptr, nullptr));

  // --- Broker weg, während das Gerät startet und seine Discovery sendet ---
  io.online = false;
  gw.disconnected();
  dev.hello("1.1.0", "1", fakeNow);
  dev.subscribe(CMD, fakeNow);
  dev.subscribe("sketchyard/t/ha/+/c/#", fakeNow);
  ha.connected();
  int all = run(5000);
  CHECK(all > 6 && ha.configsSent() && !dev.lost());  // das Gerät hält alles für zugestellt
  CHECK(there() == 0 && gw.discoveryMissing(0));
  io.online = true;
  gw.connected();
  hours(2);
  CHECK(there() == 6 && asked == 1 && !gw.discoveryMissing(0));
  CHECK(io.kept.count("sketchyard/t/dev/ents"));
  CHECK(io.kept["sketchyard/t/ha/relay/s/st"] == "ON" && io.kept["sketchyard/t/ha/temp/s/st"] == "21.5");

  // --- Broker fällt mitten in einer Runde aus: danach fehlt nichts ---
  io.kept.clear();
  ha.connected();
  run(5000, all / 2);
  CHECK(there() < 6 && gw.discoveryMissing(0));
  io.kept.clear();  // auch das kurz davor Gesendete kam nicht mehr an
  io.online = true;
  gw.connected();
  hours(2);
  CHECK(there() == 6 && asked == 2 && !gw.discoveryMissing(0) && io.kept.count("sketchyard/t/dev/ents"));

  // --- nur die Liste ging verloren ---
  io.kept.clear();
  io.online = false;
  gw.disconnected();
  dev.publish("sketchyard/t/dev/ents", (const uint8_t*)"x", 1, true, fakeNow);
  run(100);
  CHECK(gw.discoveryMissing(0));
  io.online = true;
  gw.connected();
  hours(2);
  CHECK(io.kept.count("sketchyard/t/dev/ents") && io.kept["sketchyard/t/dev/ents"] != "x" && asked == 3);
  // Zustände allein lösen nichts aus
  io.online = false;
  gw.disconnected();
  temp.setValue(22.5);
  run(500);
  CHECK(!gw.discoveryMissing(0));

  printf("%d Prüfungen, %d Fehler\n", checks, fails);
  return fails ? 1 : 0;
}