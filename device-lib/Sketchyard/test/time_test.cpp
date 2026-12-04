// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
// Host-Test Baustein time: Sonnenzeiten (sy/sun.h) und Sommer-/Winterzeit nach POSIX-Regel.
//   g++ -std=gnu++17 -Wall -Wextra -I../src time_test.cpp -o /tmp/time_test && /tmp/time_test
#include <stdio.h>
#include <stdlib.h>
#include <time.h>
#include "sy/sun.h"

static int fails = 0, checks = 0;
#define CHECK(c)                                                  \
  do {                                                            \
    checks++;                                                     \
    if (!(c)) {                                                   \
      fails++;                                                    \
      printf("FEHLER %s:%d: %s\n", __FILE__, __LINE__, #c);       \
    }                                                             \
  } while (0)

static bool near(int got, int h, int m, int tol = 3) {
  int want = h * 60 + m;
  bool ok = got >= want - tol && got <= want + tol;
  if (!ok) printf("  erwartet %02d:%02d, berechnet %02d:%02d\n", h, m, got / 60, got % 60);
  return ok;
}

static void testSun() {
  // Wien 48.2082 N, 16.3738 O (Almanach-Werte, ±3 min)
  sy::SunTimes s = sy::sunTimes(2026, 6, 21, 48.2082, 16.3738, 120);
  CHECK(near(s.rise, 4, 53));
  CHECK(near(s.set, 20, 58));
  CHECK(near(s.noon, 12, 56));
  s = sy::sunTimes(2026, 12, 21, 48.2082, 16.3738, 60);
  CHECK(near(s.rise, 7, 42));
  CHECK(near(s.set, 16, 3));
  // Polartag/-nacht: Tromsø 69.65 N
  s = sy::sunTimes(2026, 6, 21, 69.65, 18.96, 120);
  CHECK(s.rise == -1 && s.set == -1 && s.noon >= 0);
  s = sy::sunTimes(2026, 12, 21, 69.65, 18.96, 60);
  CHECK(s.rise == -1 && s.set == -1);
  // Südhalbkugel: Sydney 33.87 S, 151.21 O, 21.12. (Sommer, UTC+11)
  s = sy::sunTimes(2026, 12, 21, -33.8688, 151.2093, 660);
  CHECK(near(s.rise, 5, 41));
  CHECK(near(s.set, 20, 5));
  CHECK(sy::dayOfYear(2024, 3, 1) == 61 && sy::dayOfYear(2026, 3, 1) == 60);
}

// Ortszeit zu einem UTC-Zeitpunkt nach POSIX-Regel (wie auf dem Gerät: setenv TZ + localtime)
static int localHM(const char* tz, int y, int mo, int d, int h, int mi) {
  setenv("TZ", "UTC0", 1);
  tzset();
  struct tm u = {};
  u.tm_year = y - 1900;
  u.tm_mon = mo - 1;
  u.tm_mday = d;
  u.tm_hour = h;
  u.tm_min = mi;
  time_t e = timegm(&u);
  setenv("TZ", tz, 1);
  tzset();
  struct tm l;
  localtime_r(&e, &l);
  return l.tm_hour * 100 + l.tm_min;
}

static void testDst() {
  const char* at = "CET-1CEST,M3.5.0,M10.5.0/3";  // so erzeugt die App Europe/Vienna
  // 2026: Sommerzeit ab So 29.03. 01:00 UTC, Ende So 25.10. 01:00 UTC
  CHECK(localHM(at, 2026, 3, 29, 0, 59) == 159);   // 01:59 MEZ
  CHECK(localHM(at, 2026, 3, 29, 1, 0) == 300);    // 03:00 MESZ
  CHECK(localHM(at, 2026, 10, 25, 0, 59) == 259);  // 02:59 MESZ
  CHECK(localHM(at, 2026, 10, 25, 1, 0) == 200);   // 02:00 MEZ
  CHECK(localHM(at, 2026, 7, 1, 12, 0) == 1400);
  CHECK(localHM(at, 2026, 1, 15, 12, 0) == 1300);
  // anderes Jahr, gleiche Regel: 2027 letzter Sonntag im März = 28.03.
  CHECK(localHM(at, 2027, 3, 28, 1, 0) == 300);
  CHECK(localHM(at, 2027, 3, 27, 1, 0) == 200);
  // London und New York (Regeln der App)
  CHECK(localHM("GMT0BST,M3.5.0/1,M10.5.0", 2026, 3, 29, 1, 0) == 200);
  CHECK(localHM("EST5EDT,M3.2.0,M11.1.0", 2026, 3, 8, 7, 0) == 300);
  CHECK(localHM("EST5EDT,M3.2.0,M11.1.0", 2026, 11, 1, 6, 0) == 100);
  // Südhalbkugel (Sommerzeit über den Jahreswechsel)
  CHECK(localHM("AEST-10AEDT,M10.1.0,M4.1.0/3", 2026, 1, 15, 0, 0) == 1100);
  CHECK(localHM("AEST-10AEDT,M10.1.0,M4.1.0/3", 2026, 7, 15, 0, 0) == 1000);
}

int main() {
  testSun();
  testDst();
  printf("%d Prüfungen, %d Fehler\n", checks, fails);
  return fails ? 1 : 0;
}
