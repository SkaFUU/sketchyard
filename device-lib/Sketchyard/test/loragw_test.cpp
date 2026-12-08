// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
// Host-Test LoRa-Gateway ohne Funk (sy/loragw.h) mit echtem Gerät (sy/loracore.h): Weiterleiten 1:1,
// via_device in der Discovery, Abo-Filter, Befehl im Downlink (Zähler = Uplink), Replay auch nach
// Neustart des Gateways, Gateway gelöscht/getauscht (neue Downlink-Epoche, keine Nonce doppelt, alte
// Gateway-Epoche gesperrt), neue Epoche, falscher Schlüssel, Paketverlust, offline, Speicherfehler.
//   g++ -std=gnu++17 -Wall -Wextra -I../src loragw_test.cpp -o /tmp/loragw_test && /tmp/loragw_test
#include <stdio.h>
#include <map>
#include <string>
#include <vector>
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

namespace L = sy::lora;
using Core = L::Core<4096>;
using Gw = L::Gateway<4>;

static const char* KEY_T = "000102030405060708090a0b0c0d0e0f";
static const char* KEY_B = "f0e0d0c0b0a090807060504030201000";
static uint8_t kT[16], kB[16];

struct Pub {
  std::string topic, payload;
  bool retain;
};
struct Io : L::GwIo {
  std::vector<Pub> pubs;
  std::vector<std::string> subs;
  std::map<uint32_t, L::UpGuard::State> guards;
  struct Ctr {
    uint32_t epoch, ctr, down;
  };
  std::map<uint32_t, Ctr> ctrs;
  std::map<uint32_t, std::string> subStore;
  bool ok = true;
  uint32_t rng = 0x12345678u;
  uint32_t random32() override {  // xorshift32 – im Test reproduzierbar
    rng ^= rng << 13, rng ^= rng >> 17, rng ^= rng << 5;
    return rng;
  }
  bool publish(const char* t, const uint8_t* p, size_t l, bool r) override {
    pubs.push_back({t, std::string((const char*)p, l), r});
    return true;
  }
  std::vector<std::string> ctlSubs;  // Steuer-Topics des Gateways (A31, ab 0.17.0) getrennt zählen
  bool subscribe(const char* t) override {
    (strncmp(t, "sketchyard/gateway/lora/", 24) ? subs : ctlSubs).push_back(t);
    return true;
  }
  bool saveGuard(uint32_t d, const L::UpGuard::State& s) override {
    if (!ok) return false;
    guards[d] = s;
    return true;
  }
  bool saveCounter(uint32_t d, uint32_t e, uint32_t c, uint32_t down) override {
    if (!ok) return false;
    ctrs[d] = {e, c, down};
    return true;
  }
  bool saveSubs(uint32_t d, const char* b, size_t l) override {
    if (!ok) return false;
    subStore[d] = std::string(b, l);
    return true;
  }
  const Pub* find(const std::string& t) const {
    for (auto it = pubs.rbegin(); it != pubs.rend(); ++it)
      if (it->topic == t) return &*it;
    return nullptr;
  }
};

static const L::GwDevice DEVS[] = {{"tracker", KEY_T, "sketchyard_tracker", "Tracker \"Hof\""}, {"boje", KEY_B, ""}};

static bool saveTrue(uint32_t, void*) { return true; }
struct Msg {
  std::string topic, payload;
};
static std::vector<Msg> got;
static void onMsg(const char* t, const char* p, void*) { got.push_back({t, p}); }

static uint32_t now = 1000;
/** Gerät: alles Wartende als Rahmen. */
static size_t up(Core& c, uint8_t* f) {
  if (!c.stage()) return 0;
  return c.seal(f);
}
static void restoreAll(Gw& g, Io& io) {
  for (size_t i = 0; i < g.count(); i++) {
    uint32_t id = g.id(i);
    auto gi = io.guards.find(id);
    auto ci = io.ctrs.find(id);
    auto si = io.subStore.find(id);
    bool c = ci != io.ctrs.end();
    g.restore(i, gi == io.guards.end() ? nullptr : &gi->second, c ? ci->second.epoch : 0, c ? ci->second.ctr : 0, c ? ci->second.down : 0,
              si == io.subStore.end() ? nullptr : si->second.data(), si == io.subStore.end() ? 0 : si->second.size());
  }
}

