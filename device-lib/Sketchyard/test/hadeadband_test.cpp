// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
// Host-Test A33 (2a): HaSensor setDeadband/setMinInterval – Werte unter der Deadband bzw. innerhalb der
// Mindestzeit nur merken, später den neuesten senden (nach der Mindestzeit, ohne sie nach 5 min), force
// umgeht beides, Ha::flushHeld() vor dem Schlafen, Text-Werte ohne Deadband, ohne Grenzen wie bisher.
//   g++ -std=gnu++17 -Wall -Wextra -Ifakeha -I../src hadeadband_test.cpp -o /tmp/hdb && /tmp/hdb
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

static std::vector<Pub> sent() {
  std::vector<Pub> r;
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
      Pub p;
      p.topic.assign(reinterpret_cast<const char*>(net.tx + i + 2), tl);
      p.payload.assign(reinterpret_cast<const char*>(net.tx + i + 2 + tl), len - 2 - tl);
      r.push_back(p);
    }
    i += len;
  }
  net.txLen = 0;
  return r;
}
/** Gesendete Zustände einer Entität (in Reihenfolge). */
static std::vector<std::string> st(const char* key) {
  std::string t = std::string("sketchyard/t/ha/") + key + "/s/st";
  std::vector<std::string> r;
  for (auto& p : sent())
    if (p.topic == t) r.push_back(p.payload);
  return r;
}
static void onMsg(const char* t, const char* p, void*) { sy::Ha::get().message(t, p); }
static void pump(uint32_t ms = 10) {
  for (uint32_t k = 0; k < ms; k += 5) {
    fakeNow += 5;
    mq.loop();
    sy::Ha::get().loop();
  }
}
/** Zeit vorspulen (große Schritte) und dabei Ha::loop laufen lassen. */
static void wait(uint32_t s) {
  for (uint32_t k = 0; k < s; k++) {
    fakeNow += 1000;
    if (k % 10 == 0) {  // Broker lebt: PINGRESP (sonst trennt der Keepalive nach 45 s)
      const uint8_t pong[] = {0xD0, 0};
      net.feed(pong, 2);
    }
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
static bool is(const std::vector<std::string>& v, std::initializer_list<const char*> w) {
  if (v.size() != w.size()) return false;
  size_t i = 0;
  for (const char* s : w)
    if (v[i++] != s) return false;
  return true;
}

static HaSensor plain("plain");  // ohne Grenzen
static HaSensor db("db");        // Deadband 0,5
static HaSensor iv("iv");        // Mindestzeit 60 s
static HaSensor both("both");    // Deadband 1 + Mindestzeit 30 s
static HaSensor txt("txt");      // Text mit Deadband

int main() {
  mq.setClient(net);
  mq.onMessage(&onMsg, nullptr);
  sy::Ha& ha = sy::Ha::get();
  ha.begin(mq, "t", "sketchyard/t/dev/avail", "T", "1.0");
  db.setDeadband(0.5f);
  iv.setMinInterval(60);
  both.setDeadband(1);
  both.setMinInterval(30);
  txt.setDeadband(5);
  connect();
  pump(3000);
  CHECK(!ha.busy());
  sent();

  // ===== ohne Grenzen: jede Änderung sofort, gleicher Wert nicht =====
  plain.setValue("1");
  plain.setValue("2");
  plain.setValue("2");
  pump();
  CHECK(is(st("plain"), {"1", "2"}));
  CHECK(!plain.isHeld());

  // ===== Deadband: erster Wert sofort, kleine Änderungen gemerkt (Bezug: zuletzt GESENDET) =====
  db.setValue("20.0");
  pump();
  CHECK(is(st("db"), {"20.0"}));
  db.setValue("20.3");
  pump();
  CHECK(st("db").empty() && db.isHeld() && !strcmp(db.getValue(), "20.3"));
  db.setValue("20.4");  // schleichend: Bezug bleibt 20.0
  pump();
  CHECK(st("db").empty() && db.isHeld());
  db.setValue("20.5");  // genau die Deadband → senden
  pump();
  CHECK(is(st("db"), {"20.5"}) && !db.isHeld());
  db.setValue("20.1");  // nach unten, 0,4 → gemerkt
  pump();
  CHECK(st("db").empty() && db.isHeld());
  db.setValue(19.9f);  // Zahl (float): 0,6 → senden
  pump();
  auto v = st("db");
  CHECK(v.size() == 1 && db.isHeld() == false);
  // Nachsenden ohne Mindestzeit: nach 5 min der gemerkte Wert, auch unter der Deadband
  db.setValue("20.0");
  pump();
  CHECK(st("db").empty() && db.isHeld());
  wait(290);
  CHECK(st("db").empty());
  wait(15);
  CHECK(is(st("db"), {"20.0"}) && !db.isHeld());
  // zurück auf den gesendeten Wert: nichts nachsenden
  db.setValue("20.2");
  db.setValue("20.0");
  pump();
  CHECK(st("db").empty());
  wait(310);
  CHECK(st("db").empty() && !db.isHeld());

  // ===== Mindestzeit: dazwischen nur merken, danach den neuesten =====
  iv.setValue("1");
  pump();
  CHECK(is(st("iv"), {"1"}));
  iv.setValue("2");
  iv.setValue("3");
  iv.setValue("4");
  pump();
  CHECK(st("iv").empty() && iv.isHeld() && !strcmp(iv.getValue(), "4"));
  wait(55);
  CHECK(st("iv").empty());
  wait(6);
  CHECK(is(st("iv"), {"4"}) && !iv.isHeld());
  // nach der Mindestzeit ohne Wartendes: neuer Wert sofort
  wait(61);
  iv.setValue("5");
  pump();
  CHECK(is(st("iv"), {"5"}));
  // force umgeht die Mindestzeit (auch gleicher Wert wird gesendet)
  iv.setValue("6");
  pump();
  CHECK(st("iv").empty() && iv.isHeld());
  iv.setValue("7", true);
  pump();
  CHECK(is(st("iv"), {"7"}) && !iv.isHeld());
  wait(61);
  CHECK(st("iv").empty());  // nichts mehr offen

  // ===== beides: Deadband gilt auch nach der Mindestzeit; Nachsenden nach der Mindestzeit =====
  both.setValue("10");
  pump();
  CHECK(is(st("both"), {"10"}));
  wait(10);
  both.setValue("10.5");  // innerhalb der Mindestzeit und unter der Deadband → gemerkt
  pump();
  CHECK(st("both").empty() && both.isHeld());
  wait(15);
  CHECK(st("both").empty());
  wait(6);  // 30 s seit dem letzten Senden: gemerkter Wert raus, auch unter der Deadband
  CHECK(is(st("both"), {"10.5"}) && !both.isHeld());
  wait(40);
  both.setValue("10.8");  // Mindestzeit vorbei, unter der Deadband: gemerkt, aber schon fällig → nächster Durchlauf
  CHECK(both.isHeld());
  pump();
  CHECK(is(st("both"), {"10.8"}) && !both.isHeld());
  both.setValue("20");  // große Änderung, aber Mindestzeit → gemerkt
  pump();
  CHECK(st("both").empty() && both.isHeld());
  // force umgeht auch die Deadband
  both.setValue("20.1", true);
  pump();
  CHECK(is(st("both"), {"20.1"}) && !both.isHeld());

  // ===== Text: Deadband gilt nicht =====
  txt.setValue("an");
  txt.setValue("aus");
  pump();
  CHECK(is(st("txt"), {"an", "aus"}));

  // ===== flushHeld (vor dem Schlafen) =====
  db.setValue("21.0");  // 1,0 zum gesendeten 20.0 → senden
  iv.setValue("8");     // Mindestzeit vorbei → senden
  pump();
  CHECK(is(st("db"), {"21.0"}) && !db.isHeld() && !iv.isHeld());
  db.setValue("21.3");
  iv.setValue("9");
  pump();
  CHECK(db.isHeld() && iv.isHeld());
  CHECK(ha.flushHeld());
  auto w = sent();
  bool d = false, i8 = false;
  for (auto& p : w) {
    if (p.topic == "sketchyard/t/ha/db/s/st") d = p.payload == "21.3";
    if (p.topic == "sketchyard/t/ha/iv/s/st") i8 = p.payload == "9";
  }
  CHECK(d && i8 && !db.isHeld() && !iv.isHeld());
  CHECK(!ha.flushHeld());  // nichts mehr offen

  // ===== ohne Verbindung: gemerkt bleibt gemerkt, nach dem Verbinden gesendet =====
  db.setValue("22.0");  // 0,7 zu 21.3 → senden
  pump();
  CHECK(is(st("db"), {"22.0"}));
  down();
  db.setValue("22.2");
  CHECK(db.isHeld() && !ha.flushHeld());
  connect();
  pump(3000);  // Verbinden: alle Zustände neu (aktueller Wert)
  w = sent();
  d = false;
  for (auto& p : w)
    if (p.topic == "sketchyard/t/ha/db/s/st") d = p.payload == "22.2";
  CHECK(d);
  CHECK(!ha.flushHeld());  // 22.2 gilt als gesendet

  // ===== Senden schlägt fehl (Puffer voll): bleibt gemerkt, flushHeld meldet false =====
  db.setValue("23.0");
  pump();
  CHECK(is(st("db"), {"23.0"}));
  db.setValue("23.1");
  CHECK(db.isHeld());
  net.failWrite = true;
  bool r = ha.flushHeld();
  net.failWrite = false;
  CHECK(!r && db.isHeld());
  if (mq.connected()) {
    CHECK(ha.flushHeld());  // zweiter Versuch geht
  } else {                  // Client hat getrennt: Verbinden sendet den aktuellen Wert
    down();
    connect();
    pump(3000);
  }
  auto last = st("db");
  CHECK(!last.empty() && last.back() == "23.1");
  CHECK(!ha.flushHeld() && !db.isHeld());

  printf("%d Prüfungen, %d Fehler\n", checks, fails);
  return fails ? 1 : 0;
}
