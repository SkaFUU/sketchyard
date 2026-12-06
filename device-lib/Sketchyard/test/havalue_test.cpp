// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
// Host-Test Baustein ha_values (sy/havalue.h) über sy/mqtt.h mit einem Fake-Broker: Präfix, valid/
// unavailable/unknown, Löschen, zu lang (nie gekürzt), age() bei retained Wiederholung, onChange erst
// aus poll(), spät nach der Abgleich-Marke, größtes Paket gegen den MQTT-Puffer (BUF 384).
// Zweimal bauen – Standard-Puffer und größter Puffer:
//   g++ -std=gnu++17 -Wall -Wextra -Ifakeha -I../src havalue_test.cpp -o /tmp/havalue_test && /tmp/havalue_test
//   g++ -std=gnu++17 -Wall -Wextra -Ifakeha -I../src -DSY_HA_VALUE_LEN=255 havalue_test.cpp -o /tmp/havalue_test255 && /tmp/havalue_test255
#include <stdio.h>
#include <string>
#include "sy/mqtt.h"
#include "sy/havalue.h"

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
static sy::HaValues hv;
static int others = 0;  // Nachrichten, die nicht zum Baustein gehören (Abgleich-Marke usw.)

/** Wie Sketchyard::onMsg: ha_values zuerst, mit dem retained-Merker des Pakets. */
static void onMsg(const char* t, const char* p, void*) {
  if (hv.message(t, p, mq.lastRetained())) return;
  others++;
}
static void pump(uint32_t ms = 5) {  // ein Durchlauf liest alles, was anliegt
  for (uint32_t k = 0; k < ms; k += 5) {
    fakeNow += 5;
    mq.loop();
  }
}
static void connect() {
  const uint8_t ack[] = {0x20, 2, 0, 0};
  net.feed(ack, 4);
  CHECK(mq.connect("b", 1883, "sy-t", nullptr, nullptr, nullptr, nullptr));
}
static bool isNan(float f) { return f != f; }

static HaValue aussen("aussen");
static HaValue anwesend("anwesend");
static HaValue modus("modus");
static int calls = 0;
static std::string seen;

