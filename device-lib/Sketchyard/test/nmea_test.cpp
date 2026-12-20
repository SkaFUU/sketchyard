// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
// Host-Test NMEA-Parser (sy/nmea.h).
//   g++ -std=gnu++17 -Wall -Wextra -I../src nmea_test.cpp -o /tmp/nmea_test && /tmp/nmea_test
#include <math.h>
#include <stdio.h>
#include "sy/nmea.h"

static int fails = 0, checks = 0;
#define CHECK(c)                                            \
  do {                                                      \
    checks++;                                               \
    if (!(c)) {                                             \
      fails++;                                              \
      printf("FEHLER %s:%d: %s\n", __FILE__, __LINE__, #c); \
    }                                                       \
  } while (0)
static bool near(double a, double b, double tol = 1e-6) { return fabs(a - b) <= tol; }

/** Satz ohne $ und Prüfsumme → mit beidem (für eigene Testsätze). */
static const char* make(const char* body) {
  static char out[128];
  unsigned x = 0;
  for (const char* p = body; *p; p++) x ^= (unsigned char)*p;
  snprintf(out, sizeof(out), "$%s*%02X\r\n", body, x);
  return out;
}
static bool feedAll(sy::Nmea& n, const char* s) {
  bool r = false;
  for (; *s; s++) r = n.feed(*s) || r;
  return r;
}

static void testClassic() {
  // Lehrbuch-Sätze (NMEA-Referenz), Prüfsummen original
  sy::Nmea n;
  CHECK(feedAll(n, "$GPGGA,123519,4807.038,N,01131.000,E,1,08,0.9,545.4,M,46.9,M,,*47\r\n"));
  CHECK(feedAll(n, "$GPRMC,123519,A,4807.038,N,01131.000,E,022.4,084.4,230394,003.1,W*6A\r\n"));
  const sy::NmeaFix& f = n.fix();
  CHECK(f.valid);
  CHECK(near(f.lat, 48 + 7.038 / 60));
  CHECK(near(f.lon, 11 + 31.0 / 60));
  CHECK(f.sats == 8 && f.quality == 1);
  CHECK(near(f.hdop, 0.9, 1e-4) && near(f.altM, 545.4, 1e-3) && f.hasAlt);
  CHECK(near(f.speedKmh, 22.4 * 1.852, 1e-3) && near(f.course, 84.4, 1e-3));
  CHECK(f.hasTime && f.hour == 12 && f.minute == 35 && f.second == 19);
  CHECK(f.hasDate && f.day == 23 && f.month == 3 && f.year == 1994);
  CHECK(n.sentences() == 2 && n.errors() == 0 && n.updates() == 1);
}

static void testHemispheresAndTalkers() {
  // GN-Talker (Mehrsystem, wie UC6580), NMEA 4.1 mit Modus/Status-Feldern, Süd/West
  sy::Nmea n;
  CHECK(n.parse(make("GNGGA,081500.000,3356.1234,S,01825.5000,W,1,12,0.8,12.5,M,0.0,M,,")));
  CHECK(n.parse(make("GNRMC,081500.000,A,3356.1234,S,01825.5000,W,0.00,0.00,041226,,,A,V")));
  CHECK(n.parse(make("GNGSA,A,3,01,02,03,,,,,,,,,,1.2,0.8,0.9,1")));
  const sy::NmeaFix& f = n.fix();
  CHECK(f.valid && f.dim == 3 && f.sats == 12);
  CHECK(near(f.lat, -(33 + 56.1234 / 60)));
  CHECK(near(f.lon, -(18 + 25.5 / 60)));
  CHECK(f.year == 2026 && f.month == 12 && f.day == 4);
  // BeiDou-/Galileo-Talker werden auch ausgewertet
  sy::Nmea b;
  CHECK(b.parse(make("BDGGA,000001,0100.0000,N,00200.0000,E,1,05,1.0,1.0,M,,M,,")));
  CHECK(b.fix().sats == 5);
}

static void testNoFix() {
  // Typisch beim Start im Haus: Zeit ja, Position leer
  sy::Nmea n;
  CHECK(n.parse(make("GNGGA,081501.000,,,,,0,00,25.5,,,,,,")));
  CHECK(n.parse(make("GNRMC,081501.000,V,,,,,,,041226,,,N,V")));
  const sy::NmeaFix& f = n.fix();
  CHECK(!f.valid && f.sats == 0 && f.quality == 0 && !f.hasAlt);
  CHECK(f.hasTime && f.second == 1 && f.hasDate);
  CHECK(n.errors() == 0);
  // RMC sagt A, GGA aber Qualität 0 → nicht gültig
  CHECK(n.parse(make("GNRMC,081502.000,A,4800.0000,N,01600.0000,E,0,0,041226,,,A,V")));
  CHECK(!n.fix().valid);
  CHECK(n.parse(make("GNGGA,081502.000,4800.0000,N,01600.0000,E,1,04,2.0,200.0,M,,M,,")));
  CHECK(n.fix().valid && near(n.fix().lat, 48) && near(n.fix().lon, 16));
  // Fix verloren
  CHECK(n.parse(make("GNRMC,081503.000,V,,,,,,,041226,,,N,V")));
  CHECK(!n.fix().valid);
}

static void testBroken() {
  sy::Nmea n;
  // falsche Prüfsumme
  CHECK(!feedAll(n, "$GPGGA,123519,4807.038,N,01131.000,E,1,08,0.9,545.4,M,46.9,M,,*48\r\n"));
  // keine Prüfsumme
  CHECK(!feedAll(n, "$GPGGA,123519,4807.038,N,01131.000,E,1,08,0.9,545.4,M,46.9,M,,\r\n"));
  // abgeschnitten: neuer $ mitten im Satz → alter verworfen, neuer zählt
  CHECK(feedAll(n, "$GPGGA,1235$GPGGA,123519,4807.038,N,01131.000,E,1,08,0.9,545.4,M,46.9,M,,*47\n"));
  CHECK(n.fix().sats == 8);
  // überlang
  char big[200];
  memset(big, 'A', sizeof(big));
  big[0] = '$';
  big[sizeof(big) - 2] = '\n';
  big[sizeof(big) - 1] = 0;
  CHECK(!feedAll(n, big));
  // Müll in Feldern: Position bleibt die alte
  CHECK(n.parse(make("GPGGA,123520,48x7.038,N,01131.000,E,1,08,0.9,545.4,M,46.9,M,,")));
  CHECK(near(n.fix().lat, 48 + 7.038 / 60));
  // Minuten >= 60 sind kaputt
  CHECK(n.parse(make("GPGGA,123521,4867.000,N,01131.000,E,1,08,0.9,545.4,M,46.9,M,,")));
  CHECK(near(n.fix().lat, 48 + 7.038 / 60));
  CHECK(n.errors() == 3);
  // unbekannte Sätze zählen als gültig, ändern aber nichts
  CHECK(!n.parse(make("GPGSV,3,1,11,03,03,111,00,04,15,270,00,06,01,010,00,13,06,292,00")));
  CHECK(!n.parse(make("PMTK001,604,3")));
  // Zeichen vor dem ersten $ (Bootmeldung des Moduls) stören nicht
  sy::Nmea m;
  CHECK(feedAll(m, "UC6580 boot ok\r\n$GPGGA,123519,4807.038,N,01131.000,E,1,08,0.9,545.4,M,46.9,M,,*47\r\n"));
  CHECK(m.errors() == 0);
}

// Ausfallmelder: einmal „keine Daten“ bzw. „Bytes ohne Satz“, einmal „wieder da“
static void testWatch() {
  using W = sy::NmeaWatch;
  W w(5000);
  w.start(1000);
  CHECK(w.step(1000, 0, 0) == W::NONE);
  CHECK(w.step(5999, 0, 0) == W::NONE);
  CHECK(w.step(6000, 0, 0) == W::SILENT && w.silent());
  CHECK(w.step(9000, 0, 0) == W::NONE);  // nur einmal
  CHECK(w.step(9100, 9100, 9100) == W::BACK && !w.silent());
  CHECK(w.step(14099, 9100, 9100) == W::NONE);
  // Bytes kommen weiter, aber kein gültiger Satz → Baudrate
  CHECK(w.step(14100, 9100, 14000) == W::GARBAGE);
  CHECK(w.step(20000, 9100, 19000) == W::NONE);
  CHECK(w.step(20100, 20100, 20100) == W::BACK);
  // Neustart des UART (Schlaf/OTA): Wartezeit beginnt neu
  w.start(50000);
  CHECK(w.step(54999, 0, 0) == W::NONE && w.step(55000, 0, 0) == W::SILENT);
  // Überlauf von millis()
  W u(5000);
  u.start(0xFFFFF000u);
  CHECK(u.step(0xFFFFF000u + 4999, 0, 0) == W::NONE);
  CHECK(u.step(0xFFFFF000u + 5000, 0, 0) == W::SILENT);
  CHECK(u.step(100, 100, 100) == W::BACK);
}

int main() {
  testWatch();
  testClassic();
  testHemispheresAndTalkers();
  testNoFix();
  testBroken();
  printf("%d Prüfungen, %d Fehler\n", checks, fails);
  return fails ? 1 : 0;
}
