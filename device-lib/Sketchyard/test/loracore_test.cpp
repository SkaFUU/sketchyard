// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
// Host-Test LoRa-Gerät ohne Funk (sy/loracore.h): Warteschlange, Zusammenfassen, Fragmente, Zähler über
// Neustart, Downlink mit falschem Schlüssel, Replay (auch nach Neustart), fremde Rahmen.
//   g++ -std=gnu++17 -Wall -Wextra -I../src loracore_test.cpp -o /tmp/loracore_test && /tmp/loracore_test
#include <stdio.h>
#include <algorithm>
#include <string>
#include <vector>
#include "sy/loracore.h"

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
using Core = L::Core<3072>;

static uint8_t KEY[16], OTHER[16];
static const uint32_t EP = 0x5EED0001u;
static uint32_t flashUp = 0, flashDown = 0, saves = 0;
static bool flashOk = true;
static bool saveUp(uint32_t v, void*) {
  if (!flashOk) return false;
  flashUp = v, saves++;
  return true;
}
static bool saveDown(uint32_t v, void*) {
  flashDown = v;
  return true;
}

struct Msg {
  std::string topic, payload;
};
static std::vector<Msg> got;
static void onMsg(const char* t, const char* p, void*) { got.push_back({t, p}); }

/** Gateway-Seite: Rahmen öffnen, Datensätze lesen, Fragmente zusammensetzen, Topics herstellen. */
struct Gw {
  L::UpGuard guard;
  L::Reassembly<8192> ra;
  std::vector<Msg> pubs;
  std::vector<std::string> subs;
  int hello = 0, diag = 0, bad = 0, newEpoch = 0, oldEpoch = 0;
  uint32_t lastCtr = 0;
  std::vector<std::string> nonces;  // alle angenommenen und abgelehnten Nonces (Wiederverwendung?)
  void take(const uint8_t* f, size_t fl) {
    uint8_t p[L::MAX_PLAIN];
    uint32_t dev, ep, ctr;
    uint8_t dir;
    if (!L::peek(f, fl, dev, ep, ctr, dir) || dir != L::Up) {
      bad++;
      return;
    }
    uint8_t n[13];
    L::nonce(n, dev, ep, ctr, dir);
    nonces.push_back(std::string((const char*)n, 13));
    int pl = L::open(KEY, f, fl, p);
    if (pl < 0) {
      bad++;
      return;
    }
    L::UpGuard::Result gr = guard.accept(ep, ctr);
    if (gr == L::UpGuard::OLD_EPOCH) oldEpoch++;
    if (gr == L::UpGuard::REPLAY || gr == L::UpGuard::OLD_EPOCH) {
      bad++;
      return;
    }
    if (gr == L::UpGuard::NEW_EPOCH) newEpoch++;
    lastCtr = ctr;
    L::Reader r(p, (size_t)pl);
    uint8_t t, l;
    const uint8_t* d;
    while (r.next(t, d, l)) {
      if (t == L::PUB) pub(d, l);
      if (t == L::FRAG && ra.add(d, l)) pub(ra.data(), ra.len());
      if (t == L::SUB) {
        char s[160], e[200];
        memcpy(s, d, l), s[l] = 0;
        L::expand(s, "tracker-a12", "homeassistant", e, sizeof e);
        subs.push_back(e);
      }
      if (t == L::HELLO) hello++;
      if (t == L::DIAG) diag++;
    }
  }
  void pub(const uint8_t* d, size_t l) {
    const uint8_t* z = (const uint8_t*)memchr(d + 1, 0, l - 1);
    char e[200];
    L::expand((const char*)d + 1, "tracker-a12", "homeassistant", e, sizeof e);
    pubs.push_back({e, std::string((const char*)z + 1, (size_t)(d + l - z - 1))});
  }
};

/** Alles senden, was wartet; liefert die Zahl der Rahmen. */
static int drain(Core& c, Gw& g) {
  int n = 0;
  uint8_t f[L::MAX_FRAME];
  while (c.pending()) {
    size_t want = c.stage();
    if (!want) break;
    size_t fl = c.seal(f);
    if (!fl) break;
    if (fl != want) printf("  Länge %zu statt %zu\n", fl, want);
    g.take(f, fl);
    n++;
  }
  return n;
}

