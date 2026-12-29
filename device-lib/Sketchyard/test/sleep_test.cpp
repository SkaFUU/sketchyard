// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
// Host-Test Baustein sleep: Entscheidungen (sy/sleepcore.h) und HA im Schlaf-Betrieb (sy/ha.h über
// sy/mqtt.h mit einem Fake-Broker): retained Befehle nach „letzte Änderung gewinnt“, Topic löschen,
// retain/expire_after in der Discovery, Discovery auslassen, HA-Neustart.
//   g++ -std=gnu++17 -Wall -Wextra -Ifakeha -I../src sleep_test.cpp -o /tmp/sleep_test && /tmp/sleep_test
#include <stdio.h>
#include <string>
#include <vector>
#include "sy/sleepcore.h"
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

using sy::SleepGo;
using sy::SleepIn;
using sy::Wake;

// ---------- Fake-Broker ----------
struct Pub {
  std::string topic, payload;
  bool retain;
};
static FakeClient net;
static sy::Mqtt mq;

/** Alle PUBLISH, die das Gerät seit dem letzten Aufruf gesendet hat. */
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
      p.retain = type & 1;
      r.push_back(p);
    }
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
static int countPrefix(const std::vector<Pub>& v, const std::string& pre) {
  int n = 0;
  for (auto& p : v)
    if (!p.topic.compare(0, pre.size(), pre)) n++;
  return n;
}
static void onMsg(const char* t, const char* p, void*) { sy::Ha::get().message(t, p); }
static void pump(uint32_t ms = 10) {
  for (uint32_t k = 0; k < ms; k += 5) {
    fakeNow += 5;
    mq.loop();
    sy::Ha::get().loop();
  }
}
/** Aufwachen: neue Verbindung (Broker liefert retained Nachrichten zu den Abos). */
static void connect() {
  const uint8_t ack[] = {0x20, 2, 0, 0};
  net.feed(ack, 4);
  CHECK(mq.connect("b", 1883, "sy-t", nullptr, nullptr, nullptr, nullptr));
  sy::Ha::get().connected();
}

// ---------- Entitäten ----------
static HaSwitch relay("relay");
static HaSensor temp("temp");
static HaSensor batt("batt");
static int relayCalls = 0;
static bool relayLast = false;

static const char* CMD = "sketchyard/t/ha/relay/c/st";

/** Blick auf das interne Merkbit „lokal geändert seit dem Abgleich“. */
struct Peek : HaSwitch {
  static bool local(HaEntity& e) { return (e.*(&Peek::has))(F_LOCAL); }
  /** Neues Aufwachen = RAM neu: am Gerät gibt es kein F_LOCAL aus dem letzten Aufwachen. */
  static void freshWake(HaEntity& e) { (e.*(&Peek::flag))(F_LOCAL, false); }
};

