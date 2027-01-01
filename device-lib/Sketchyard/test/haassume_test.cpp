// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
// Host-Test 1.3 SY_HA_ASSUME_STATE: HA übernimmt Befehle sofort als Zustand (optimistic), der echte Zustand geht alle
// 300 s erneut hinaus. Nicht für Cover und Lock, je Entität abschaltbar; ohne den Schalter bleibt alles wie bisher.
//   g++ -std=gnu++17 -Wall -Wextra -DSY_HA_ASSUME_STATE=1 -Ifakeha -I../src haassume_test.cpp -o /tmp/has1 && /tmp/has1
//   g++ -std=gnu++17 -Wall -Wextra -Ifakeha -I../src haassume_test.cpp -o /tmp/has0 && /tmp/has0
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
};
static FakeClient net;
static sy::Mqtt mq;
static std::vector<Pub> log_;

static void collect() {
  size_t i = 0;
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
      log_.push_back({std::string(reinterpret_cast<const char*>(net.tx + i + 2), tl), std::string(reinterpret_cast<const char*>(net.tx + i + 2 + tl), len - 2 - tl)});
    }
    i += len;
  }
  net.txLen = 0;
}
static void onMsg(const char* t, const char* p, void*) { sy::Ha::get().message(t, p); }
static void wait(uint32_t s) {
  for (uint32_t k = 0; k < s * 10; k++) {
    fakeNow += 100;
    if (k % 100 == 0) {
      const uint8_t pong[] = {0xD0, 0};
      net.feed(pong, 2);
    }
    mq.loop();
    sy::Ha::get().loop();
    collect();
  }
}
static bool optimistic(const char* key) {
  bool found = false, opt = false;
  for (auto& p : log_)
    if (p.topic.find(std::string("/") + key + "/config") != std::string::npos) found = true, opt = p.payload.find("\"optimistic\":true") != std::string::npos;
  CHECK(found);
  return opt;
}
static int states(const char* key) {
  int c = 0;
  for (auto& p : log_) c += p.topic.find(std::string("sketchyard/t/ha/") + key + "/s/") == 0;
  return c;
}

static HaSwitch sw("sw");
static HaSwitch own("own");
static HaNumber num("num");
static HaCover gate("gate");
static HaLock lock_("lock");

int main() {
  const bool on = SY_HA_ASSUME_STATE;
  mq.setClient(net);
  mq.onMessage(&onMsg, nullptr);
  sy::Ha& ha = sy::Ha::get();
  ha.begin(mq, "t", "sketchyard/t/dev/avail", "T", "1.0");
  own.setOptimistic(false);
  own.setForceInterval(0);
  const uint8_t ack[] = {0x20, 2, 0, 0};
  net.feed(ack, 4);
  CHECK(mq.connect("b", 1883, "sy-t", nullptr, nullptr, nullptr, nullptr));
  ha.connected();
  wait(10);
  sw.setState(true);
  own.setState(true);
  gate.setState(HaCover::Open);
  lock_.setState(HaLock::Locked);
  wait(5);
  CHECK(optimistic("sw") == on && optimistic("num") == on);
  CHECK(!optimistic("own") && !optimistic("gate") && !optimistic("lock"));
  CHECK(states("sw") && states("gate") && states("lock"));

  // unverändert: nach spätestens 300 s noch einmal (nur mit dem Schalter), Tor und Schloss nicht
  log_.clear();
  wait(310);
  CHECK(states("sw") == (on ? 1 : 0));
  CHECK(states("own") == 0 && states("gate") == 0 && states("lock") == 0);

  printf("%d Prüfungen, %d Fehler\n", checks, fails);
  return fails ? 1 : 0;
}