int main() {
  mq.setClient(net);
  mq.onMessage(&onMsg, nullptr);

  // ===== ohne Wert =====
  CHECK(!aussen.valid() && !aussen.tooLong() && !strcmp(aussen.c_str(), ""));
  CHECK(isNan(aussen.toFloat()) && aussen.toInt(-7) == -7 && !aussen.isOn());
  CHECK(aussen.age() == 0xFFFFFFFFUL);

  // ===== Präfix =====
  hv.begin("t");
  CHECK(hv.subTopic() && !strcmp(hv.subTopic(), "sketchyard/t/in/#"));
  aussen.onChange([](HaValue* v) {
    calls++;
    seen = v->c_str();
  });

  connect();
  fakeNow = 1000;
  // retained beim Abonnieren, vor setup()-Ende: Wert sofort da, onChange erst mit poll()
  net.publish("sketchyard/t/in/aussen", "21.5", true);
  pump();
  CHECK(aussen.valid() && !strcmp(aussen.c_str(), "21.5"));
  CHECK(aussen.toFloat() == 21.5f && aussen.toInt() == 22);
  CHECK(calls == 0);
  HaValue::poll();
  CHECK(calls == 1 && seen == "21.5");
  HaValue::poll();
  CHECK(calls == 1);  // nur einmal je Änderung

  // fremdes Gerät / anderer Bereich: nicht unseres
  net.publish("sketchyard/x/in/aussen", "99", true);
  net.publish("sketchyard/tt/in/aussen", "99", true);
  net.publish("sketchyard/t/dev/cmd", "x", false);
  pump();
  CHECK(!strcmp(aussen.c_str(), "21.5") && others == 3);
  // unbekannter Name, Unterebene: gehört zum Baustein, ändert nichts
  others = 0;
  net.publish("sketchyard/t/in/gibtsnicht", "1", true);
  net.publish("sketchyard/t/in/aussen/x", "1", true);
  net.publish("sketchyard/t/in/", "1", true);
  pump();
  CHECK(!strcmp(aussen.c_str(), "21.5") && others == 0);

  // ===== zwei Änderungen zwischen zwei Durchläufen = ein Aufruf mit dem neuesten =====
  net.publish("sketchyard/t/in/aussen", "20.0", false);
  net.publish("sketchyard/t/in/aussen", "19.5", false);
  pump();
  HaValue::poll();
  CHECK(calls == 2 && seen == "19.5");

  // ===== unavailable / unknown =====
  net.publish("sketchyard/t/in/aussen", "unavailable", false);
  pump();
  HaValue::poll();
  CHECK(!aussen.valid() && !strcmp(aussen.c_str(), "unavailable") && isNan(aussen.toFloat()) && calls == 3);
  net.publish("sketchyard/t/in/aussen", "unknown", false);
  pump();
  CHECK(!aussen.valid() && !aussen.tooLong());
  net.publish("sketchyard/t/in/aussen", "kein Wert", false);
  pump();
  CHECK(aussen.valid() && isNan(aussen.toFloat()) && aussen.toInt(5) == 5);  // gültiger Text, aber keine Zahl
  net.publish("sketchyard/t/in/aussen", "-3.25", false);
  pump();
  CHECK(aussen.toFloat() == -3.25f && aussen.toInt() == -3);

  // ===== isOn / is =====
  const char* on[] = {"on", "ON", "true", "1", "yes", "home", "open"};
  for (const char* s : on) {
    net.publish("sketchyard/t/in/anwesend", s, false);
    pump();
    CHECK(anwesend.isOn());
  }
  const char* off[] = {"off", "not_home", "0", "closed", "unavailable", "onn"};
  for (const char* s : off) {
    net.publish("sketchyard/t/in/anwesend", s, false);
    pump();
    CHECK(!anwesend.isOn());
  }
  net.publish("sketchyard/t/in/modus", "Heat", false);
  pump();
  CHECK(modus.is("heat") && !modus.is("hea") && !modus.is("heating"));

  // ===== age(): retained Wiederholung nach dem Neuverbinden setzt nicht zurück, live schon =====
  fakeNow = 5000;
  net.publish("sketchyard/t/in/aussen", "18.0", false);
  pump();
  uint32_t t = fakeNow;
  CHECK(aussen.age() == 0);
  fakeNow += 60000;
  mq.disconnect();
  connect();
  net.publish("sketchyard/t/in/aussen", "18.0", true);  // gleicher Wert, retained beim Abonnieren
  pump();
  CHECK(aussen.age() == fakeNow - t);
  int c0 = calls;
  HaValue::poll();
  CHECK(calls == c0 + 1);  // (18.0 war noch nicht gemeldet) …
  net.publish("sketchyard/t/in/aussen", "18.0", true);
  pump();
  HaValue::poll();
  CHECK(calls == c0 + 1);  // … unverändert: kein weiterer Aufruf
  net.publish("sketchyard/t/in/aussen", "18.0", false);  // HA meldet es live erneut
  pump();
  CHECK(aussen.age() == 0);
  fakeNow += 100;
  net.publish("sketchyard/t/in/aussen", "17.0", true);  // geänderter retained Wert ist neu
  pump();
  CHECK(aussen.age() == 0);

  // ===== spät: Wert nach der Abgleich-Marke (aedes liefert retained asynchron) =====
  mq.disconnect();
  connect();
  others = 0;
  net.publish("sketchyard/t/dev/sync", "42", false);   // Marke zuerst zurück
  net.publish("sketchyard/t/in/aussen", "16.5", true);  // retained Wert erst danach
  pump();
  CHECK(others == 1 && !strcmp(aussen.c_str(), "16.5") && aussen.valid());

  // ===== Löschen (leere retained Nachricht) =====
  net.publish("sketchyard/t/in/aussen", "", true);
  pump();
  HaValue::poll();
  CHECK(!aussen.valid() && !strcmp(aussen.c_str(), "") && aussen.age() == 0xFFFFFFFFUL && seen == "");
  CHECK(isNan(aussen.toFloat()));

  // ===== zu lang: nie gekürzt =====
  std::string fit(SY_HA_VALUE_LEN, '7'), big(SY_HA_VALUE_LEN + 1, '7');
  if (SY_HA_VALUE_LEN < 255) {
    net.publish("sketchyard/t/in/aussen", fit.c_str(), false);
    pump();
    CHECK(aussen.valid() && !aussen.tooLong() && aussen.c_str() == fit);
    net.publish("sketchyard/t/in/aussen", big.c_str(), false);
    pump();
    HaValue::poll();
    CHECK(!aussen.valid() && aussen.tooLong() && !strcmp(aussen.c_str(), "") && aussen.age() == 0);
    CHECK(seen == "");
    net.publish("sketchyard/t/in/aussen", "1", false);
    pump();
    CHECK(aussen.valid() && !aussen.tooLong());
  }

  // ===== größtes Paket: längste Geräte-ID (48), längster Name (24), 255 Byte Text =====
  {
    std::string id(48, 'g'), name(24, 'n'), pay(255, 'p');
    sy::HaValues big;
    big.begin(id.c_str());
    CHECK(big.subTopic() != nullptr);
    HaValue v(name.c_str());
    std::string topic = "sketchyard/" + id + "/in/" + name;
    CHECK(2 + topic.size() + pay.size() < 382);  // passt in mqtt.h (BUF 384)
    hv = big;
    net.publish(topic.c_str(), pay.c_str(), true);
    pump();
    if (SY_HA_VALUE_LEN == 255)
      CHECK(v.valid() && v.c_str() == pay);
    else
      CHECK(v.tooLong() && !v.valid());
  }  // v weg: aus der Liste ausgetragen
  net.publish(("sketchyard/" + std::string(48, 'g') + "/in/" + std::string(24, 'n')).c_str(), "1", true);
  pump();  // kein Absturz nach dem Austragen
  CHECK(true);

  // ===== Grenze des MQTT-Puffers: Restlänge 381 kommt an, 382 wird ganz verworfen (nie gekürzt) =====
  {
    hv.begin("t");
    const size_t pre = strlen("sketchyard/t/in/");
    std::string name(381 - 2 - 255 - pre, 'm');  // Topic 124 Byte + 255 Byte Text = 381
    HaValue v(name.c_str());
    std::string topic = "sketchyard/t/in/" + name;
    std::string pay(255, 'q');
    CHECK(2 + topic.size() + pay.size() == 381);
    net.publish(topic.c_str(), pay.c_str(), false);
    pump();
    CHECK(v.c_str() == pay || v.tooLong());  // angekommen (je nach Puffer übernommen oder zu lang)
    CHECK(v.age() == 0);
    net.publish(topic.c_str(), "vorher", false);
    pump();
    CHECK(!strcmp(v.c_str(), "vorher"));
    std::string topic2 = topic + "x";  // 382: verworfen
    HaValue w((name + "x").c_str());
    net.publish(topic2.c_str(), pay.c_str(), false);
    net.publish(topic.c_str(), "danach", false);  // das nächste Paket kommt trotzdem richtig an
    pump();
    CHECK(!w.valid() && !w.tooLong() && w.age() == 0xFFFFFFFFUL);
    CHECK(!strcmp(v.c_str(), "danach"));
  }

  // ===== zwei Objekte mit demselben Namen bekommen beide den Wert =====
  {
    HaValue a2("aussen");
    net.publish("sketchyard/t/in/aussen", "12", false);
    pump();
    CHECK(!strcmp(a2.c_str(), "12") && !strcmp(aussen.c_str(), "12"));
  }

  // ===== Präfix passt nicht in den Puffer: Baustein aus, nichts abonniert =====
  {
    sy::HaValues tooLong;
    tooLong.begin(std::string(60, 'z').c_str());
    CHECK(tooLong.subTopic() == nullptr && !tooLong.message("sketchyard/zz/in/a", "1", false));
  }

  printf("SY_HA_VALUE_LEN=%d: %d Prüfungen, %d Fehler\n", SY_HA_VALUE_LEN, checks, fails);
  return fails ? 1 : 0;
}