int main() {
  // ===== Entscheidungen =====
  CHECK(sy::cmdApply(false, false) && sy::cmdApply(false, true));  // live gewinnt immer
  CHECK(sy::cmdApply(true, false));                                // retained, nichts lokal → übernehmen
  CHECK(!sy::cmdApply(true, true));                                // retained, lokal geändert → verwerfen

  SleepIn in;
  in.capMs = 30000;
  in.stayCapMs = 900000;
  CHECK(sy::sleepDecide(in) == SleepGo::No);  // Sketch noch nicht fertig
  in.userDone = in.netUp = in.synced = true;
  CHECK(sy::sleepDecide(in) == SleepGo::Yes);
  in.sendBusy = true;
  CHECK(sy::sleepDecide(in) == SleepGo::No);
  in.sendBusy = false;
  in.synced = false;
  CHECK(sy::sleepDecide(in) == SleepGo::No);
  in.synced = true;
  in.netUp = false;
  CHECK(sy::sleepDecide(in) == SleepGo::No);
  in.awakeMs = 30000;
  CHECK(sy::sleepDecide(in) == SleepGo::Forced);  // kein Broker: Grenze → trotzdem schlafen
  in.userDone = false;
  CHECK(sy::sleepDecide(in) == SleepGo::Forced);  // ohne sleepWhenDone ebenso
  // „Wach bleiben“: hat Vorrang vor der Wachzeit-Grenze, endet hart nach stayCapMs
  in.stay = true;
  in.stayMs = 899999;
  CHECK(sy::sleepDecide(in) == SleepGo::No);
  in.stayMs = 900000;
  CHECK(sy::sleepDecide(in) == SleepGo::StayExpired);
  in.otaBusy = true;
  CHECK(sy::sleepDecide(in) == SleepGo::No);  // OTA läuft: nie mittendrin

  CHECK(sy::autoExpire(0) == 0);
  CHECK(sy::autoExpire(300) == 660);
  CHECK(sy::autoExpire(60000) == 65535);

  const uint32_t fw = 0xABCD0000u;
  CHECK(sy::needDiscovery(Wake::Start, fw, fw));     // jeder Start sendet
  CHECK(!sy::needDiscovery(Wake::Timer, fw, fw));    // Aufwachen: liegt retained am Broker
  CHECK(!sy::needDiscovery(Wake::Pin, fw, fw));
  CHECK(sy::needDiscovery(Wake::Timer, 0, fw));      // nie vollständig gesendet
  CHECK(sy::needDiscovery(Wake::Timer, 0x1234u, fw));  // andere Firmware
  // A26b (H3): Wachzeit-Grenze – Start bleibt lang, bis Netz da UND Discovery fertig
  CHECK(sy::awakeCapS(Wake::Start, false, true, 300, 30) == 300);   // noch kein Netz
  CHECK(sy::awakeCapS(Wake::Start, true, true, 300, 30) == 300);    // Gateway antwortet, Discovery läuft noch
  CHECK(sy::awakeCapS(Wake::Start, true, false, 300, 30) == 30);    // alles da → kurze Grenze
  CHECK(sy::awakeCapS(Wake::Timer, false, true, 300, 30) == 30);    // normales Aufwachen: immer kurz
  CHECK(sy::awakeCapS(Wake::Pin, true, true, 300, 30) == 30);
  CHECK(!strcmp(sy::wakeText(Wake::Timer), "timer") && !strcmp(sy::wakeText(Wake::Pin), "pin") && !strcmp(sy::wakeText(Wake::Start), "start"));

  // ===== HA im Schlaf-Betrieb =====
  mq.setClient(net);
  mq.onMessage(&onMsg, nullptr);
  sy::Ha& ha = sy::Ha::get();
  ha.begin(mq, "t", "sketchyard/t/dev/avail", "T", "1.0");
  ha.setSleepMode(sy::autoExpire(300));
  relay.setName("Relay");
  relay.setCurrentState(false);
  relay.onCommand([](bool on, HaSwitch*) {
    relayCalls++;
    relayLast = on;
  });
  temp.setName("Temp");
  temp.setUnit("°C");
  batt.setName("Battery");
  batt.setExpireAfter(100);  // eigenes expire_after gewinnt

  // --- Start: Discovery mit retain (Befehle) und expire_after (Sensoren) ---
  connect();
  CHECK(ha.busy());
  pump(3000);  // Wiederherstellen/Abgleich laufen ohne Marke nach 2,5 s ab
  CHECK(!ha.busy());
  CHECK(ha.configsSent());
  auto v = sent();
  const Pub* c = find(v, "homeassistant/switch/sketchyard_t/relay/config");
  CHECK(c && c->retain && c->payload.find("\"retain\":true") != std::string::npos);
  c = find(v, "homeassistant/sensor/sketchyard_t/temp/config");
  CHECK(c && c->payload.find("\"expire_after\":660") != std::string::npos);
  CHECK(c && c->payload.find("\"retain\"") == std::string::npos);  // Sensoren haben keinen Befehl
  c = find(v, "homeassistant/sensor/sketchyard_t/batt/config");
  CHECK(c && c->payload.find("\"expire_after\":100") != std::string::npos);
  mq.disconnect();
  ha.disconnected();

  // --- Aufwachen 1: Befehl kam im Schlaf (retained), nichts lokal geändert → übernehmen, Topic löschen ---
  ha.setSkipDiscovery(true);
  connect();
  net.publish(CMD, "ON", true);
  pump();
  CHECK(relayCalls == 1 && relayLast && relay.getCurrentState());
  CHECK(!Peek::local(relay));  // Änderung durch den Befehl selbst ist keine lokale Änderung
  v = sent();
  c = find(v, CMD);
  CHECK(c && c->retain && c->payload.empty());  // retained Befehl gelöscht
  CHECK(countPrefix(v, "homeassistant/") == 0);  // Discovery ausgelassen (liegt am Broker)
  CHECK(!ha.configsSent());                       // ausgelassen ≠ gesendet (Tag bleibt)
  net.publish(CMD, "", false);                    // Echo des Löschens
  pump();
  CHECK(relayCalls == 1);
  ha.synced();
  pump();
  mq.disconnect();
  ha.disconnected();

  // --- Aufwachen 2: Sketch schaltet vor dem Abgleich selbst, retained Befehl ist älter → verwerfen ---
  relayCalls = 0;
  connect();
  relay.setState(false);  // lokale Änderung (z. B. Schutzabschaltung nach dem Aufwachen)
  net.publish(CMD, "ON", true);
  pump();
  CHECK(relayCalls == 0 && !relay.getCurrentState());
  v = sent();
  c = find(v, CMD);
  CHECK(c && c->retain && c->payload.empty());  // trotzdem gelöscht (sonst käme er jedes Mal wieder)
  ha.synced();
  // nach dem Abgleich: live Befehl gilt, auch wenn der Sketch inzwischen wieder geschaltet hat
  relay.setState(false);
  net.publish(CMD, "ON", false);
  pump();
  CHECK(relayCalls == 1 && relayLast && relay.getCurrentState());
  v = sent();
  c = find(v, CMD);
  CHECK(c && c->payload.empty());  // live Befehle lagen ebenfalls retained → löschen

  // --- HA-Neustart während das Gerät wach ist: Discovery trotz Auslassen neu ---
  net.publish("homeassistant/status", "online", false);
  pump(100);
  v = sent();
  CHECK(find(v, "homeassistant/switch/sketchyard_t/relay/config") != nullptr);
  CHECK(ha.configsSent());
  mq.disconnect();
  ha.disconnected();

  // --- Aufwachen 3: Abgleich-Marke zuerst, retained Befehl spät – nichts lokal → übernehmen ---
  relayCalls = 0;
  Peek::freshWake(relay);
  connect();
  CHECK(ha.syncWaiting());
  ha.synced();
  CHECK(!ha.syncWaiting());
  net.publish(CMD, "OFF", true);  // (spät zugestellt, nach dem Abgleich) – nichts lokal → übernehmen
  pump();
  CHECK(relayCalls == 1 && !relayLast);
  mq.disconnect();
  ha.disconnected();

  // --- Aufwachen 4 (A20-K1): Echo der Marke kommt VOR dem retained Befehl (aedes) – lokale Änderung gewinnt trotzdem ---
  relayCalls = 0;
  Peek::freshWake(relay);
  connect();
  relay.setState(true);  // lokale Änderung in diesem Aufwachen
  ha.synced();           // Marke zuerst zurück
  pump();
  net.publish(CMD, "OFF", true);  // retained Befehl aus dem Schlaf kommt erst danach
  pump();
  CHECK(relayCalls == 0 && relay.getCurrentState());
  v = sent();
  c = find(v, CMD);
  CHECK(c && c->retain && c->payload.empty());  // trotzdem gelöscht
  net.publish(CMD, "OFF", false);               // live Befehl im selben Aufwachen gilt weiter
  pump();
  CHECK(relayCalls == 1 && !relay.getCurrentState());
  // Spiegelwert der Bibliothek zählt nicht als lokale Änderung
  HaSwitch mirror("mirror");
  mirror.setCurrentState(false);
  ha.asDevice([&] { mirror.setState(true); });
  CHECK(!Peek::local(mirror));

  // A26b/F1: nach fehlgeschlagenem drain genau einmal neu verbinden – nicht ohne Broker, nicht erzwungen
  CHECK(sy::sleepRetry(false, true, true, false));
  CHECK(!sy::sleepRetry(true, true, true, false));   // Broker hat bestätigt
  CHECK(!sy::sleepRetry(false, false, true, false));  // war nicht verbunden: nichts zu wiederholen
  CHECK(!sy::sleepRetry(false, true, false, false));  // Wachzeit-Grenze: schlafen
  CHECK(!sy::sleepRetry(false, true, true, true));    // schon einmal wiederholt

  // A26b/N3: Discovery-Fortschritt nur nach bestätigtem drain (erzwungener Schlaf mit Fehlschlag: alter Stand)
  {
    const uint32_t fwN = 0x5A5A0000u, oldTag = 0x11110000u;
    uint32_t tag = oldTag, done = 3;
    sy::discCommit(tag, done, false, false, 7, fwN);  // drain fehlgeschlagen, Teilstand 7
    CHECK(tag == oldTag && done == 3);
    sy::discCommit(tag, done, false, true, 9, fwN);   // drain fehlgeschlagen, alles gesendet → nicht „fertig“
    CHECK(tag == oldTag && done == 3);
    sy::discCommit(tag, done, true, false, 7, fwN);   // bestätigt: Teilstand vorwärts
    CHECK(tag == oldTag && done == 7);
    sy::discCommit(tag, done, true, false, 5, fwN);   // nie rückwärts
    CHECK(done == 7);
    sy::discCommit(tag, done, true, true, 9, fwN);    // bestätigt + alles gesendet → Firmware gemerkt
    CHECK(tag == fwN && done == 0);
    // 1.1.1: Befehl „discovery“ nach fertiger Runde: über mehrere Aufwachen fortsetzen
    uint16_t safe = 9;
    sy::discRestart(tag, done, safe);
    CHECK(sy::needDiscovery(sy::Wake::Timer, tag, fwN) && done == 0 && safe == 0);
    sy::discCommit(tag, done, false, false, 2, fwN);  // nichts bestätigt: nächstes Mal von vorn
    CHECK(sy::needDiscovery(sy::Wake::Timer, tag, fwN) && done == 0);
    sy::discCommit(tag, done, true, false, 4, fwN);  // Rest beim nächsten Aufwachen
    CHECK(sy::needDiscovery(sy::Wake::Timer, tag, fwN) && done == 4);
    sy::discCommit(tag, done, true, true, 9, fwN);
    CHECK(!sy::needDiscovery(sy::Wake::Timer, tag, fwN) && done == 0);
    // Ablauf wie in goSleep: erzwungener Schlaf (mayRetry=false), drain fehlgeschlagen → kein Retry, kein Commit
    uint32_t t2 = oldTag, d2 = 0;
    bool drained = false;
    CHECK(!sy::sleepRetry(drained, true, false, false));
    sy::discCommit(t2, d2, drained, true, 9, fwN);
    CHECK(t2 == oldTag && d2 == 0);
    CHECK(sy::needDiscovery(Wake::Timer, t2, fwN));  // nächstes Aufwachen sendet die Discovery erneut
  }

  printf("%d Prüfungen, %d Fehler\n", checks, fails);
  return fails ? 1 : 0;
}
