// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
// Host-Test Messhilfe sy/sleepdiag.h MIT SY_SLEEP_DIAG 1: Ring (anlegen, überlaufen, leeren beim Einschalten,
// kaputter Ring), Zeitpunkte nur einmal, Zeilenformat ohne Netzkennungen.
//   g++ -std=gnu++17 -Wall -Wextra -I../src sleepdiagon_test.cpp -o /tmp/sdgon && /tmp/sdgon
#define SY_SLEEP_DIAG 1
#include <stdio.h>
#include <string>
#include <vector>
#include "sy/sleepdiag.h"

static int fails = 0, checks = 0;
#define CHECK(c)                                            \
  do {                                                      \
    checks++;                                               \
    if (!(c)) {                                             \
      fails++;                                              \
      printf("FEHLER %s:%d: %s\n", __FILE__, __LINE__, #c); \
    }                                                       \
  } while (0)

struct Lines {
  std::vector<std::string> v;
  void println(const char* s) { v.push_back(s); }
};

int main() {
  using namespace sy::diag;
  Ring& g = ring();
  memset(&g, 0xA5, sizeof g);  // RTC_NOINIT nach dem Einschalten: Zufall

  // vor dem ersten Aufwachen: Platzhalter, nichts landet im Ring
  rec().flags |= F_FORCED;
  CHECK(!get(g, 0));

  // Zufallsinhalt mit keep = true → trotzdem geleert (Magic falsch)
  Rec& a = open(g, true, 0, 1, 0);
  CHECK(g.magic == MAGIC && g.count == 1 && g.total == 1);
  CHECK(&rec() == &a && a.flags == F_OPEN && a.msNet == NEVER && a.msBroker == NEVER && a.msSync == NEVER);
  at(a.msNet, 812);
  at(a.msNet, 999);  // nur das erste Mal
  CHECK(a.msNet == 812);
  at(a.msBroker, 70000);  // zu groß → knapp unter NEVER, nicht „nie“
  CHECK(a.msBroker == NEVER - 1);
  a.flags = (uint8_t)((a.flags & ~F_OPEN) | F_SYNC_OK);
  a.awake10 = 137;
  a.pubs = u8(9);
  a.conns = 1;
  a.drain10 = ten(25);
  CHECK(u8(300) == 255 && ms16(5) == 5);
  CHECK(ten(0) == 0 && ten(1) == 1 && ten(10) == 1 && ten(2000) == 200 && ten(9000) == 255);

  char b[128];
  format(a, b, sizeof b);
  CHECK(std::string(b) == "[I] diag w0 rst1 wk0 net812 mqtt65534 sync- awake1.37s pub9 conn1 drain30 S");
  // alle Merker (R = Wiederholung nach fehlgeschlagenem drain)
  {
    Rec x = a;
    x.flags = 0xFF;
    format(x, b, sizeof b);
    std::string s(b);
    CHECK(s.compare(s.size() - 9, 9, " OSTFNBDR") == 0);
  }

  // Aufwachen 1..70: Ring läuft über, ältester zuerst, Platz N
  for (uint16_t w = 1; w <= 70; w++) {
    Rec& e = open(g, true, w, 8, 4);
    if (w == 33) e.flags |= F_SYNC_TIMEOUT | F_DRAIN_FAIL;  // bleibt F_OPEN: nie geschlafen
  }
  CHECK(g.count == N && g.total == 71);
  CHECK(get(g, 0)->wake == 71 - N && get(g, N - 1)->wake == 70 && !get(g, N));
  Lines L;
  dump(g, L);
  CHECK(L.v.size() == (size_t)N + 1);
  CHECK(L.v[0] == "[I] diag ring: 64 entries, 71 since cleared");
  bool seen33 = false;
  for (auto& s : L.v) {
    if (s.find(" w33 ") != std::string::npos) seen33 = s.size() > 4 && s.compare(s.size() - 4, 4, " OTD") == 0;
    // keine Netzkennungen im Ring (nur Zahlen, Merker-Buchstaben, feste Wörter)
    CHECK(s.find(':', 14) == std::string::npos && s.find("ssid") == std::string::npos);
  }
  CHECK(seen33);

  // kaputter Kopf (Bitfehler) → geleert statt außerhalb schreiben
  g.head = 999;
  CHECK(!get(g, 0));
  open(g, true, 5, 8, 4);
  CHECK(g.count == 1 && g.total == 1 && get(g, 0)->wake == 5);

  // Einschalten (keep = false) leert, Reset/Brownout (keep = true) behält
  open(g, true, 6, 9, 0);
  CHECK(g.count == 2);
  open(g, false, 0, 1, 0);
  CHECK(g.count == 1 && get(g, 0)->reset == 1);

  printf("%d Prüfungen, %d Fehler\n", checks, fails);
  return fails ? 1 : 0;
}