int main() {
  for (int i = 0; i < 16; i++) KEY[i] = (uint8_t)(i * 7 + 3), OTHER[i] = KEY[i] ^ 1;
  const char* DEV = "tracker-a12";

  // Kleine Nachrichten: gleiches Topic → nur der neueste Wert, Reihenfolge sonst wie gesendet
  {
    static Core c;
    c.begin(DEV, "homeassistant", KEY);
    c.setCounters(EP, 1, 0, saveUp, saveDown, nullptr);
    CHECK(!c.due(0, 2000));
    CHECK(c.publish("sketchyard/tracker-a12/ha/akku/s/state", (const uint8_t*)"3.90", 4, false, 100));
    CHECK(c.publish("sketchyard/tracker-a12/ha/gps/s/attr", (const uint8_t*)"{\"latitude\":1}", 14, false, 120));
    CHECK(c.publish("sketchyard/tracker-a12/ha/akku/s/state", (const uint8_t*)"3.85", 4, false, 150));
    CHECK(c.subscribe("sketchyard/tracker-a12/ha/+/c/#", 150) && c.subscribe("sketchyard/tracker-a12/ha/+/c/#", 160));
    CHECK(!c.due(1000, 2000) && c.due(2200, 2000));  // wartet auf weitere, dann raus
    Gw g;
    CHECK(drain(c, g) == 1);  // passt in einen Rahmen
    CHECK(g.pubs.size() == 2 && g.pubs[0].topic == "sketchyard/tracker-a12/ha/gps/s/attr" && g.pubs[1].payload == "3.85");
    CHECK(g.subs.size() == 1 && g.subs[0] == "sketchyard/tracker-a12/ha/+/c/#");
    CHECK(g.bad == 0 && saves == 1 && flashUp == 65);  // erste Sendung reserviert 1..64
    CHECK(!c.pending() && !c.due(99999, 2000));
  }

  // HA-Discovery (700 Byte) → Fragmente; vorher wartende kleine Nachricht geht zuerst
  {
    static Core c;
    c.begin(DEV, "homeassistant", KEY);
    c.setCounters(EP, 1, 0, saveUp, saveDown, nullptr);
    std::string js = "{\"~\":\"sketchyard/tracker-a12/ha/akku\",\"name\":\"Akku\"";
    while (js.size() < 690) js += ",\"x\":\"0123456789\"";
    js += "}";
    CHECK(c.publish("sketchyard/tracker-a12/ha/a/s/state", (const uint8_t*)"1", 1, true, 0));
    const char* top = "homeassistant/sensor/sketchyard_tracker_a12/akku/config";
    CHECK(c.beginPublish(top, js.size(), true, 0));
    CHECK(c.write((const uint8_t*)js.data(), 300) == 300 && c.write((const uint8_t*)js.data() + 300, js.size() - 300) == js.size() - 300);
    CHECK(c.endPublish());
    CHECK(c.hello("0.9.0", "1.2.3", 0));
    Gw g;
    int frames = drain(c, g);
    CHECK(frames == 1 + 4 + 1);  // klein, ~750 Byte in 4 Stücken (Fragmente nie gemischt), HELLO
    CHECK(g.pubs.size() == 2 && g.pubs[1].topic == top && g.pubs[1].payload == js);
    CHECK(g.hello == 1);
    // falsche Länge gestreamt → verworfen, Warteschlange unverändert
    size_t q = c.queued();
    CHECK(c.beginPublish(top, 50, true, 0) && c.write((const uint8_t*)"abc", 3) == 3 && !c.endPublish() && c.queued() == q);
    // zu groß für 32 Fragmente
    CHECK(!c.beginPublish(top, 32 * (L::MAX_PLAIN - 5), true, 0));
  }

  // Zähler: Reservierung alle 64, nach Neustart nie ein Zähler doppelt; Flash kaputt → nicht senden
  {
    saves = 0, flashUp = 0;
    static Core c;
    c.begin(DEV, "homeassistant", KEY);
    c.setCounters(EP, 1, 0, saveUp, saveDown, nullptr);
    Gw g;
    for (int i = 0; i < 100; i++) {
      char v[8];
      snprintf(v, sizeof v, "%d", i);
      c.publish("sketchyard/tracker-a12/ha/n/s/state", (const uint8_t*)v, strlen(v), false, 0);
      drain(c, g);
    }
    CHECK(g.pubs.size() == 100 && g.lastCtr == 100 && saves == 2 && flashUp == 129);
    // Neustart: Zähler ab gespeicherter Reservierung (129), Gateway nimmt ihn an
    static Core c2;
    c2.begin(DEV, "homeassistant", KEY);
    c2.setCounters(EP, flashUp, 0, saveUp, saveDown, nullptr);
    c2.publish("sketchyard/tracker-a12/ha/n/s/state", (const uint8_t*)"x", 1, false, 0);
    CHECK(drain(c2, g) == 1 && g.lastCtr == 129 && g.bad == 0 && flashUp == 193);
    flashOk = false;
    static Core c3;
    c3.begin(DEV, "homeassistant", KEY);
    c3.setCounters(EP, flashUp, 0, saveUp, saveDown, nullptr);
    c3.publish("sketchyard/tracker-a12/ha/n/s/state", (const uint8_t*)"y", 1, false, 0);
    uint8_t f[L::MAX_FRAME];
    CHECK(c3.stage() && c3.seal(f) == 0 && c3.pending());  // bleibt liegen
    flashOk = true;
    CHECK(c3.seal(f) > 0);
  }

  // Flash gelöscht (Erase): Zähler wieder bei 1, neue Epoche → keine Nonce doppelt, Gateway nimmt das
  // Gerät mit Diagnose NEW_EPOCH wieder an; Mitschnitte der alten Epoche bleiben verworfen
  {
    saves = 0, flashUp = 0;
    Gw g;
    std::vector<std::pair<const uint8_t*, size_t>> old;
    static uint8_t rec[5][L::MAX_FRAME];
    static Core a;
    a.begin(DEV, "homeassistant", KEY);
    a.setCounters(0x1111u, 1, 0, saveUp, saveDown, nullptr);
    for (int i = 0; i < 5; i++) {
      a.publish("sketchyard/tracker-a12/ha/n/s/state", (const uint8_t*)"a", 1, false, 0);
      a.stage();
      size_t fl = a.seal(rec[i]);
      old.push_back({rec[i], fl});
      g.take(rec[i], fl);
    }
    CHECK(g.pubs.size() == 5 && g.newEpoch == 1 && g.bad == 0);
    // nach dem Löschen: neue Epoche, gleiche Zähler 1..5
    static Core b;
    b.begin(DEV, "homeassistant", KEY);
    b.setCounters(0x2222u, 1, 0, saveUp, saveDown, nullptr);
    for (int i = 0; i < 5; i++) {
      b.publish("sketchyard/tracker-a12/ha/n/s/state", (const uint8_t*)"b", 1, false, 0);
      drain(b, g);
    }
    CHECK(g.pubs.size() == 10 && g.pubs[9].payload == "b" && g.newEpoch == 2 && g.bad == 0 && g.lastCtr == 5);
    // keine Nonce zweimal
    std::vector<std::string> ns = g.nonces;
    std::sort(ns.begin(), ns.end());
    CHECK(std::adjacent_find(ns.begin(), ns.end()) == ns.end() && ns.size() == 10);
    // Mitschnitte der alten Epoche → verworfen (OLD_EPOCH), nichts veröffentlicht
    for (auto& o : old) g.take(o.first, o.second);
    CHECK(g.pubs.size() == 10 && g.oldEpoch == 5);
    // Gerät sendet in der neuen Epoche weiter
    b.publish("sketchyard/tracker-a12/ha/n/s/state", (const uint8_t*)"c", 1, false, 0);
    CHECK(drain(b, g) == 1 && g.pubs.size() == 11 && g.lastCtr == 6);
  }

  // Downlink: Befehl kommt an; Replay, falscher Schlüssel, fremdes Gerät, Uplink-Richtung
  {
    static Core c;
    c.begin(DEV, "homeassistant", KEY);
    c.setCounters(EP, 64, 0, saveUp, saveDown, nullptr);  // Uplinks bis 63 gesendet
    const uint32_t GW = 0x6A7E0001u;                       // Downlink-Epoche des Gateways
    uint8_t p[L::MAX_PLAIN], f[L::MAX_FRAME];
    L::Writer w(p, sizeof p);
    w.pub("\x01ha/licht/c/set", "ON", false);
    size_t fl = L::sealDown(KEY, L::devId(DEV), GW, EP, 5, p, w.len(), f);
    got.clear();
    CHECK(c.receive(f, fl, onMsg, nullptr) == Core::RX_OK);
    CHECK(got.size() == 1 && got[0].topic == "sketchyard/tracker-a12/ha/licht/c/set" && got[0].payload == "ON" && flashDown == 5);
    CHECK(c.receive(f, fl, onMsg, nullptr) == Core::RX_REPLAY && got.size() == 1);
    uint8_t fb[L::MAX_FRAME];
    size_t fbl = L::sealDown(OTHER, L::devId(DEV), GW, EP, 6, p, w.len(), fb);
    CHECK(c.receive(fb, fbl, onMsg, nullptr) == Core::RX_BAD && got.size() == 1);
    fbl = L::sealDown(KEY, L::devId("tracker-b"), GW, EP, 7, p, w.len(), fb);
    CHECK(c.receive(fb, fbl, onMsg, nullptr) == Core::RX_FOREIGN);
    fbl = L::seal(KEY, L::devId(DEV), EP, 8, L::Up, p, w.len(), fb);
    CHECK(c.receive(fb, fbl, onMsg, nullptr) == Core::RX_FOREIGN);
    CHECK(c.rejected() == 2);
    // Downlink für eine andere Geräte-Epoche (Mitschnitt von vor dem Löschen), auch mit neuem Zähler → falscher Tag
    fbl = L::sealDown(KEY, L::devId(DEV), GW, EP ^ 0x80, 9, p, w.len(), fb);
    CHECK(c.receive(fb, fbl, onMsg, nullptr) == Core::RX_BAD && got.size() == 1 && c.rejected() == 3);
    // alte Nonce-Form (ohne gebundene Geräte-Epoche) → falscher Tag
    fbl = L::seal(KEY, L::devId(DEV), EP, 9, L::Down, p, w.len(), fb);
    CHECK(c.receive(fb, fbl, onMsg, nullptr) == Core::RX_BAD && c.rejected() == 4);
    // Zähler eines nie gesendeten Uplinks → verworfen
    fbl = L::sealDown(KEY, L::devId(DEV), GW, EP, 64, p, w.len(), fb);
    CHECK(c.receive(fb, fbl, onMsg, nullptr) == Core::RX_REPLAY && c.rejected() == 5);
    // neues Gateway (andere Epoche) → angenommen; danach die alte Gateway-Epoche gesperrt
    fbl = L::sealDown(KEY, L::devId(DEV), GW + 1, EP, 10, p, w.len(), fb);
    CHECK(c.receive(fb, fbl, onMsg, nullptr) == Core::RX_OK && got.size() == 2);
    fbl = L::sealDown(KEY, L::devId(DEV), GW, EP, 11, p, w.len(), fb);
    CHECK(c.receive(fb, fbl, onMsg, nullptr) == Core::RX_REPLAY && got.size() == 2 && c.rejected() == 6);
    got.pop_back();
    // nach Neustart: gespeicherter Downlink-Zähler → alter Rahmen bleibt verworfen
    static Core c2;
    c2.begin(DEV, "homeassistant", KEY);
    c2.setCounters(EP, 64, flashDown, saveUp, saveDown, nullptr);
    CHECK(c2.receive(f, fl, onMsg, nullptr) == Core::RX_REPLAY && got.size() == 1);
    // Downlink in Fragmenten (langer Text)
    std::string big(400, 'z');
    std::string rec = std::string("\0", 1) + "\x01ha/text/c/set" + std::string("\0", 1) + big;
    const size_t P = L::MAX_PLAIN - 5;
    uint8_t fr[3 + P];
    for (uint8_t i = 0; i < 2; i++) {
      size_t off = i * P, l = rec.size() - off < P ? rec.size() - off : P;
      fr[0] = 1, fr[1] = i, fr[2] = 2;
      memcpy(fr + 3, rec.data() + off, l);
      L::Writer w2(p, sizeof p);
      w2.rec(L::FRAG, fr, 3 + l);
      size_t l2 = L::sealDown(KEY, L::devId(DEV), GW, EP, 20 + i, p, w2.len(), f);
      CHECK(c2.receive(f, l2, onMsg, nullptr) == Core::RX_OK);
    }
    CHECK(got.size() == 2 && got[1].topic == "sketchyard/tracker-a12/ha/text/c/set" && got[1].payload == big);
  }

  // Warteschlange voll → verworfen und gezählt, kein Absturz; DIAG ersetzt den wartenden
  {
    static L::Core<256> c;
    c.begin(DEV, "homeassistant", KEY);
    c.setCounters(EP, 1, 0, saveUp, saveDown, nullptr);
    int ok = 0;
    for (int i = 0; i < 20; i++) {
      char t[64];
      snprintf(t, sizeof t, "sketchyard/tracker-a12/ha/s%d/s/state", i);
      ok += c.publish(t, (const uint8_t*)"12345678", 8, false, 0);
    }
    CHECK(ok > 0 && ok < 20 && c.drops() == (uint32_t)(20 - ok) && c.queued() <= 256);
    static Core d;
    d.begin(DEV, "homeassistant", KEY);
    d.setCounters(EP, 1, 0, saveUp, saveDown, nullptr);
    d.diag(-90, 7.5f, 120, 0);
    d.diag(-80, -3.25f, 130, 0);
    Gw g;
    drain(d, g);
    CHECK(g.diag == 1);
  }

  // A33: Protokoll Version 2 – devId2 im Kopf, Version 2; nur v2-Downlinks mit eigener devId2
  {
    const uint16_t NET = 0x1234;
    const uint32_t D2 = L::devId2(NET, DEV);
    static Core c;
    c.beginV2(DEV, "homeassistant", KEY, NET);
    c.setCounters(EP, 64, 0, saveUp, saveDown, nullptr);
    CHECK(c.id() == D2 && c.version() == L::VERSION2 && L::netOf(c.id()) == NET);
    c.publish("sketchyard/tracker-a12/ha/n/s/state", (const uint8_t*)"v2", 2, false, 0);
    uint8_t f[L::MAX_FRAME], p[L::MAX_PLAIN];
    CHECK(c.stage());
    size_t fl = c.seal(f);
    uint32_t dev, ep, ctr;
    uint8_t dir, ver;
    CHECK(fl && L::peek(f, fl, dev, ep, ctr, dir, ver) && ver == 2 && dev == D2 && dir == L::Up && (f[0] >> 4) == 2);
    CHECK(L::open(KEY, f, fl, p) > 0);
    f[0] = (uint8_t)((1 << 4) | L::Up);  // Version im Kopf geändert → Tag passt nicht (Kopf ist AAD)
    CHECK(L::open(KEY, f, fl, p) < 0);
    L::Writer w(p, sizeof p);
    w.pub("\x01ha/licht/c/set", "ON", false);
    uint8_t d[L::MAX_FRAME];
    got.clear();
    size_t dl = L::sealDown(KEY, D2, 0x6A7E0001u, EP, 5, p, w.len(), d, L::VERSION2);
    CHECK(c.receive(d, dl, onMsg, nullptr) == Core::RX_OK && got.size() == 1);
    dl = L::sealDown(KEY, D2, 0x6A7E0001u, EP, 6, p, w.len(), d);  // v1-Rahmen mit derselben Zahl im Kopf
    CHECK(c.receive(d, dl, onMsg, nullptr) == Core::RX_FOREIGN);
    dl = L::sealDown(KEY, L::devId(DEV), 0x6A7E0001u, EP, 7, p, w.len(), d);  // alte v1-Kennung
    CHECK(c.receive(d, dl, onMsg, nullptr) == Core::RX_FOREIGN);
    dl = L::sealDown(KEY, L::devId2(NET + 1, DEV), 0x6A7E0001u, EP, 8, p, w.len(), d, L::VERSION2);  // anderes Netz
    CHECK(c.receive(d, dl, onMsg, nullptr) == Core::RX_FOREIGN && got.size() == 1 && c.rejected() == 0);
    // unbekannte Version 3 → kein Sketchyard-Rahmen
    d[0] = (uint8_t)((3 << 4) | L::Down);
    CHECK(!L::peek(d, dl, dev, ep, ctr, dir, ver));
    // Tiefschlaf-Stand eines v1-Geräts passt nicht zum v2-Gerät (Kennung geändert) → setCounters
    static Core v1;
    v1.begin(DEV, "homeassistant", KEY);
    v1.setCounters(EP, 64, 0, saveUp, saveDown, nullptr);
    static L::CoreSnap s;
    v1.sleepSnap(s);
    CHECK(!c.resume(s, EP, 64, 0, saveUp, saveDown, nullptr));
    static Core v1b;
    v1b.begin(DEV, "homeassistant", KEY);
    CHECK(v1b.resume(s, EP, 64, 0, saveUp, saveDown, nullptr));
  }

  // Sammelzeit: Nachricht bei geradem now – nicht schon in derselben Millisekunde fällig (früher now | 1)
  {
    static Core c;
    c.begin(DEV, "homeassistant", KEY);
    c.setCounters(EP, 1, 0, saveUp, saveDown, nullptr);
    c.publish("sketchyard/tracker-a12/ha/n/s/state", (const uint8_t*)"1", 1, false, 100);
    CHECK(!c.due(100, 2000) && !c.due(2099, 2000) && c.due(2100, 2000));
    c.publish("sketchyard/tracker-a12/ha/m/s/state", (const uint8_t*)"1", 1, false, 0);  // now = 0 ist gültig
    Gw g;
    drain(c, g);
    c.publish("sketchyard/tracker-a12/ha/n/s/state", (const uint8_t*)"2", 1, false, 0);
    CHECK(!c.due(0, 2000) && !c.due(1999, 2000) && c.due(2000, 2000));
    c.publish("sketchyard/tracker-a12/ha/n/s/state", (const uint8_t*)"3", 1, false, 0xFFFFFFFEu);  // ersetzt, Zeit bleibt
    CHECK(c.due(2000, 2000));
  }

  // A33 2b: Vorrang – bei knapper Sendezeit nur Antworten auf Befehle und die Abfrage
  {
    static Core c;
    c.begin(DEV, "homeassistant", KEY);
    c.setCounters(EP, 1, 0, saveUp, saveDown, nullptr);
    CHECK(!c.prioPending());
    c.publish("sketchyard/tracker-a12/ha/temp/s/state", (const uint8_t*)"21.5", 4, false, 0);
    CHECK(!c.prioPending() && c.stage(true) == 0 && c.queued() > 0);  // nichts mit Vorrang
    c.setPrio(true);
    c.publish("sketchyard/tracker-a12/ha/licht/s/state", (const uint8_t*)"ON", 2, false, 0);
    c.setPrio(false);
    c.publish("sketchyard/tracker-a12/ha/hum/s/state", (const uint8_t*)"40", 2, false, 0);
    CHECK(c.prioPending());
    Gw g;
    uint8_t f[L::MAX_FRAME];
    CHECK(c.stage(true));
    size_t fl = c.seal(f);
    g.take(f, fl);
    CHECK(g.pubs.size() == 1 && g.pubs[0].payload == "ON" && !c.prioPending());
    CHECK(drain(c, g) == 1 && g.pubs.size() == 3 && g.pubs[1].payload == "21.5" && g.pubs[2].payload == "40");
    // neuer Wert auf dasselbe Topic ohne Vorrang: übernimmt den Vorrang des ersetzten
    c.setPrio(true);
    c.publish("sketchyard/tracker-a12/ha/licht/s/state", (const uint8_t*)"OFF", 3, false, 0);
    c.setPrio(false);
    c.publish("sketchyard/tracker-a12/ha/licht/s/state", (const uint8_t*)"ON", 2, false, 0);
    CHECK(c.prioPending() && c.stage(true));
    fl = c.seal(f);
    g.take(f, fl);
    CHECK(g.pubs.size() == 4 && g.pubs[3].payload == "ON" && c.queued() == 0);
    // Abfrage (nur ACK) geht auch in der Reserve
    c.poll();
    CHECK(c.prioPending() && c.stage(true) == L::HDR + L::ACK_UP + L::TAG);
    fl = c.seal(f);
    g.take(f, fl);
    // liegender Messwert-Rahmen (z. B. nach „Budget reicht nicht“) geht nicht über die Reserve hinaus
    c.publish("sketchyard/tracker-a12/ha/temp/s/state", (const uint8_t*)"22", 2, false, 0);
    size_t sl = c.stage();
    CHECK(sl > 0 && c.stage(true) == 0 && c.stage() == sl);
    c.dropStaged();
    // liegender Vorrang-Rahmen geht in der Reserve
    c.setPrio(true);
    c.publish("sketchyard/tracker-a12/ha/licht/s/state", (const uint8_t*)"OFF", 3, false, 0);
    c.setPrio(false);
    sl = c.stage(true);
    CHECK(sl > 0 && c.stage(true) == sl);
  }

  printf("%d Prüfungen, %d Fehler\n", checks, fails);
  return fails ? 1 : 0;
}
