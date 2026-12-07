// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
// Host-Test Modul ads1115 (SyADS1115) gegen einen Fake-Chip am Fake-I2C:
// Config-Wort laut Datenblatt (MUX, PGA, Single-Shot, 128 SPS, Komparator aus), Umrechnung je Bereich,
// Kanal für Kanal ohne delay (9 ms), Kanal über dem Bereich → nur dieser NAN, „noch nicht fertig“,
// Chip weg → nach 3 Fehlern NAN und ok() false (nie 0), wieder da.
//   cd device-lib/modules/ads1115/test
//   g++ -std=gnu++17 -Wall -Wextra -I../../../Sketchyard/test/fake -I../../../Sketchyard/src -I../src ads1115_test.cpp -o /tmp/ads1115_test && /tmp/ads1115_test
#include <Arduino.h>
#include <Wire.h>
#include "SketchyardADS1115.h"

static int fails = 0, checks = 0;
#define CHECK(c)                                                                      \
  do {                                                                                \
    checks++;                                                                         \
    if (!(c)) {                                                                       \
      fails++;                                                                        \
      printf("  FEHLER Zeile %d: %s (t=%lu)\n", __LINE__, #c, (unsigned long)fakeNow); \
    }                                                                                 \
  } while (0)
#define NEAR(a, b) CHECK(fabsf((a) - (b)) <= 0.0005f)

/**
 * Fake-ADS1115 mit 16-Bit-Registern: Zeiger 0 = Wandlung, 1 = Config. Schreiben auf 0x01 startet die
 * Wandlung des Kanals aus MUX; „fertig“ (OS=1) erst nach busyReads Lesungen der Config.
 */
struct Ads16 : FakeI2cDev {
  int16_t in[4] = {0, 0, 0, 0};  // Rohwerte je Kanal
  uint16_t cfg = 0x8583, conv = 0;
  int starts = 0, busyReads = 0, busyLeft = 0;
  uint16_t lastCfg() const { return cfg | 0x8000; }
  void onWrite(uint8_t r, const uint8_t* d, uint8_t len) override {
    if (r != 0x01 || len < 2) return;
    cfg = (uint16_t)(d[0] << 8 | d[1]) & 0x7FFF;  // OS=0: wandelt
    starts++;
    int ch = ((cfg >> 12) & 7) - 4;
    conv = (uint16_t)(ch >= 0 ? in[ch] : 0);
    busyLeft = busyReads;
  }
  void onRead(uint8_t r) override {
    uint16_t v = conv;
    if (r == 0x01) {
      if (busyLeft > 0) busyLeft--;
      v = busyLeft ? cfg : (uint16_t)(cfg | 0x8000);
    }
    reg[r] = (uint8_t)(v >> 8);
    reg[(uint8_t)(r + 1)] = (uint8_t)v;
  }
};
static void run(SyADS1115& s, uint32_t ms) {
  for (uint32_t t = 0; t < ms; t++) {
    fakeNow++;
    s.update(fakeNow);
  }
}

int main() {
  // 1) Config-Wort: OS=1, MUX=100+ch, PGA, MODE=1, DR=100 (128 SPS), COMP_QUE=11
  CHECK(SyADS1115::configFor(0, SyAdsGain::FS4096) == 0xC383);
  CHECK(SyADS1115::configFor(3, SyAdsGain::FS6144) == 0xF183);
  CHECK(SyADS1115::configFor(1, SyAdsGain::FS2048) == 0xD583);
  CHECK(SyADS1115::configFor(2, SyAdsGain::FS1024) == 0xE783);
  // 2) Umrechnung: Vollausschlag / 32768
  NEAR(SyADS1115::toVolts(16384, SyAdsGain::FS4096), 2.048f);
  NEAR(SyADS1115::toVolts(8000, SyAdsGain::FS6144), 1.5f);
  NEAR(SyADS1115::toVolts(-100, SyAdsGain::FS2048), -0.00625f);
  NEAR(SyADS1115::toVolts(32000, SyAdsGain::FS1024), 1.0f);
  CHECK(isnan(SyADS1115::toVolts(32767, SyAdsGain::FS4096)));  // über dem Bereich
  CHECK(isnan(SyADS1115::toVolts(-32768, SyAdsGain::FS4096)));

  // 3) Ablauf am Bus
  Ads16 chip;
  chip.in[0] = 8192;    // 1,024 V bei ±4,096 V
  chip.in[1] = 16384;   // 2,048 V
  chip.in[2] = 0;       // 0 V – gültig, nicht „kein Wert“
  chip.in[3] = 24576;   // 3,072 V
  fakeI2c()[0x48] = &chip;
  fakeNow = 1000;
  SyADS1115 s{Wire, 8, 9, 0x48, SyAdsGain::FS4096, 1000};
  CHECK(isnan(s.a0()) && !s.ok());
  s.update(fakeNow);
  CHECK(chip.starts == 1 && ((chip.lastCfg() >> 12) & 7) == 4);
  run(s, 8);
  CHECK(chip.starts == 1);  // vor 9 ms nicht gelesen
  run(s, 1);
  CHECK(chip.starts == 2 && ((chip.lastCfg() >> 12) & 7) == 5);  // Kanal 1 gestartet
  CHECK(isnan(s.a0()));                                         // Werte erst nach der ganzen Runde
  run(s, 27);
  CHECK(s.ok() && chip.starts == 4);
  NEAR(s.a0(), 1.024f);
  NEAR(s.a1(), 2.048f);
  CHECK(s.a2() == 0.0f);
  NEAR(s.a3(), 3.072f);
  NEAR(s.channel(3), 3.072f);
  CHECK(isnan(s.channel(4)));
  run(s, 950);
  CHECK(chip.starts == 4);  // bis zum Intervall Ruhe
  run(s, 14);
  CHECK(chip.starts == 5);  // nach 1000 ms die nächste Runde
  run(s, 36);

  // 4) ein Kanal über dem Bereich: nur er NAN, Chip bleibt ok
  chip.in[2] = 32767;
  run(s, 1000);
  CHECK(s.ok() && isnan(s.a2()) && !isnan(s.a1()) && s.errors() == 0);
  chip.in[2] = 0;

  // 5) Wandlung noch nicht fertig: etwas länger warten, dann lesen
  chip.busyReads = 2;
  run(s, 1000);
  CHECK(s.ok() && s.errors() == 0);
  NEAR(s.a3(), 3.072f);
  // nie fertig → Fehler statt ewigem Warten
  chip.busyReads = 1000;
  run(s, 1000);
  CHECK(s.errors() == 1);
  chip.busyReads = 0;

  // 6) Chip weg: Werte bleiben bis zum 3. Fehler, dann NAN (nie 0)
  run(s, 2600);
  CHECK(s.ok() && s.errors() == 0);
  chip.present = false;
  run(s, 1000);
  CHECK(s.errors() == 1 && s.ok());
  run(s, 1000);  // 2. Fehler (Abstand 1 s: kürzer als die Pause 2,5 s, also im normalen Takt)
  CHECK(s.ok() && s.errors() == 2);
  run(s, 1000);
  CHECK(!s.ok() && isnan(s.a0()) && isnan(s.a2()) && s.errors() == 3);
  // wieder da
  chip.present = true;
  run(s, 2500 + 40);
  CHECK(s.ok() && s.errors() == 0);
  CHECK(s.a2() == 0.0f);

  // 7) Lesefehler mitten in der Runde → Fehler, Runde beginnt neu
  chip.failRead = true;
  run(s, 1000);
  CHECK(s.errors() == 1);
  chip.failRead = false;
  run(s, 2600);
  CHECK(s.ok() && s.errors() == 0);

  // 8) zweiter Chip an 0x49 mit ±6,144 V, unabhängig vom ersten
  Ads16 c2;
  c2.in[0] = 8000;
  fakeI2c()[0x49] = &c2;
  SyADS1115 s2{Wire, 8, 9, 0x49, SyAdsGain::FS6144, 1000};
  s2.update(fakeNow);
  CHECK(((c2.lastCfg() >> 9) & 7) == 0);
  run(s2, 40);
  NEAR(s2.a0(), 1.5f);

  printf("ads1115: %d Prüfungen, %d Fehler\n", checks, fails);
  return fails ? 1 : 0;
}
