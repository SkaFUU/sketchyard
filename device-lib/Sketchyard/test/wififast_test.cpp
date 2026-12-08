// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
// Host-Test sy/wififast.h (A26b/F3): Eintrag für den schnellen WLAN-Wiederanschluss – gültig nur für dieselben
// Zugangsdaten, Zufallsinhalt (Einschalten) und Bitfehler ungültig, kein WLAN-Name im Eintrag.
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

int main() {
  using namespace sy::wfast;
  Rec r;
  memset(&r, 0xA5, sizeof r);  // RTC nach dem Einschalten: Zufall
  CHECK(!valid(r, "Testnetz", 0));

  const uint8_t b[6] = {2, 0, 0, 0, 0, 7};
  save(r, "Testnetz", 0, 6, b);
  CHECK(valid(r, "Testnetz", 0));
  CHECK(r.ch == 6 && !memcmp(r.bssid, b, 6));
  CHECK(!valid(r, "Anderes", 0));   // andere Zugangsdaten (Improv/Hotspot geändert)
  CHECK(!valid(r, "Testnetz", 1));  // anderer Index
  CHECK(!valid(r, "", 0) && !valid(r, nullptr, 0));

  // kein WLAN-Name im Eintrag (nur ein Prüfwert)
  const char* name = "Testnetz";
  bool found = false;
  const uint8_t* p = reinterpret_cast<const uint8_t*>(&r);
  for (size_t i = 0; i + 4 <= sizeof r; i++)
    if (!memcmp(p + i, name, 4)) found = true;
  CHECK(!found);

  // Bitfehler → ungültig
  Rec x = r;
  x.bssid[2] ^= 1;
  CHECK(!valid(x, "Testnetz", 0));
  x = r;
  x.ch = 7;
  CHECK(!valid(x, "Testnetz", 0));

  // ungültiger Kanal / keine BSSID → nichts gespeichert
  save(r, "Testnetz", 0, 0, b);
  CHECK(!valid(r, "Testnetz", 0) && r.magic == 0);
  save(r, "Testnetz", 0, 15, b);
  CHECK(!valid(r, "Testnetz", 0));
  save(r, "Testnetz", 0, 6, nullptr);
  CHECK(!valid(r, "Testnetz", 0));

  // löschen
  save(r, "Testnetz", 0, 11, b);
  CHECK(valid(r, "Testnetz", 0));
  clear(r);
  CHECK(!valid(r, "Testnetz", 0));

  printf("%d Prüfungen, %d Fehler\n", checks, fails);
  return fails ? 1 : 0;
}
