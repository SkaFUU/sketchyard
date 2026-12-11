// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
// Host-Test A32: HA-Entitäten aus loop1 (eigener Thread mit hostInLoop1). loop1 sendet nie selbst,
// merkt F_STATE + defer() vor; das nächste Ha::loop() sendet. Texte: neuer Puffer + Tausch, der alte
// wird erst im nächsten Ha::loop() frei; volle Liste → Wert verworfen und gezählt.
//   g++ -std=gnu++17 -Wall -Wextra -Ifakeha -I../src core1ha_test.cpp -o /tmp/c1h -pthread && /tmp/c1h
#include <stdio.h>
#include <string>
#include <thread>
#include <atomic>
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

static std::string tx() {
  std::string s((const char*)net.tx, net.txLen);
  net.txLen = 0;
  return s;
}
static void loop(int n = 3) {
  for (int k = 0; k < n; k++) {
    fakeNow += 5;
    mq.loop();
    sy::Ha::get().loop();
  }
}
/** f im „loop1“-Thread ausführen (hostInLoop1 = true) und warten. */
template <class F>
static void onLoop1(F f) {
  std::thread t([&] {
    sy::core1::hostInLoop1 = true;
    f();
  });
  t.join();
}

static HaSensor temp("temp");
static HaSwitch relay("relay");
static HaEvent ping("ping");

int main() {
  mq.setClient(net);
  sy::Ha& ha = sy::Ha::get();
  ha.begin(mq, "t", "sketchyard/t/dev/avail", "T", "1.0");
  const uint8_t ack[] = {0x20, 2, 0, 0};
  net.feed(ack, 4);
  CHECK(mq.connect("b", 1883, "sy-t", nullptr, nullptr, nullptr, nullptr));
  ha.connected();
  for (int k = 0; k < 600 && !ha.configsSent(); k++) loop(1);
  CHECK(ha.configsSent());
  for (int k = 0; k < 2000 && (ha.busy() || !ha.ready()); k++) loop(1);  // Abgleich ~2,5 s abwarten
  CHECK(ha.ready() && !ha.busy());
  tx();

  // --- vor dem Ende von node.begin() bzw. im Safe-Mode: aus loop1 nichts senden ---
  onLoop1([&] {
    relay.setState(true);
    ping.trigger("press");
  });
  CHECK(!sy::core1::deferredPending());
  loop();
  CHECK(tx().empty());
  CHECK(sy::core1::load(sy::core1::eventDrops()) == 0);  // nicht gezählt: gewollt verworfen
  sy::core1::store(sy::core1::runningRef(), 1);           // wie am Ende von node.begin()
  sy::core1::defer();
  loop();
  CHECK(tx().find("ON") != std::string::npos);  // jetzt gesendet, Zustand stimmt mit HA überein

  // --- Ereignis aus loop1: nicht gesendet, gezählt ---
  onLoop1([&] { ping.trigger("press"); });
  CHECK(sy::core1::load(sy::core1::eventDrops()) == 1 && !sy::core1::deferredPending());
  loop();
  CHECK(tx().empty());
  ping.trigger("press");  // aus loop: sofort
  CHECK(tx().find("press") != std::string::npos);

  // --- loop1 setzt einen Wert: nichts gesendet, Merker steht; loop sendet ---
  bool r = false;
  onLoop1([&] { r = temp.setValue(21.5f); });
  CHECK(!r);  // aus loop1: vorgemerkt, nicht gesendet
  CHECK(net.txLen == 0);
  CHECK(sy::core1::deferredPending());
  CHECK(ha.busy());
  CHECK(!strcmp(temp.getValue(), "21.5"));
  CHECK(sy::core1::oldTexts().empty());  // vorher kein Text: nichts freizugeben
  loop();
  std::string s = tx();
  CHECK(s.find("21.5") != std::string::npos);
  CHECK(!sy::core1::deferredPending());

  // --- zweiter Wert: alter Puffer in der Liste, im nächsten Ha::loop() frei ---
  onLoop1([&] { temp.setValue(22.0f); });
  CHECK(sy::core1::oldTexts().size() == 1);
  loop(1);
  CHECK(sy::core1::oldTexts().empty());
  s = tx();
  loop();
  s += tx();
  CHECK(s.find("22") != std::string::npos);

  // --- gleicher Wert aus loop1: keine Änderung, kein Merker ---
  onLoop1([&] { temp.setValue(22.0f); });
  CHECK(!sy::core1::deferredPending());
  CHECK(sy::core1::oldTexts().empty());

  // --- Liste voll (loop läuft nicht): weitere Werte verworfen und gezählt ---
  uint32_t d0 = sy::core1::load(sy::core1::textDrops());
  onLoop1([&] {
    char b[8];
    for (int i = 0; i < SY_LOOP1_OLD_TEXTS + 4; i++) {
      snprintf(b, sizeof(b), "v%d", i);
      temp.setValue(b);
    }
  });
  CHECK(sy::core1::oldTexts().size() == SY_LOOP1_OLD_TEXTS);
  CHECK(sy::core1::load(sy::core1::textDrops()) - d0 == 4);
  char want[8];
  snprintf(want, sizeof(want), "v%d", SY_LOOP1_OLD_TEXTS - 1);
  CHECK(!strcmp(temp.getValue(), want));  // letzter übernommener Wert
  loop();
  CHECK(sy::core1::oldTexts().empty());
  CHECK(tx().find(want) != std::string::npos);

  // --- Schalter aus loop1 (bool, kein Text) ---
  onLoop1([&] { relay.setState(false); });
  CHECK(net.txLen == 0 && sy::core1::deferredPending());
  loop();
  CHECK(tx().find("OFF") != std::string::npos);

  // --- loop selbst sendet weiter sofort (kein Umweg) ---
  temp.setValue(5.0f);
  CHECK(sy::core1::oldTexts().empty() && !sy::core1::deferredPending());

  // --- Last: loop1 schreibt laufend, loop sendet laufend; am Ende steht der letzte Wert ---
  std::atomic<bool> stop{false};
  std::atomic<int> setN{0};
  std::thread w([&] {
    sy::core1::hostInLoop1 = true;
    char b[12];
    for (int i = 1; i <= 20000; i++) {
      snprintf(b, sizeof(b), "%d", i);
      temp.setValue(b);
      setN = i;
      if (!(i % 64)) std::this_thread::yield();
    }
    stop = true;
  });
  while (!stop) {  // ohne Zeitfortschritt: sonst läuft je nach Thread-Takt das MQTT-Keepalive ab
    mq.loop();
    ha.loop();
    net.txLen = 0;
  }
  CHECK(mq.connected());
  w.join();
  // verworfene Werte sind möglich (loop zu langsam); nach einem loop-Durchlauf geht es normal weiter
  loop(1);
  CHECK(sy::core1::oldTexts().empty());
  onLoop1([&] { temp.setValue("final"); });
  loop(5);
  CHECK(tx().find("final") != std::string::npos);
  CHECK(sy::core1::oldTexts().empty());
  CHECK(!strcmp(temp.getValue(), "final"));
  printf("Last: %d Werte, %lu verworfen\n", setN.load(), (unsigned long)(sy::core1::load(sy::core1::textDrops()) - d0 - 4));

  printf("core1ha: %d Prüfungen, %d Fehler\n", checks, fails);
  return fails ? 1 : 0;
}
