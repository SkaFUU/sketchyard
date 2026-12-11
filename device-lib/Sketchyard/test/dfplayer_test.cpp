// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
// Host-Test DFPlayer: Rahmen, Parser, Warteschlange und Ablauf (sy/dfplayer.h).
//   g++ -std=gnu++17 -Wall -Wextra -I../src dfplayer_test.cpp -o dfplayer_test && ./dfplayer_test
#include <stdio.h>
#include <string.h>
#include <vector>
#include "sy/dfplayer.h"

static int fails = 0, checks = 0;
#define CHECK(cond)                                    \
  do {                                                 \
    ++checks;                                          \
    if (!(cond)) {                                     \
      ++fails;                                         \
      printf("  FEHLER Zeile %d: %s\n", __LINE__, #cond); \
    }                                                  \
  } while (0)

using namespace sy;

static void testFrame() {
  uint8_t f[10];
  // Beispiel aus der Protokollbeschreibung: Track 1 spielen = 7E FF 06 03 00 00 01 FE F7 EF
  dfFrame(f, df::PLAY, 1);
  const uint8_t want[10] = {0x7E, 0xFF, 0x06, 0x03, 0x00, 0x00, 0x01, 0xFE, 0xF7, 0xEF};
  CHECK(!memcmp(f, want, 10));
  // Lautstärke 15 = 7E FF 06 06 00 00 0F FE E6 EF
  dfFrame(f, df::VOLUME, 15);
  const uint8_t vol[10] = {0x7E, 0xFF, 0x06, 0x06, 0x00, 0x00, 0x0F, 0xFE, 0xE6, 0xEF};
  CHECK(!memcmp(f, vol, 10));
  // Ordner 2, Datei 15
  dfFrame(f, df::PLAY_FOLDER, 2 << 8 | 15, true);
  CHECK(f[3] == 0x0F && f[4] == 1 && f[5] == 2 && f[6] == 15);
  CHECK((uint16_t)(f[7] << 8 | f[8]) == dfChecksum(f));
}

static void feedAll(DfParser& p, const std::vector<uint8_t>& b, std::vector<uint8_t>* cmds = nullptr) {
  for (uint8_t x : b)
    if (p.feed(x) && cmds) cmds->push_back(p.cmd());
}

static void testParser() {
  DfParser p;
  uint8_t f[10];
  dfFrame(f, df::DONE, 7);
  std::vector<uint8_t> cmds;
  feedAll(p, std::vector<uint8_t>(f, f + 10), &cmds);
  CHECK(cmds.size() == 1 && cmds[0] == df::DONE && p.param() == 7);
  // Müll davor, abgebrochener Rahmen, Rahmenanfang mitten im Müll
  std::vector<uint8_t> b = {0x00, 0x12, 0x7E, 0xFF, 0x05, 0x7E};
  b.insert(b.end(), f + 1, f + 10);  // 7E aus b + Rest
  cmds.clear();
  feedAll(p, b, &cmds);
  CHECK(cmds.size() == 1 && p.param() == 7);
  CHECK(p.junk() >= 4);
  // falsche Prüfsumme
  dfFrame(f, df::ERROR, 6);
  f[8] ^= 1;
  cmds.clear();
  feedAll(p, std::vector<uint8_t>(f, f + 10), &cmds);
  CHECK(cmds.empty() && p.badSums() == 1);
  // Klon ohne Prüfsumme (8 Byte)
  const std::vector<uint8_t> shortF = {0x7E, 0xFF, 0x06, 0x3F, 0x00, 0x00, 0x02, 0xEF};
  cmds.clear();
  feedAll(p, shortF, &cmds);
  CHECK(cmds.size() == 1 && cmds[0] == df::READY && p.param() == 2);
  // Kurzrahmen-Erkennung an Byte 8 kollidiert nie mit langen Rahmen: CK_H ist bei Summe 0x105–0x405 immer FB–FE
  for (uint32_t prm = 0; prm <= 0xFFFF; prm += 0x0101) {
    dfFrame(f, df::DONE, (uint16_t)prm, true);
    CHECK(f[7] != 0xEF);
  }
  dfFrame(f, df::DONE, 0x0101);
  cmds.clear();
  feedAll(p, std::vector<uint8_t>(f, f + 10), &cmds);
  CHECK(cmds.size() == 1 && p.param() == 0x0101);
  CHECK(p.frames() == 4);
}

static void testQueue() {
  DfQueue<3> q;
  CHECK(q.push(df::PLAY, 1) && q.push(df::VOLUME, 10) && q.push(df::VOLUME, 12));  // zusammengefasst
  CHECK(q.size() == 2);
  CHECK(q.push(df::EQ, 1) && !q.push(df::NEXT, 0) && q.lost() == 1);
  auto a = q.pop();
  auto b = q.pop();
  CHECK(a.cmd == df::PLAY && a.param == 1 && b.cmd == df::VOLUME && b.param == 12);
  CHECK(q.pop().cmd == df::EQ && q.empty());
  // Ring über das Ende
  for (int i = 0; i < 10; i++) {
    CHECK(q.push(df::PLAY, (uint16_t)i));
    CHECK(q.pop().param == i);
  }
}

struct Wire {
  std::vector<std::vector<uint8_t>> sent;
  std::vector<uint32_t> at;
};

static void testCore() {
  DfCore c;
  Wire w;
  uint32_t t = 1000;
  auto run = [&](uint32_t until) {
    for (; t <= until; t += 5)
      c.tick(t, [&](const uint8_t* f, size_t n) {
        w.sent.emplace_back(f, f + n);
        w.at.push_back(t);
      });
  };
  c.start(t);
  c.push(df::VOLUME, 20);
  c.push(df::EQ, 0);
  c.push(df::PLAY, 3);
  run(1500);
  CHECK(w.sent.empty());  // Modul noch nicht bereit
  c.onFrame(df::READY, 2, t);
  CHECK(c.ready() && c.media() == 2 && !c.bootTimeout());
  run(1800);
  CHECK(w.sent.size() == 3);
  CHECK(w.sent[0][3] == df::VOLUME && w.sent[1][3] == df::EQ && w.sent[2][3] == df::PLAY && w.sent[2][6] == 3);
  for (size_t i = 1; i < w.at.size(); i++) CHECK(w.at[i] - w.at[i - 1] >= DfCore::GAP_MS);
  CHECK(c.playing(t, false, false));
  // 3D direkt nach dem Start (altes Ende) zählt nicht; später schon
  c.push(df::PLAY, 4);
  run(t + 60);
  c.onFrame(df::DONE, 3, t);
  CHECK(c.playing(t, false, false) && c.doneCount() == 0);
  t += 2000;
  c.onFrame(df::DONE, 4, t);
  CHECK(!c.playing(t, false, false) && c.lastDone() == 4 && c.doneCount() == 1);
  // Stop verwirft offene Startbefehle
  w.sent.clear();
  c.push(df::PLAY, 5);
  c.push(df::NEXT, 0);
  c.push(df::VOLUME, 9);
  c.push(df::STOP, 0);
  CHECK(c.pending() == 2);
  run(t + 200);
  CHECK(w.sent.size() == 2 && w.sent[0][3] == df::VOLUME && w.sent[1][3] == df::STOP);
  CHECK(!c.playing(t, false, false));
  // Fehler: Track fehlt
  c.push(df::PLAY, 99);
  run(t + 60);
  c.onFrame(df::ERROR, 6, t);
  CHECK(c.error() == 6 && !c.playing(t, false, false));
  c.push(df::PLAY, 1);
  run(t + 60);
  CHECK(c.error() == 0);  // neuer Start löscht den Fehler
  // Karte gezogen
  c.onFrame(df::CARD_OUT, 2, t);
  CHECK(!c.card() && !c.playing(t, false, false));
  c.onFrame(df::CARD_IN, 2, t);
  CHECK(c.card());

  // BUSY-Pin: Anlaufzeit gilt der Befehl, danach der Pin
  DfCore b;
  t = 0;
  b.start(t);
  b.onFrame(df::READY, 2, t);
  b.push(df::PLAY, 1);
  w.sent.clear();
  t = 10;
  b.tick(t, [&](const uint8_t* f, size_t n) { w.sent.emplace_back(f, f + n); });
  CHECK(w.sent.size() == 1);
  CHECK(b.playing(t + 100, true, false));  // Pin noch high, Befehl gilt
  b.syncBusy(t + 100, false);
  CHECK(b.playing(t + 100, true, false));
  CHECK(!b.playing(t + DfCore::BUSY_LAG_MS + 1, true, false));
  CHECK(b.playing(t + DfCore::BUSY_LAG_MS + 1, true, true));
  // Track endet ohne 3D: syncBusy übernimmt
  b.syncBusy(t + 5000, false);
  CHECK(!b.playing(t + 5000, false, false));

  // Keine Antwort (Klon ohne 3F oder nicht angeschlossen): eine Abfrage, nach BOOT_MS trotzdem senden
  DfCore s;
  s.start(0);
  s.push(df::VOLUME, 5);
  std::vector<uint8_t> got;
  int n = 0;
  for (uint32_t x = 0; x < DfCore::BOOT_MS; x += 10) n += s.tick(x, [&](const uint8_t* f, size_t) { got.push_back(f[3]); });
  CHECK(n == 1 && got.size() == 1 && got[0] == df::QUERY_FILES);  // nur die Abfrage, nur einmal
  CHECK(!s.bootTimeout());
  CHECK(s.tick(DfCore::BOOT_MS, [](const uint8_t*, size_t) {}) && s.bootTimeout() && s.seenAt() == 0);
  // millis()-Überlauf
  DfCore o;
  o.start(0xFFFFFF00u);
  o.onFrame(df::READY, 1, 0xFFFFFF10u);
  o.push(df::PLAY, 2);
  CHECK(o.tick(0x00000010u, [](const uint8_t*, size_t) {}));
}

/** D1: Board-Neustart ohne Stromverlust – das Modul läuft schon und schickt kein 3F. */
static void testWarmRestart() {
  DfCore c;
  std::vector<uint8_t> cmds;
  std::vector<uint32_t> at;
  uint32_t t = 5000;
  auto run = [&](uint32_t until) {
    for (; t <= until; t += 5)
      c.tick(t, [&](const uint8_t* f, size_t) {
        cmds.push_back(f[3]);
        at.push_back(t);
      });
  };
  c.start(t);
  c.push(df::VOLUME, 20);
  c.push(df::EQ, 1);
  run(5000 + DfCore::PROBE_MS - 5);
  CHECK(cmds.empty());  // vor der Abfragezeit nichts
  run(5000 + DfCore::PROBE_MS);
  CHECK(cmds.size() == 1 && cmds[0] == df::QUERY_FILES && at[0] == 5000 + DfCore::PROBE_MS);
  // Antwort 48 (Anzahl Dateien) → bereit, gespeicherte Werte gehen raus, lange vor BOOT_MS
  c.onFrame(df::FILES, 12, t);
  CHECK(c.ready() && c.seenAt() != 0 && !c.bootTimeout());
  run(5000 + DfCore::PROBE_MS + 200);
  CHECK(cmds.size() == 3 && cmds[1] == df::VOLUME && cmds[2] == df::EQ);
  CHECK(at[1] - at[0] >= DfCore::GAP_MS);
  run(5000 + DfCore::BOOT_MS + 100);
  CHECK(!c.bootTimeout() && cmds.size() == 3);  // keine zweite Abfrage, kein Timeout
  // Auch eine Fehlermeldung als Antwort (z. B. keine Karte) heißt: das Modul läuft
  DfCore e;
  e.start(0);
  int n = 0;
  for (uint32_t x = 0; x <= DfCore::PROBE_MS; x += 10) n += e.tick(x, [](const uint8_t*, size_t) {});
  CHECK(n == 1);
  e.onFrame(df::ERROR, 8, DfCore::PROBE_MS + 30);
  CHECK(e.ready() && e.seenAt() != 0);
  e.tick(DfCore::BOOT_MS + 10, [](const uint8_t*, size_t) {});
  CHECK(!e.bootTimeout());
  // Kaltstart: 3F kommt vor der Abfragezeit → keine Abfrage
  DfCore k;
  k.start(0);
  k.onFrame(df::READY, 2, 400);
  int q = 0;
  for (uint32_t x = 0; x <= DfCore::BOOT_MS; x += 10) k.tick(x, [&](const uint8_t* f, size_t) { q += f[3] == df::QUERY_FILES; });
  CHECK(q == 0);
  // begin() nach idle(): start() setzt Abfrage, Timeout und „gesehen“ zurück
  k.start(100000);
  CHECK(!k.ready() && !k.bootTimeout() && k.seenAt() == 0);
  q = 0;
  for (uint32_t x = 100000; x <= 100000 + DfCore::PROBE_MS; x += 10) k.tick(x, [&](const uint8_t* f, size_t) { q += f[3] == df::QUERY_FILES; });
  CHECK(q == 1);
}

/** D2: doppeltes 3D zählt einmal. */
static void testDoubleDone() {
  DfCore c;
  auto none = [](const uint8_t*, size_t) {};
  c.start(0);
  c.onFrame(df::READY, 2, 10);
  c.push(df::PLAY, 4);
  c.tick(100, none);
  c.onFrame(df::DONE, 4, 5000);
  c.onFrame(df::DONE, 4, 5030);  // zweite Meldung desselben Endes
  CHECK(c.doneCount() == 1 && c.lastDone() == 4);
  c.onFrame(df::DONE, 4, 5000 + DfCore::DONE_DUP_MS - 1);
  CHECK(c.doneCount() == 1);
  // ohne neuen Start, aber nach der Sperrzeit: zählt (Modul meldet z. B. Wiederholung)
  c.onFrame(df::DONE, 4, 5000 + DfCore::DONE_DUP_MS + 10);
  CHECK(c.doneCount() == 2);
  // andere Nummer direkt danach zählt
  c.onFrame(df::DONE, 5, 5000 + DfCore::DONE_DUP_MS + 40);
  CHECK(c.doneCount() == 3 && c.lastDone() == 5);
  // kurzer Track neu gestartet und nach 300 ms fertig: zählt trotz gleicher Nummer
  c.push(df::PLAY, 5);
  c.tick(6000, none);
  c.onFrame(df::DONE, 5, 6300);
  c.onFrame(df::DONE, 5, 6320);  // Doppel davon nicht
  CHECK(c.doneCount() == 4);
  // millis()-Überlauf zwischen den beiden Meldungen
  DfCore o;
  o.start(0xFFFFFE00u);
  o.onFrame(df::READY, 2, 0xFFFFFE10u);
  o.push(df::PLAY, 7);
  o.tick(0xFFFFFE80u, none);
  o.onFrame(df::DONE, 7, 0xFFFFFFF0u);
  o.onFrame(df::DONE, 7, 0x00000020u);
  CHECK(o.doneCount() == 1);
}

/** Nits: Befehlsabstand einstellbar (Standard 100 ms), keine SD-Karte. */
static void testGapAndCard() {
  DfCore c;
  CHECK(DfCore::GAP_MS == 100 && c.gap() == 100);
  c.setGap(5);
  CHECK(c.gap() == DfCore::GAP_MIN);
  c.setGap(60000);
  CHECK(c.gap() == DfCore::GAP_MAX);
  // schnelle Befehle: alle kommen an, keiner schneller als der Abstand
  for (uint16_t gap : {(uint16_t)50, (uint16_t)100, (uint16_t)250}) {
    DfCore g;
    g.setGap(gap);
    g.start(0);
    g.onFrame(df::READY, 2, 1);
    g.push(df::PLAY, 1);
    g.push(df::NEXT, 0);
    g.push(df::NEXT, 0);
    g.push(df::VOLUME, 10);
    std::vector<uint32_t> at;
    for (uint32_t x = 0; x < 3000; x++) g.tick(x, [&](const uint8_t*, size_t) { at.push_back(x); });
    CHECK(at.size() == 4);
    for (size_t i = 1; i < at.size(); i++) CHECK(at[i] - at[i - 1] == gap);
    g.start(5000);
    CHECK(g.gap() == gap);  // start() behält den Abstand
  }
  // 3F mit Medien 0: keine Karte
  DfCore k;
  k.start(0);
  k.onFrame(df::READY, 0, 500);
  CHECK(k.ready() && !k.card() && k.media() == 0);
  k.onFrame(df::CARD_IN, 2, 4000);
  CHECK(k.card());
  k.onFrame(df::CARD_OUT, 2, 5000);
  CHECK(!k.card());
  k.start(9000);  // neuer Start: wieder offen, bis das Modul etwas anderes sagt
  CHECK(k.card());
  k.onFrame(df::READY, 2, 9500);
  CHECK(k.card() && k.media() == 2);
}

int main() {
  testFrame();
  testParser();
  testQueue();
  testCore();
  testWarmRestart();
  testDoubleDone();
  testGapAndCard();
  printf("dfplayer: %d Pruefungen, %d Fehler\n", checks, fails);
  return fails ? 1 : 0;
}
