// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
// Host-Test sy/wififast.h (A26b/F3, F4): Eintrag für den schnellen WLAN-Wiederanschluss – gültig nur für dieselbe
// Firmware und dieselben Zugangsdaten, Zufallsinhalt (Einschalten) und Bitfehler ungültig, kein WLAN-Name im
// Eintrag; nach einem Fehlschlag einmal normal suchen, nach zwei in Folge 20 Aufwachen lang nicht direkt.
//   g++ -std=gnu++17 -Wall -Wextra -I../src wififast_test.cpp -o /tmp/wft && /tmp/wft
#include <stdio.h>
#include "sy/wififast.h"

static int fails = 0, checks = 0;
#define CHECK(c)                                            \
  do {                                                      \
    checks++;                                               \
    if (!(c)) {                                             \
      fails++;                                              \
      printf("FEHLER %s:%d: %s\n", __FILE__, __LINE__, #c); \
    }                                                       \
  } while (0)

static const uint32_t FW = 0x12340000u, FW2 = 0x56780000u;
static const char* N = "Testnetz";
static const uint8_t B[6] = {2, 0, 0, 0, 0, 7};

int main() {
  using namespace sy::wfast;
  Rec r;
  memset(&r, 0xA5, sizeof r);  // RTC nach dem Einschalten: Zufall
  CHECK(!use(r, N, 0, FW));    // verworfen …
  CHECK(headOk(r, FW) && r.tag == 0 && r.fails == 0 && r.skip == 0);  // … und sauber neu angelegt

  // nach der Suche verbunden → beim nächsten Aufwachen direkt
  connected(r, N, 0, 6, B, false, FW);
  CHECK(valid(r, N, 0, FW));
  CHECK(r.ch == 6 && !memcmp(r.bssid, B, 6));
  CHECK(use(r, N, 0, FW));
  CHECK(!use(r, "Anderes", 0, FW));  // andere Zugangsdaten (Improv/Hotspot geändert)
  CHECK(!use(r, N, 1, FW));          // anderer Index
  CHECK(!use(r, "", 0, FW) && !use(r, nullptr, 0, FW));

  // andere Firmware (neu geflasht, OTA) → verworfen
  Rec o = r;
  CHECK(!use(o, N, 0, FW2) && o.tag == 0 && headOk(o, FW2));

  // kein WLAN-Name im Eintrag (nur ein Prüfwert)
  bool found = false;
  const uint8_t* p = reinterpret_cast<const uint8_t*>(&r);
  for (size_t i = 0; i + 4 <= sizeof r; i++)
    if (!memcmp(p + i, N, 4)) found = true;
  CHECK(!found);

  // Bitfehler → ungültig
  Rec x = r;
  x.bssid[2] ^= 1;
  CHECK(!use(x, N, 0, FW));
  x = r;
  x.skip = 5;  // Zähler ohne Prüfsumme verändert
  CHECK(!headOk(x, FW));

  // ungültiger Kanal / keine BSSID → kein AP gemerkt
  connected(r, N, 0, 0, B, false, FW);
  CHECK(!use(r, N, 0, FW));
  connected(r, N, 0, 15, B, false, FW);
  CHECK(!use(r, N, 0, FW));
  connected(r, N, 0, 6, nullptr, false, FW);
  CHECK(!use(r, N, 0, FW));

  // F4: ein Fehlschlag → nächstes Aufwachen suchen, danach wieder direkt
  connected(r, N, 0, 11, B, true, FW);
  CHECK(use(r, N, 0, FW));
  failed(r, FW);                        // Direktanschluss gescheitert
  CHECK(r.tag == 0 && r.fails == 1 && r.skip == 1);
  connected(r, N, 0, 1, B, false, FW);  // dieses Aufwachen: Suche fand den AP
  CHECK(!use(r, N, 0, FW));             // nächstes Aufwachen: normal suchen
  connected(r, N, 0, 1, B, false, FW);
  CHECK(use(r, N, 0, FW));              // übernächstes: wieder direkt
  connected(r, N, 0, 1, B, true, FW);   // klappt → Zähler zurück
  CHECK(r.fails == 0);

  // F4: zwei Fehlschläge in Folge → 20 Aufwachen kein Direktanschluss
  failed(r, FW);
  connected(r, N, 0, 1, B, false, FW);
  CHECK(!use(r, N, 0, FW));
  connected(r, N, 0, 1, B, false, FW);
  CHECK(use(r, N, 0, FW));
  failed(r, FW);  // zweiter in Folge
  CHECK(r.fails == 0 && r.skip == SKIP_LONG);
  connected(r, N, 0, 1, B, false, FW);
  int skipped = 0;
  while (!use(r, N, 0, FW) && skipped < 100) {
    skipped++;
    connected(r, N, 0, 1, B, false, FW);
  }
  CHECK(skipped == SKIP_LONG);

  // löschen
  clear(r);
  CHECK(!use(r, N, 0, FW));

  printf("%d Prüfungen, %d Fehler\n", checks, fails);
  return fails ? 1 : 0;
}