int main() {
  L::hexKey(KEY_T, kT);
  L::hexKey(KEY_B, kB);

  // ---------- topicMatch ----------
  CHECK(L::topicMatch("a/+/c/#", "a/b/c/d/e"));
  CHECK(L::topicMatch("a/+/c/#", "a/b/c"));
  CHECK(!L::topicMatch("a/+/c/#", "a/b/x/d"));
  CHECK(L::topicMatch("a/b", "a/b"));
  CHECK(!L::topicMatch("a/b", "a/bc"));
  CHECK(!L::topicMatch("a/+", "a/b/c"));
  CHECK(L::topicMatch("#", "x/y"));
  CHECK(!L::topicMatch("#", "$SYS/x"));

  Io io;
  static Gw gw;
  gw.begin(DEVS, 2, "gateway", "sketchyard_gateway", "homeassistant", &io, false);
  CHECK(gw.count() == 2 && gw.keyOk(0) && gw.keyOk(1));
  CHECK(!strcmp(gw.haId(1), "sketchyard_boje"));
  gw.connected();  // Diagnose-Discovery je Gerät
  const Pub* dz = io.find("homeassistant/sensor/sketchyard_tracker/lgw_rssi/config");
  CHECK(dz && dz->retain && dz->payload.find("\"ids\":[\"sketchyard_tracker\"]") != std::string::npos);
  CHECK(dz && dz->payload.find("\"avty_t\":\"sketchyard/gateway/dev/avail\"") != std::string::npos);
  // eigener Gerätename (JSON-escaped) und via_device = Gateway – sonst legt HA ein namenloses Gerät an
  CHECK(dz && dz->payload.find("\"dev\":{\"ids\":[\"sketchyard_tracker\"],\"name\":\"Tracker \\\"Hof\\\"\",\"via_device\":\"sketchyard_gateway\"}}") != std::string::npos);
  const Pub* db = io.find("homeassistant/sensor/sketchyard_boje/lgw_seen/config");
  CHECK(db != nullptr);
  CHECK(db && db->payload.find("\"dev\":{\"ids\":[\"sketchyard_boje\"],\"name\":\"boje\",\"via_device\":\"sketchyard_gateway\"}}") != std::string::npos);
  io.pubs.clear();
  {  // ohne Gateway-Kennung: kein leeres via_device
    Io io2;
    static Gw g2;
    g2.begin(DEVS, 1, "gateway", "", "homeassistant", &io2, false);
    g2.connected();
    const Pub* p = io2.find("homeassistant/sensor/sketchyard_tracker/lgw_rssi/config");
    CHECK(p && p->payload.find("via_device") == std::string::npos && p->payload.find("\"name\":\"Tracker") != std::string::npos);
  }

  // ---------- Gerät verbindet: HELLO, Abos, Discovery (Fragmente), Werte ----------
  static Core dev;
  dev.begin("tracker", "homeassistant", kT);
  dev.setCounters(0xABCD0001u, 1, 0, saveTrue, saveTrue, nullptr);
  dev.hello("0.9.0", "1.2.3", now);
  dev.subscribe("sketchyard/tracker/dev/cmd", now);
  dev.subscribe("sketchyard/tracker/ha/+/c/#", now);
  dev.subscribe("homeassistant/status", now);
  dev.subscribe("sketchyard/tracker/ha/+/s/#", now);
  std::string disc = "{\"name\":\"Speed\",\"uniq_id\":\"tracker_speed\",\"stat_t\":\"sketchyard/tracker/ha/speed/state\",\"device\":{\"identifiers\":[\"sketchyard_tracker\"],\"name\":\"Tracker\"";
  while (disc.size() < 700) disc += ",\"x\":\"0123456789\"";
  disc += "}}";
  dev.publish("homeassistant/sensor/sketchyard_tracker/speed/config", (const uint8_t*)disc.data(), disc.size(), true, now);
  dev.publish("sketchyard/tracker/ha/speed/state", (const uint8_t*)"12.5", 4, false, now);
  dev.publish("sketchyard/tracker/dev/avail", (const uint8_t*)"online", 6, true, now);
  uint8_t f[L::MAX_FRAME], dn[L::MAX_FRAME];
  std::vector<std::vector<uint8_t>> sent;
  int frames = 0, first = 1;
  while (size_t n = up(dev, f)) {
    sent.emplace_back(f, f + n);
    Gw::Rx r = gw.receive(f, n, -80, 7.5f, now);
    CHECK(r == (first ? Gw::RX_NEW_EPOCH : Gw::RX_OK));
    first = 0;
    frames++;
  }
  CHECK(frames >= 4);
  const Pub* cfg = io.find("homeassistant/sensor/sketchyard_tracker/speed/config");
  CHECK(cfg && cfg->retain);
  CHECK(cfg && cfg->payload.find("\"device\":{\"via_device\":\"sketchyard_gateway\",\"identifiers\":[\"sketchyard_tracker\"]") != std::string::npos);
  CHECK(cfg && cfg->payload.size() == disc.size() + strlen("\"via_device\":\"sketchyard_gateway\","));
  const Pub* st = io.find("sketchyard/tracker/ha/speed/state");
  CHECK(st && st->payload == "12.5" && !st->retain);
  const Pub* av = io.find("sketchyard/tracker/dev/avail");
  CHECK(av && av->payload == "online" && av->retain);
  CHECK(gw.online(0));
  // Abos: Befehle und cmd ja, HA-Status und Wiederherstellen nein
  size_t sl;
  const char* s = gw.subs(0, sl);
  std::string subs(s, sl);
  CHECK(subs.find("sketchyard/tracker/dev/cmd") != std::string::npos);
  CHECK(subs.find("sketchyard/tracker/ha/+/c/#") != std::string::npos);
  CHECK(subs.find("homeassistant/status") == std::string::npos);
  CHECK(subs.find("/s/#") == std::string::npos);
  CHECK(io.subs.size() == 2);
  CHECK(io.subStore.count(gw.id(0)) && io.subStore[gw.id(0)] == subs);
  const Pub* stat = io.find("sketchyard/gateway/lora/tracker");
  CHECK(stat && stat->payload.find("\"rssi\":-80") != std::string::npos && stat->payload.find("\"loss\":0.0") != std::string::npos);
  // Kennung bleibt die aus der App
  CHECK(!strcmp(gw.haId(0), "sketchyard_tracker"));
  // nichts wartet → neues Gerät bekommt trotzdem eine Antwort: nur die Bestätigung (ACK)
  CHECK(gw.stageReply() == L::HDR + L::ACK_DOWN + L::TAG);
  {
    size_t al = gw.sealReply(dn);
    gw.replyDone(true);
    CHECK(dev.unconfirmed() && !dev.gwAck());
    CHECK(dev.receive(dn, al, onMsg, nullptr) == Core::RX_OK && !dev.unconfirmed() && dev.gwAck());
  }

  // ---------- Befehl aus HA → Downlink im Fenster des nächsten Uplinks ----------
  CHECK(!gw.message("homeassistant/status", "online"));
  CHECK(!gw.message("sketchyard/other/ha/x/c/set", "ON"));
  CHECK(gw.message("sketchyard/tracker/ha/licht/c/set", "OFF"));
  CHECK(gw.message("sketchyard/tracker/ha/licht/c/set", "ON"));  // ersetzt
  CHECK(gw.message("sketchyard/tracker/dev/cmd", "discovery"));
  CHECK(gw.pending(0) == 2);
  std::string big(200, 'x');
  gw.message("sketchyard/tracker/ha/text/c/set", big.c_str());  // passt in keinen Rahmen (PP)
  CHECK(gw.pending(0) == 2 && gw.dropped() == 1);
  CHECK(gw.stageReply() == 0);  // ohne Uplink keine Antwort
  dev.publish("sketchyard/tracker/ha/speed/state", (const uint8_t*)"13", 2, false, now);
  size_t n = up(dev, f);
  uint32_t upCtr = L::get32(f + 9);
  std::vector<uint8_t> upRec(f, f + n);  // Mitschnitt für „Gateway gelöscht“
  CHECK(gw.receive(f, n, -81, 7.0f, now) == Gw::RX_OK);
  size_t fl = gw.stageReply();
  CHECK(fl > 0);
  size_t dl = gw.sealReply(dn);
  CHECK(dl == fl && gw.pending(0) == 2);  // erst nach dem Senden ausgetragen
  gw.replyDone(true);
  CHECK(gw.pending(0) == 2 && gw.downlinks(0) == 2);  // neues Gerät: erst das ACK des nächsten Uplinks trägt aus
  uint32_t d1 = gw.downEpoch(0);  // Downlink-Epoche des Gateways (Zufall), gespeichert vor der Antwort
  CHECK(d1 && d1 != 0xABCD0001u && io.ctrs[gw.id(0)].down == d1);
  CHECK(L::get32(dn + 9) == upCtr && (dn[0] & 1) == L::Down && L::get32(dn + 5) == d1);
  got.clear();
  CHECK(dev.receive(dn, dl, onMsg, nullptr) == Core::RX_OK);
  CHECK(got.size() == 2);
  CHECK(got.size() == 2 && got[0].topic == "sketchyard/tracker/ha/licht/c/set" && got[0].payload == "ON");
  CHECK(got.size() == 2 && got[1].topic == "sketchyard/tracker/dev/cmd" && got[1].payload == "discovery");
  CHECK(dev.receive(dn, dl, onMsg, nullptr) == Core::RX_REPLAY);  // derselbe Downlink nochmal
  {  // nächster Uplink meldet den Downlink-Zähler → Befehle ausgetragen
    uint8_t f2[L::MAX_FRAME];
    dev.publish("sketchyard/tracker/ha/speed/state", (const uint8_t*)"14", 2, false, now);
    size_t n2 = up(dev, f2);
    CHECK(gw.receive(f2, n2, -81, 7.0f, now) == Gw::RX_OK && gw.pending(0) == 0);
    CHECK(gw.stageReply() == L::HDR + L::ACK_DOWN + L::TAG);
    size_t al = gw.sealReply(dn);
    gw.replyDone(true);
    CHECK(dev.receive(dn, al, onMsg, nullptr) == Core::RX_OK && !dev.unconfirmed());
  }

  // ---------- Replay eines Uplinks ----------
  io.pubs.clear();
  CHECK(gw.receive(sent[0].data(), sent[0].size(), -80, 7.0f, now) == Gw::RX_REPLAY);
  CHECK(io.pubs.empty() && gw.stageReply() == 0);
  CHECK(gw.receive(f, n, -80, 7.0f, now) == Gw::RX_REPLAY);

  // ---------- Gateway gelöscht/getauscht: keine Nonce doppelt ----------
  {
    static Io ioX;
    ioX.rng = 0x0BADF00Du;
    static Gw gwX;  // leerer Flash: kein restore
    gwX.begin(DEVS, 2, "gateway", "sketchyard_gateway", "homeassistant", &ioX, false);
    // Mitschnitte gehen einmal durch (dokumentierte Grenze) – auch der schon beantwortete Uplink
    for (size_t i = 0; i < sent.size(); i++) CHECK(gwX.receive(sent[i].data(), sent[i].size(), -80, 7.0f, now) == (i ? Gw::RX_OK : Gw::RX_NEW_EPOCH));
    CHECK(gwX.receive(upRec.data(), upRec.size(), -80, 7.0f, now) == Gw::RX_OK);
    CHECK(gwX.message("sketchyard/tracker/ha/licht/c/set", "OFF"));
    CHECK(gwX.stageReply() > 0);
    uint8_t dx[L::MAX_FRAME];
    size_t xl = gwX.sealReply(dx);
    uint32_t d2 = gwX.downEpoch(0);
    // derselbe beantwortete Uplink-Zähler, aber andere Gateway-Epoche → andere Nonce
    CHECK(xl > 0 && L::get32(dx + 9) == upCtr && L::get32(dx + 5) == d2 && d2 && d2 != d1);
    uint8_t n1[13], n2[13];
    L::nonce(n1, L::get32(dn + 1), L::get32(dn + 5), L::get32(dn + 9), L::Down);
    L::nonce(n2, L::get32(dx + 1), L::get32(dx + 5), L::get32(dx + 9), L::Down);
    CHECK(memcmp(n1, n2, 13) != 0);
    got.clear();
    CHECK(dev.receive(dx, xl, onMsg, nullptr) == Core::RX_REPLAY && got.empty());  // Gerät: Zähler schon beantwortet
    // echter neuer Uplink über das neue Gateway → Antwort mit neuer Gateway-Epoche angenommen
    dev.publish("sketchyard/tracker/ha/speed/state", (const uint8_t*)"5", 1, false, now);
    n = up(dev, f);
    CHECK(gwX.receive(f, n, -80, 7.0f, now) == Gw::RX_OK);
    gwX.message("sketchyard/tracker/ha/licht/c/set", "ON");
    CHECK(gwX.stageReply() > 0);
    xl = gwX.sealReply(dx);
    got.clear();
    CHECK(dev.receive(dx, xl, onMsg, nullptr) == Core::RX_OK && got.size() == 1);
    // altes Gateway (Mitschnitt bzw. noch eingeschaltet) mit seiner früheren Epoche → gesperrt
    dev.publish("sketchyard/tracker/ha/speed/state", (const uint8_t*)"6", 1, false, now);
    n = up(dev, f);
    CHECK(gw.receive(f, n, -80, 7.0f, now) == Gw::RX_OK);
    gw.message("sketchyard/tracker/ha/licht/c/set", "OFF");
    CHECK(gw.stageReply() > 0);
    size_t ol = gw.sealReply(dn);
    CHECK(L::get32(dn + 5) == d1);
    got.clear();
    CHECK(dev.receive(dn, ol, onMsg, nullptr) == Core::RX_REPLAY && got.empty());
    // Downlink für einen Zähler, den das Gerät noch nie gesendet hat → verworfen
    uint8_t pl[8] = {L::PUB, 3, 0, 'x', 0};
    size_t fl2 = L::sealDown(kT, dev.id(), d2, 0xABCD0001u, dev.upCounter() + 5, pl, 5, dx);
    CHECK(dev.receive(dx, fl2, onMsg, nullptr) == Core::RX_REPLAY);
    // Uplink-Rahmen (Richtung) → nicht für das Gerät
    CHECK(dev.receive(upRec.data(), upRec.size(), onMsg, nullptr) == Core::RX_FOREIGN);
  }

  // ---------- Falscher Schlüssel, fremdes Gerät, Downlink-Richtung ----------
  static Core bad;
  bad.begin("tracker", "homeassistant", kB);  // Name stimmt, Schlüssel nicht
  bad.setCounters(0xABCD0001u, 500, 0, saveTrue, saveTrue, nullptr);
  bad.publish("sketchyard/tracker/ha/speed/state", (const uint8_t*)"99", 2, false, now);
  n = up(bad, f);
  uint32_t rej = gw.rejected(0);
  CHECK(gw.receive(f, n, -80, 7.0f, now) == Gw::RX_BAD && gw.rejected(0) == rej + 1);
  static Core stranger;
  stranger.begin("fremd", "homeassistant", kT);
  stranger.setCounters(1, 1, 0, saveTrue, saveTrue, nullptr);
  stranger.publish("x", (const uint8_t*)"1", 1, false, now);
  n = up(stranger, f);
  CHECK(gw.receive(f, n, -80, 7.0f, now) == Gw::RX_UNKNOWN);
  CHECK(gw.receive(dn, dl, -80, 7.0f, now) == Gw::RX_FOREIGN);

  // ---------- Paketverlust ----------
  uint32_t lost0 = gw.lost(0);
  for (int i = 0; i < 3; i++) {
    dev.publish("sketchyard/tracker/ha/speed/state", (const uint8_t*)"1", 1, false, now);
    up(dev, f);  // geht verloren
  }
  dev.publish("sketchyard/tracker/ha/speed/state", (const uint8_t*)"2", 1, false, now);
  n = up(dev, f);
  CHECK(gw.receive(f, n, -90, 1.0f, now) == Gw::RX_OK && gw.lost(0) == lost0 + 3);
  stat = io.find("sketchyard/gateway/lora/tracker");
  CHECK(stat && stat->payload.find("\"loss\":0.0") == std::string::npos);

  // ---------- Speichern geht nicht → weiterleiten ja, antworten nein ----------
  gw.message("sketchyard/tracker/ha/licht/c/set", "OFF");
  io.ok = false;
  dev.publish("sketchyard/tracker/ha/speed/state", (const uint8_t*)"3", 1, false, now);
  n = up(dev, f);
  uint32_t lostCtr = L::get32(f + 9);
  CHECK(gw.receive(f, n, -90, 1.0f, now) == Gw::RX_OK && gw.saveErrors() == 1);
  CHECK(gw.stageReply() == 0 && gw.pending(0) == 1);
  io.ok = true;

  // ---------- Neustart des Gateways: Zustand aus dem Flash ----------
  static Gw gw2;
  Io& io2 = io;
  gw2.begin(DEVS, 2, "gateway", "sketchyard_gateway", "homeassistant", &io2, false);
  restoreAll(gw2, io2);
  CHECK(gw2.guard(0).epoch() == 0xABCD0001u);
  CHECK(gw2.downEpoch(0) == d1);  // Neustart ohne Löschen: Downlink-Epoche bleibt
  CHECK(gw2.guard(0).last() == lostCtr - 1);  // der nicht gespeicherte Zähler fehlt (strenger nie lockerer)
  for (auto& fr : sent) CHECK(gw2.receive(fr.data(), fr.size(), -80, 7.0f, now) == Gw::RX_REPLAY);
  io.subs.clear();
  gw2.connected();
  CHECK(io.subs.size() == 2);  // Abos überleben den Neustart (Gerät meldet sie nicht neu)
  dev.publish("sketchyard/tracker/ha/speed/state", (const uint8_t*)"4", 1, false, now);
  n = up(dev, f);
  CHECK(gw2.receive(f, n, -80, 7.0f, now) == Gw::RX_OK);
  // nicht gespeicherter Zähler aus der Epoche vor der Fehlerstelle: wird nach Neustart nicht doppelt beantwortet,
  // weil damals keine Antwort ging (saved=false) – Nonce bleibt eindeutig

  // ---------- Flash des Geräts gelöscht: neue Epoche, alte Mitschnitte verworfen ----------
  static Core dev2;
  dev2.begin("tracker", "homeassistant", kT);
  dev2.setCounters(0x77770001u, 1, 0, saveTrue, saveTrue, nullptr);
  dev2.hello("0.9.0", "1.2.4", now);
  dev2.subscribe("sketchyard/tracker/dev/cmd", now);
  n = up(dev2, f);
  uint32_t r0 = gw2.restarts(0), l0 = gw2.lost(0);
  CHECK(gw2.receive(f, n, -80, 7.0f, now) == Gw::RX_NEW_EPOCH && gw2.restarts(0) == r0 + 1 && gw2.lost(0) == l0);
  // neue Geräte-Epoche → neue Downlink-Epoche (Zähler beginnt wieder bei 1), gespeichert
  CHECK(gw2.downEpoch(0) && gw2.downEpoch(0) != d1 && io.ctrs[gw2.id(0)].down == gw2.downEpoch(0));
  {
    // Downlink für die frühere Geräte-Epoche (über die AAD gebunden) → falscher Tag; für die aktuelle → ok
    uint8_t pl[8] = {L::PUB, 3, 0, 'x', 0}, dx[L::MAX_FRAME];
    size_t xl = L::sealDown(kT, dev2.id(), 0x1234u, 0xABCD0001u, 1, pl, 5, dx);
    CHECK(dev2.receive(dx, xl, onMsg, nullptr) == Core::RX_BAD);
    xl = L::sealDown(kT, dev2.id(), 0x1234u, 0x77770001u, 1, pl, 5, dx);
    CHECK(dev2.receive(dx, xl, onMsg, nullptr) == Core::RX_OK);
  }
  s = gw2.subs(0, sl);
  CHECK(std::string(s, sl) == std::string("sketchyard/tracker/dev/cmd") + '\0');  // HELLO setzt die Abos neu
  CHECK(gw2.receive(sent[1].data(), sent[1].size(), -80, 7.0f, now) == Gw::RX_OLD_EPOCH);
  // gespeicherter Zähler der alten Epoche gilt nicht für die neue
  static Gw gw3;
  gw3.begin(DEVS, 2, "gateway", "sketchyard_gateway", "homeassistant", &io, false);
  restoreAll(gw3, io);
  CHECK(gw3.guard(0).epoch() == 0x77770001u && gw3.guard(0).last() == 1);
  dev2.publish("x/y", (const uint8_t*)"1", 1, false, now);
  n = up(dev2, f);
  CHECK(gw3.receive(f, n, -80, 7.0f, now) == Gw::RX_OK);
  CHECK(gw3.receive(sent[2].data(), sent[2].size(), -80, 7.0f, now) == Gw::RX_OLD_EPOCH);
  // Restore mit Zähler einer anderen Epoche: ignoriert
  static Gw gw4;
  gw4.begin(DEVS, 2, "gateway", "sketchyard_gateway", "homeassistant", &io, false);
  L::UpGuard::State gs = io.guards[gw4.id(0)];
  gw4.restore(0, &gs, 0xABCD0001u, 9999, 0x5555u, nullptr, 0);
  CHECK(gw4.guard(0).last() == 1 && gw4.downEpoch(0) == 0);
  {  // gespeicherte Abos einer älteren Version mit fremden Topics: beim Laden aussortiert
    std::string old = std::string("#") + '\0' + "sketchyard/boje/ha/+/c/#" + '\0' + "sketchyard/tracker/dev/cmd" + '\0' + "sketchyard/time" + '\0';
    gw4.restore(0, &gs, 0, 0, 0, old.data(), old.size());
    s = gw4.subs(0, sl);
    CHECK(std::string(s, sl) == std::string("sketchyard/tracker/dev/cmd") + '\0' + "sketchyard/time" + '\0');
  }

  // ---------- offline / online ----------
  io.pubs.clear();
  gw3.loop(now + 1000, 1800000UL);
  CHECK(io.find("sketchyard/tracker/dev/avail") == nullptr);
  gw3.loop(now + 1800002UL, 1800000UL);
  av = io.find("sketchyard/tracker/dev/avail");
  CHECK(av && av->payload == "offline" && av->retain && !gw3.online(0));
  dev2.publish("x/y", (const uint8_t*)"2", 1, false, now);
  n = up(dev2, f);
  CHECK(gw3.receive(f, n, -80, 7.0f, now + 1800003UL) == Gw::RX_OK);
  av = io.find("sketchyard/tracker/dev/avail");
  CHECK(av && av->payload == "online" && gw3.online(0));
  // Hardware-Befund: Uplink bei geradem now, loop im selben Durchlauf (oder mit etwas älterem now) → bleibt online
  dev2.publish("x/y", (const uint8_t*)"3", 1, false, now);
  n = up(dev2, f);
  CHECK(gw3.receive(f, n, -80, 7.0f, now + 1800010UL) == Gw::RX_OK);
  io.pubs.clear();
  gw3.loop(now + 1800010UL, 1800000UL);
  gw3.loop(now + 1800005UL, 1800000UL);
  CHECK(io.find("sketchyard/tracker/dev/avail") == nullptr && gw3.online(0));

  // ---------- zweites Gerät ohne HA-Kennung in der Liste ----------
  static Core boje;
  boje.begin("boje", "homeassistant", kB);
  boje.setCounters(42, 1, 0, saveTrue, saveTrue, nullptr);
  boje.publish("sketchyard/boje/ha/t/state", (const uint8_t*)"7", 1, false, now);
  n = up(boje, f);
  CHECK(gw3.receive(f, n, -100, -3.5f, now) == Gw::RX_NEW_EPOCH && gw3.restarts(1) == 0);
  CHECK(io.find("sketchyard/boje/ha/t/state") != nullptr);

  // ---------- Downlink nur mit Antwort ohne Kreuzung der Geräte ----------
  gw3.message("sketchyard/tracker/dev/cmd", "restart");
  CHECK(gw3.stageReply() == L::HDR + L::ACK_DOWN + L::TAG);  // letzter Uplink war die Boje: nur ihr ACK, Befehl gehört dem Tracker
  gw3.skipReply();
  dev2.publish("x/y", (const uint8_t*)"3", 1, false, now);
  n = up(dev2, f);
  gw3.receive(f, n, -80, 7.0f, now);
  CHECK(gw3.stageReply() > 0);
  gw3.skipReply();  // Sendezeit aufgebraucht → wartet
  CHECK(gw3.pending(0) == 1 && gw3.skipped() == 2);

  // ---------- S1: nur eigene Topics und die eigene Discovery (haId aus der App) ----------
  {
    auto pub = [&](const char* t, const std::string& p) { dev2.publish(t, (const uint8_t*)p.data(), p.size(), true, now); };
    auto flush = [&]() {
      while (size_t m = up(dev2, f)) CHECK(gw3.receive(f, m, -80, 7.0f, now) == Gw::RX_OK);
    };
    const std::string ownDev = "\"dev\":{\"ids\":[\"sketchyard_tracker\"]}";
    io.pubs.clear();
    io.subs.clear();
    uint32_t rj = gw3.rejected(0);
    // Angriffe mit gültigem Schlüssel des Trackers
    pub("sketchyard/boje/ha/relais/c/set", "ON");                                                                                    // fremdes Gerät schalten
    pub("homeassistant/switch/sketchyard_boje/relais/config", "{\"name\":\"x\",\"dev\":{\"ids\":[\"sketchyard_boje\"]}}");               // fremde Discovery überschreiben
    pub("homeassistant/switch/sketchyard_tracker/a/config", "{\"~\":\"sketchyard/boje/ha/relais\",\"cmd_t\":\"~/c/set\"," + ownDev + "}");  // eigene Discovery, fremde Topics
    pub("homeassistant/switch/sketchyard_tracker/b/config", "{\"cmd_t\":\"zigbee2mqtt/lampe/set\"," + ownDev + "}");
    pub("homeassistant/switch/sketchyard_tracker/c/config", "{\"name\":\"x\",\"dev\":{\"ids\":[\"sketchyard_boje\"]}}");                 // fremde Kennung
    pub("homeassistant/switch/sketchyard_tracker/d/config", "{\"dev\":{\"ids\":[\"sketchyard_tracker\",\"sketchyard_boje\"]}}");
    pub("homeassistant/switch/sketchyard_tracker/e/config", "{" + ownDev + ",\"dev\" : { \"ids\" : [ \"sketchyard_boje\" ] }}");      // doppelter Schlüssel, Leerzeichen
    pub("homeassistant/switch/sketchyard_tracker/f/config", "{\"dev\":{\"ids\":[\"sketchyard_tracker\"],\"cns\":[[\"mac\",\"00:11\"]]}}");  // Geräte zusammenlegen
    pub("homeassistant/switch/sketchyard_tracker/g/config", "{\"dev\":{\"\\u0069ds\":[\"sketchyard_boje\"]}}");                          // Escape im Schlüssel
    pub("homeassistant/switch/sketchyard_tracker/h/config", "{\"name\":\"ohne Gerät\"}");
    pub("homeassistant/status", "online");
    pub("sketchyard/tracker/ha/+/c/set", "ON");  // Wildcard im Topic
    pub("zigbee2mqtt/lampe/set", "ON");
    pub("homeassistant/switch/sketchyard_tracker_x/i/config", "{\"dev\":{\"ids\":[\"sketchyard_tracker_x\"]}}");  // andere Kennung im Topic
    const uint32_t attacks = 14;
    // erlaubt
    pub("sketchyard/tracker/ha/relais/s/state", "ON");
    pub("homeassistant/switch/sketchyard_tracker/relais/config",
        "{\"~\":\"sketchyard/tracker/ha/relais\",\"name\":\"Relais \\\"A\\\"\",\"cmd_t\":\"~/c/set\",\"stat_t\":\"~/s/state\",\"avty_t\":\"sketchyard/tracker/dev/avail\","
        "\"availability\":[{\"topic\":\"~/s/avail\"}],\"dev\":{\"identifiers\" : [ \"sketchyard_tracker\" ],\"name\":\"Tracker\"}}");
    pub("homeassistant/switch/sketchyard_tracker/alt/config", "");  // Entität entfernen
    pub("homeassistant/sensor/sketchyard_tracker/config", "{\"dev\":{\"ids\":\"sketchyard_tracker\"}}");  // ohne Objekt-Teil, Kennung als Text
    flush();
    CHECK(gw3.rejected(0) == rj + attacks);
    pub("homeassistant/switch/sketchyard_boje/relais/config", "");  // fremde Discovery löschen (eigener Rahmen: gleiches Topic ersetzt im Gerät)
    flush();
    CHECK(gw3.rejected(0) == rj + attacks + 1);
    CHECK(io.find("sketchyard/boje/ha/relais/c/set") == nullptr);
    CHECK(io.find("homeassistant/switch/sketchyard_boje/relais/config") == nullptr);
    for (char c = 'a'; c <= 'h'; c++) CHECK(io.find(std::string("homeassistant/switch/sketchyard_tracker/") + c + "/config") == nullptr);
    CHECK(io.find("homeassistant/status") == nullptr && io.find("zigbee2mqtt/lampe/set") == nullptr);
    CHECK(io.find("sketchyard/tracker/ha/+/c/set") == nullptr);
    CHECK(io.find("sketchyard/tracker/ha/relais/s/state") != nullptr);
    const Pub* rc = io.find("homeassistant/switch/sketchyard_tracker/relais/config");
    CHECK(rc && rc->payload.find("\"via_device\":\"sketchyard_gateway\"") != std::string::npos);
    const Pub* rm = io.find("homeassistant/switch/sketchyard_tracker/alt/config");
    CHECK(rm && rm->payload.empty() && rm->retain);
    CHECK(io.find("homeassistant/sensor/sketchyard_tracker/config") != nullptr);
    CHECK(!strcmp(gw3.haId(0), "sketchyard_tracker"));  // Kennung nie aus dem Funk übernommen
    // Abos: nur eigener Bereich und die Uhrzeit
    rj = gw3.rejected(0);
    dev2.subscribe("#", now);
    dev2.subscribe("+/+/+", now);
    dev2.subscribe("sketchyard/boje/ha/+/c/#", now);
    dev2.subscribe("homeassistant/+/+/+/config", now);
    dev2.subscribe("sketchyard/+/dev/cmd", now);
    dev2.subscribe("sketchyard/trackerx/dev/cmd", now);
    dev2.subscribe("sketchyard/tracker/ha/+/c/#", now);
    dev2.subscribe("sketchyard/time", now);
    flush();
    CHECK(gw3.rejected(0) == rj + 6);
    CHECK(io.subs.size() == 2 && io.subs[0] == "sketchyard/tracker/ha/+/c/#" && io.subs[1] == "sketchyard/time");
    CHECK(!gw3.message("sketchyard/boje/ha/relais/c/set", "ON") && !gw3.message("homeassistant/switch/x/config", "{}"));
    CHECK(gw3.message("sketchyard/time", "1733400000"));
    // Diagnose zählt die verworfenen
    gw3.loop(now, 1800000UL);
    const Pub* sd = io.find("sketchyard/gateway/lora/tracker");
    CHECK(sd && sd->payload.find("\"rejected\":") != std::string::npos);
  }

  // ---------- G1: Befehl geht nicht verloren (zu spät, Sendefehler), neuester Wert gewinnt ----------
  {
    size_t p0 = gw3.pending(0);
    CHECK(p0 >= 1);  // „restart“ aus dem Abschnitt davor wartet noch
    uint32_t dn0 = gw3.downlinks(0), fl0 = gw3.failed();
    dev2.publish("sketchyard/tracker/ha/speed/state", (const uint8_t*)"1", 1, false, now);
    n = up(dev2, f);
    CHECK(gw3.receive(f, n, -80, 7.0f, now) == Gw::RX_OK);
    CHECK(gw3.stageReply() > 0 && gw3.sealReply(dn) > 0);
    gw3.replyDone(false);  // Fenster des Geräts schon zu
    CHECK(gw3.pending(0) == p0 && gw3.downlinks(0) == dn0 && gw3.failed() == fl0 + 1);
    io.pubs.clear();
    gw3.loop(now, 1800000UL);  // Diagnose „Befehl wartet“
    const Pub* w = io.find("sketchyard/gateway/lora/tracker");
    CHECK(w && w->payload.find("\"waiting\":" + std::to_string(p0)) != std::string::npos);
    // nächstes Fenster: gesendet, aber während des Sendens kommt ein neuerer Wert für „licht“
    gw3.message("sketchyard/tracker/ha/licht/c/set", "OFF");
    dev2.publish("sketchyard/tracker/ha/speed/state", (const uint8_t*)"2", 1, false, now);
    n = up(dev2, f);
    CHECK(gw3.receive(f, n, -80, 7.0f, now) == Gw::RX_OK);
    CHECK(gw3.stageReply() > 0);
    size_t m = gw3.sealReply(dn);
    gw3.message("sketchyard/tracker/ha/licht/c/set", "ON");
    gw3.replyDone(true);
    CHECK(gw3.pending(0) == p0 + 1 && gw3.downlinks(0) == dn0 + 1);  // gesendete warten aufs ACK, „ON“ ist neu
    got.clear();
    CHECK(dev2.receive(dn, m, onMsg, nullptr) == Core::RX_OK);
    CHECK(!got.empty() && got.back().topic == "sketchyard/tracker/ha/licht/c/set" && got.back().payload == "OFF");
    dev2.publish("sketchyard/tracker/ha/speed/state", (const uint8_t*)"3", 1, false, now);
    n = up(dev2, f);
    CHECK(gw3.receive(f, n, -80, 7.0f, now) == Gw::RX_OK);
    CHECK(gw3.pending(0) == 1);  // ACK trägt die zugestellten aus, „ON“ wartet
    CHECK(gw3.stageReply() > 0);
    m = gw3.sealReply(dn);
    gw3.replyDone(true);
    got.clear();
    CHECK(dev2.receive(dn, m, onMsg, nullptr) == Core::RX_OK && got.size() == 1 && got[0].payload == "ON");
    dev2.publish("sketchyard/tracker/ha/speed/state", (const uint8_t*)"3", 1, false, now);
    n = up(dev2, f);
    CHECK(gw3.receive(f, n, -80, 7.0f, now) == Gw::RX_OK);
    CHECK(gw3.pending(0) == 0);
    m = gw3.stageReply() ? gw3.sealReply(dn) : 0;
    gw3.replyDone(true);
    CHECK(m && dev2.receive(dn, m, onMsg, nullptr) == Core::RX_OK);
    io.pubs.clear();
    gw3.loop(now, 1800000UL);
    w = io.find("sketchyard/gateway/lora/tracker");
    CHECK(w && w->payload.find("\"waiting\":0") != std::string::npos);
  }
  {  // Nachtrag: sketchyard/time nur lesen, "t" (availability) im eigenen Bereich
    uint32_t rj = gw3.rejected(0);
    io.pubs.clear();
    dev2.publish("sketchyard/time", (const uint8_t*)"1", 1, true, now);
    std::string avty = "{\"avty\":[{\"t\":\"sketchyard/boje/dev/avail\"}],\"dev\":{\"ids\":[\"sketchyard_tracker\"]}}";
    dev2.publish("homeassistant/binary_sensor/sketchyard_tracker/av/config", (const uint8_t*)avty.data(), avty.size(), true, now);
    while (size_t m = up(dev2, f)) CHECK(gw3.receive(f, m, -80, 7.0f, now) == Gw::RX_OK);
    CHECK(gw3.rejected(0) == rj + 2);
    CHECK(io.find("sketchyard/time") == nullptr && io.find("homeassistant/binary_sensor/sketchyard_tracker/av/config") == nullptr);
  }
  {  // Nachtrag: Tx-Timeout → Wiederholung → Button (Ereignis) genau einmal ausgeführt
    uint32_t dup0 = dev2.duplicates();
    CHECK(gw3.message("sketchyard/tracker/ha/tor/c/press", "PRESS"));
    int presses = 0;
    for (int round = 0; round < 2; round++) {
      dev2.publish("sketchyard/tracker/ha/speed/state", round ? (const uint8_t*)"5" : (const uint8_t*)"4", 1, false, now);
      n = up(dev2, f);
      CHECK(gw3.receive(f, n, -80, 7.0f, now) == Gw::RX_OK);
      CHECK(gw3.stageReply() > 0);
      size_t m = gw3.sealReply(dn);
      got.clear();
      CHECK(dev2.receive(dn, m, onMsg, nullptr) == Core::RX_OK);  // Rahmen kam an (auch beim ersten Mal)
      for (auto& g : got) presses += g.topic == "sketchyard/tracker/ha/tor/c/press";
      gw3.replyDone(round == 1);  // erstes Mal: Funkchip meldet nicht „fertig“ → Gateway wiederholt
      CHECK(gw3.pending(0) == 1);  // nicht gesendet bzw. gesendet, aber noch ohne ACK
    }
    CHECK(presses == 1 && dev2.duplicates() == dup0 + 1);
    // neuer Druck = neue Nummer → wird wieder ausgeführt
    CHECK(gw3.message("sketchyard/tracker/ha/tor/c/press", "PRESS"));
    dev2.publish("sketchyard/tracker/ha/speed/state", (const uint8_t*)"6", 1, false, now);
    n = up(dev2, f);
    CHECK(gw3.receive(f, n, -80, 7.0f, now) == Gw::RX_OK);
    CHECK(gw3.stageReply() > 0);
    size_t m = gw3.sealReply(dn);
    gw3.replyDone(true);
    got.clear();
    CHECK(dev2.receive(dn, m, onMsg, nullptr) == Core::RX_OK && got.size() == 1 && got[0].payload == "PRESS");
  }
  {  // Diagnose-Entität „Befehl wartet“
    io.pubs.clear();
    gw3.connected();
    const Pub* we = io.find("homeassistant/sensor/sketchyard_tracker/lgw_waiting/config");
    CHECK(we && we->payload.find("value_json.waiting") != std::string::npos);
  }

  printf("%d Prüfungen, %d Fehler\n", checks, fails);
  return fails ? 1 : 0;
}
