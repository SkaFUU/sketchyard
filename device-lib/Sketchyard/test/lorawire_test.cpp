// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
// Host-Test LoRa-Protokoll (sy/lorawire.h): Rahmen, falscher Schlüssel, Replay, Datensätze, Topics, Fragmente.
//   g++ -std=gnu++17 -Wall -Wextra -I../src lorawire_test.cpp -o /tmp/lorawire_test && /tmp/lorawire_test
#include <stdio.h>
#include "sy/lorawire.h"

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

int main() {
  uint8_t key[16], other[16];
  for (int i = 0; i < 16; i++) key[i] = (uint8_t)(i * 13 + 1), other[i] = key[i] ^ 0x40;
  const uint32_t dev = L::devId("tracker-a12"), EP = 0xA1B2C3D4u;
  CHECK(dev == L::devId("tracker-a12") && dev != L::devId("tracker-a13"));

  // Rahmen hin und zurück
  uint8_t plain[L::MAX_PLAIN], frame[L::MAX_FRAME], back[L::MAX_PLAIN];
  L::Writer w(plain, sizeof plain);
  CHECK(w.pub("\x01ha/akku_v/s/state", "3.98", false));
  CHECK(w.rec(L::SUB, (const uint8_t*)"\x01ha/+/c/#", 9));
  size_t fl = L::seal(key, dev, EP, 7, L::Up, plain, w.len(), frame);
  CHECK(fl == L::HDR + w.len() + L::TAG);
  uint32_t d2, e2, c2;
  uint8_t dir;
  CHECK(L::peek(frame, fl, d2, e2, c2, dir) && d2 == dev && e2 == EP && c2 == 7 && dir == L::Up);
  int pl = L::open(key, frame, fl, back);
  CHECK(pl == (int)w.len() && memcmp(back, plain, (size_t)pl) == 0);
  // Klartext steht nicht im Rahmen
  CHECK(!memmem(frame, fl, "3.98", 4) && !memmem(frame, fl, "akku", 4));

  // falscher Schlüssel, verändertes Byte (auch im Kopf: Zähler, Richtung, Gerät) → verworfen
  CHECK(L::open(other, frame, fl, back) < 0);
  bool allBad = true;
  for (size_t i = 0; i < fl; i++) {
    uint8_t t[L::MAX_FRAME];
    memcpy(t, frame, fl);
    t[i] ^= 0x01;
    allBad = allBad && L::open(key, t, fl, back) < 0;
  }
  CHECK(allBad);
  CHECK(L::open(key, frame, fl - 1, back) < 0);  // abgeschnitten
  CHECK(L::open(key, frame, 10, back) < 0);
  // gleicher Inhalt, andere Richtung oder anderer Zähler → anderer Chiffretext (Nonce eindeutig)
  {
    uint8_t f2[L::MAX_FRAME], f3[L::MAX_FRAME];
    L::seal(key, dev, EP, 7, L::Down, plain, w.len(), f2);
    L::seal(key, dev, EP, 8, L::Up, plain, w.len(), f3);
    CHECK(memcmp(f2 + L::HDR, frame + L::HDR, w.len()) != 0 && memcmp(f3 + L::HDR, frame + L::HDR, w.len()) != 0);
    // gleicher Zähler, andere Epoche (Flash gelöscht, Zähler wieder bei 7) → andere Nonce, anderer Chiffretext
    uint8_t f5[L::MAX_FRAME];
    L::seal(key, dev, EP + 1, 7, L::Up, plain, w.len(), f5);
    CHECK(memcmp(f5 + L::HDR, frame + L::HDR, w.len()) != 0);
    uint8_t n1[13], n2[13];
    L::nonce(n1, dev, EP, 7, L::Up);
    L::nonce(n2, dev, EP + 1, 7, L::Up);
    CHECK(memcmp(n1, n2, 13) != 0);
    // Epoche im Kopf umgeschrieben → Prüfsumme falsch
    f5[5] ^= 1;
    CHECK(L::open(key, f5, fl, back) < 0);
  }

  // Gateway: Epoche + Zähler (Gerät verliert seinen Zählerstand → neue Epoche, alte bleibt gesperrt)
  {
    L::UpGuard g;
    CHECK(g.accept(100, 1) == L::UpGuard::NEW_EPOCH);  // erstes Paket
    CHECK(g.accept(100, 2) == L::UpGuard::OK && g.accept(100, 2) == L::UpGuard::REPLAY && g.accept(100, 1) == L::UpGuard::REPLAY);
    CHECK(g.accept(100, 50) == L::UpGuard::OK);
    // Löschen: neue Epoche 200, Zähler wieder 1 → angenommen mit Diagnose
    CHECK(g.check(200, 1) == L::UpGuard::NEW_EPOCH && g.epoch() == 100);  // check ändert nichts
    CHECK(g.accept(200, 1) == L::UpGuard::NEW_EPOCH && g.epoch() == 200 && g.knownOld() == 1);
    CHECK(g.accept(200, 2) == L::UpGuard::OK);
    // Mitschnitt aus der alten Epoche (auch mit hohem Zähler) → verworfen, ändert nichts
    CHECK(g.accept(100, 51) == L::UpGuard::OLD_EPOCH && g.accept(100, 9999) == L::UpGuard::OLD_EPOCH);
    CHECK(g.epoch() == 200 && g.accept(200, 3) == L::UpGuard::OK);
    // viele Löschungen: die letzten KNOWN Epochen bleiben gesperrt
    for (uint32_t e = 300; e < 300 + L::UpGuard::KNOWN; e++) CHECK(g.accept(e, 1) == L::UpGuard::NEW_EPOCH);
    CHECK(g.knownOld() == L::UpGuard::KNOWN);
    CHECK(g.accept(300 + L::UpGuard::KNOWN - 2, 5) == L::UpGuard::OLD_EPOCH);
    CHECK(g.accept(200, 5) == L::UpGuard::OLD_EPOCH);
  }
  // zu langer Klartext
  {
    uint8_t f4[L::MAX_FRAME];
    CHECK(L::seal(key, dev, EP, 1, L::Up, plain, L::MAX_PLAIN + 1, f4) == 0);
    CHECK(L::seal(key, dev, EP, 1, L::Up, plain, L::MAX_PLAIN, f4) == L::MAX_FRAME);
  }

  // Replay: nur steigend, auch nach Neustart des Empfängers mit gespeichertem Stand
  {
    L::Replay r;
    CHECK(r.accept(5) && !r.accept(5) && !r.accept(4) && r.accept(6) && r.accept(1000));
    L::Replay r2;
    r2.set(1000);
    CHECK(!r2.accept(1000) && r2.accept(1001));
  }

  // Datensätze lesen (back neu: die Prüfungen oben haben ihn bei Fehlern genullt)
  {
    pl = L::open(key, frame, fl, back);
    L::Reader rd(back, (size_t)pl);
    uint8_t t, l;
    const uint8_t* d;
    CHECK(rd.next(t, d, l) && t == L::PUB);
    bool ret;
    const char* topic;
    const uint8_t* pay;
    size_t plen;
    CHECK(L::parsePub(d, l, ret, topic, pay, plen) && !ret && strcmp(topic, "\x01ha/akku_v/s/state") == 0 && plen == 4 && memcmp(pay, "3.98", 4) == 0);
    CHECK(rd.next(t, d, l) && t == L::SUB && l == 9);
    CHECK(!rd.next(t, d, l));
    // kaputte Länge
    uint8_t bad[] = {L::PUB, 50, 0, 'a', 0};
    L::Reader rb(bad, sizeof bad);
    CHECK(!rb.next(t, d, l));
    CHECK(!L::parsePub((const uint8_t*)"\x00" "abc", 4, ret, topic, pay, plen));  // ohne Topic-Ende
    // Befehlsnummer (Downlink)
    uint8_t nb[64];
    L::Writer wn(nb, sizeof nb);
    CHECK(wn.pub("\x01ha/tor/c/press", "PRESS", false, 0x1234) && wn.len() == 2 + L::pubLen(15, 5, 1));
    uint16_t num = 0;
    CHECK(nb[2] == L::PUB_NUM && L::parsePub(nb + 2, nb[1], ret, topic, pay, plen, &num) && num == 0x1234 && !ret &&
          strcmp(topic, "\x01ha/tor/c/press") == 0 && plen == 5);
    CHECK(!L::parsePub((const uint8_t*)"\x02\x01", 2, ret, topic, pay, plen, &num));  // Nummer ohne Topic
    {
      // Nummer abgeschnitten: nur 2 Byte im Puffer, nichts dahinter lesen (ASan/valgrind sieht es)
      uint8_t* cut = new uint8_t[2]{L::PUB_NUM, 0x34};
      num = 7;
      CHECK(!L::parsePub(cut, 2, ret, topic, pay, plen, &num) && num == 7);
      delete[] cut;
    }
  }

  // Topics kürzen und wieder herstellen
  {
    char s[96], e[96];
    L::shorten("sketchyard/tracker-a12/ha/gps/s/attr", "tracker-a12", "homeassistant", s, sizeof s);
    CHECK(s[0] == L::TOPIC_DEV && strcmp(s + 1, "ha/gps/s/attr") == 0);
    L::expand(s, "tracker-a12", "homeassistant", e, sizeof e);
    CHECK(strcmp(e, "sketchyard/tracker-a12/ha/gps/s/attr") == 0);
    L::shorten("homeassistant/sensor/sketchyard_tracker_a12/akku_v/config", "tracker-a12", "homeassistant", s, sizeof s);
    CHECK(s[0] == L::TOPIC_DISC && strcmp(s + 1, "sensor/sketchyard_tracker_a12/akku_v/config") == 0);
    L::expand(s, "tracker-a12", "homeassistant", e, sizeof e);
    CHECK(strcmp(e, "homeassistant/sensor/sketchyard_tracker_a12/akku_v/config") == 0);
    L::shorten("sketchyard/other/ha/x", "tracker-a12", "homeassistant", s, sizeof s);  // fremdes Gerät: unverändert
    CHECK(strcmp(s, "sketchyard/other/ha/x") == 0);
    L::shorten("homeassistantX/y", "tracker-a12", "homeassistant", s, sizeof s);
    CHECK(strcmp(s, "homeassistantX/y") == 0);
  }

  // Fragmente: 600 Byte in Stücken, Lücke und falsche Reihenfolge werden verworfen
  {
    uint8_t msg[600];
    for (int i = 0; i < 600; i++) msg[i] = (uint8_t)(i * 31);
    const size_t part = 200;
    L::Reassembly<1024> ra;
    uint8_t f[3 + part];
    bool done = false;
    for (uint8_t i = 0; i < 3; i++) {
      f[0] = 9, f[1] = i, f[2] = 3;
      memcpy(f + 3, msg + i * part, part);
      done = ra.add(f, (uint8_t)(3 + part));
      CHECK(done == (i == 2));
    }
    CHECK(done && ra.len() == 600 && memcmp(ra.data(), msg, 600) == 0);
    // Lücke: 0, 2 → nichts
    f[0] = 10, f[1] = 0, f[2] = 3;
    CHECK(!ra.add(f, 3 + part));
    f[1] = 2;
    CHECK(!ra.add(f, 3 + part));
    f[1] = 1;  // nach der Lücke kein Wiederaufsetzen ohne neuen Anfang
    CHECK(!ra.add(f, 3 + part));
    // Mitte ohne Anfang
    L::Reassembly<1024> rb;
    f[0] = 11, f[1] = 1, f[2] = 2;
    CHECK(!rb.add(f, 3 + part));
    // zu groß für den Puffer
    L::Reassembly<300> rc;
    f[0] = 12, f[1] = 0, f[2] = 2;
    CHECK(!rc.add(f, 3 + part));
    f[1] = 1;
    CHECK(!rc.add(f, 3 + part));
  }
  printf("%d Prüfungen, %d Fehler\n", checks, fails);
  return fails ? 1 : 0;
}
