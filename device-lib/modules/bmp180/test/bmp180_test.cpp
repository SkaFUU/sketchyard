// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
// Host-Test Modul bmp180 (SyBMP180) gegen einen Fake-Chip am Fake-I2C:
// Datenblatt-Beispiel (15,0 °C / 699,64 hPa), Ablauf ohne delay (5 ms / 8 ms), OSS 1 im Steuerbyte,
// falsche Chip-ID, Sensor weg → nach 3 Fehlern NAN und ok() false (nie 0), wieder da → Kalibrierung neu.
//   cd device-lib/modules/bmp180/test
//   g++ -std=gnu++17 -Wall -Wextra -I../../../Sketchyard/test/fake -I../../../Sketchyard/src -I../src bmp180_test.cpp -o /tmp/bmp180_test && /tmp/bmp180_test
#include <Arduino.h>
#include <Wire.h>
#include "SketchyardBMP180.h"

static int fails = 0, checks = 0;
#define CHECK(c)                                                                      \
  do {                                                                                \
    checks++;                                                                         \
    if (!(c)) {                                                                       \
      fails++;                                                                        \
      printf("  FEHLER Zeile %d: %s (t=%lu)\n", __LINE__, #c, (unsigned long)fakeNow); \
    }                                                                                 \
  } while (0)
#define NEAR(a, b, d) CHECK(fabsf((a) - (b)) <= (d))

// Datenblatt BMP180 (BST-BMP180-DS000), Kapitel 3.5: Beispielwerte
static const SyBMP180::Cal DS = {408, -72, -14383, 32741, 32757, 23153, 6190, 4, -32768, -8711, 2868};
static const int32_t DS_UT = 27898, DS_UP0 = 23843;  // UP bei oss 0

/** Fake-BMP180: Kalibrierung im EEPROM, Messung startet über 0xF4, Ergebnis in 0xF6.. */
struct FakeBmp : FakeI2cDev {
  int32_t ut = DS_UT, upRaw = 0;  // upRaw = 19-Bit-Rohwert (oss 1: UP << 7)
  uint8_t lastCmd = 0;
  int calReads = 0;
  FakeBmp() {
    reg[0xD0] = 0x55;
    const int16_t* w = reinterpret_cast<const int16_t*>(&DS);
    for (int i = 0; i < 11; i++) {
      reg[0xAA + 2 * i] = (uint8_t)((uint16_t)w[i] >> 8);
      reg[0xAA + 2 * i + 1] = (uint8_t)w[i];
    }
    upRaw = DS_UP0 << 8;  // oss 0: UP = raw >> 8
  }
  void onWrite(uint8_t r, const uint8_t* d, uint8_t len) override {
    FakeI2cDev::onWrite(r, d, len);
    if (r != 0xF4) return;
    lastCmd = d[0];
    if (d[0] == 0x2E) {
      reg[0xF6] = (uint8_t)(ut >> 8);
      reg[0xF7] = (uint8_t)ut;
    } else {
      reg[0xF6] = (uint8_t)(upRaw >> 16);
      reg[0xF7] = (uint8_t)(upRaw >> 8);
      reg[0xF8] = (uint8_t)upRaw;
    }
  }
  void onRead(uint8_t r) override {
    if (r == 0xAA) calReads++;
  }
};

static void run(SyBMP180& s, uint32_t ms) {
  for (uint32_t t = 0; t < ms; t++) {
    fakeNow++;
    s.update(fakeNow);
  }
}

int main() {
  // 1) Formel: Datenblatt-Beispiel exakt (oss 0)
  {
    float t, p;
    SyBMP180::compute(DS, DS_UT, DS_UP0, 0, t, p);
    NEAR(t, 15.0f, 0.001f);
    NEAR(p, 699.64f, 0.001f);
  }

  // 2) Ablauf am Bus: OSS 1, keine Werte vor dem Ende, Abstand 10 s
  FakeBmp chip;
  fakeI2c()[0x77] = &chip;
  // gleicher Druck wie im Beispiel bei oss 1: UP (17 Bit) = 2 × 23843 → Rohwert << 7
  chip.upRaw = (DS_UP0 * 2) << 7;
  fakeNow = 1000;
  SyBMP180 s{Wire, 21, 22, 0x77, 10000};
  CHECK(isnan(s.t()) && isnan(s.p()) && !s.ok());
  s.update(fakeNow);
  CHECK(chip.lastCmd == 0x2E);  // Temperatur gestartet
  CHECK(chip.calReads == 1);
  run(s, 4);
  CHECK(chip.lastCmd == 0x2E);  // vor 5 ms nichts weiter
  run(s, 1);
  CHECK(chip.lastCmd == 0x74);  // Druck mit OSS 1 (0x34 + 1 << 6)
  CHECK(isnan(s.t()));
  run(s, 7);
  CHECK(isnan(s.t()));  // vor 8 ms nicht gelesen
  run(s, 1);
  CHECK(s.ok());
  NEAR(s.t(), 15.0f, 0.001f);
  // oss 1 rechnet mit halbem Faktor: Ergebnis nahe am Beispiel (Rundung der Formel)
  NEAR(s.p(), 699.64f, 0.05f);
  printf("  oss1: %.2f °C %.2f hPa\n", s.t(), s.p());
  int tx = chip.txCount;
  run(s, 9000);
  CHECK(chip.txCount == tx);  // bis zum Intervall keine neue Messung
  run(s, 1000 + 20);
  CHECK(chip.txCount == tx + 2);  // nächste Messung: Temperatur + Druck
  CHECK(chip.calReads == 1);      // Kalibrierung nur einmal

  // 3) Sensor weg: Werte bleiben bis zum 3. Fehler, dann NAN, nie 0
  chip.present = false;
  run(s, 10000);  // 1. Fehler
  CHECK(s.ok() && !isnan(s.t()));
  run(s, 2500);  // 2. (Wiederholung nach 2,5 s)
  CHECK(s.ok());
  run(s, 2500);  // 3.
  CHECK(!s.ok() && isnan(s.t()) && isnan(s.p()) && s.errors() == 3);

  // 4) wieder da: Kalibrierung neu gelesen, Werte wieder gültig
  chip.present = true;
  run(s, 2500 + 20);
  CHECK(chip.calReads == 2);
  CHECK(s.ok() && s.errors() == 0);
  NEAR(s.t(), 15.0f, 0.001f);

  // 5) falsche Chip-ID (z. B. BMP280 mit 0x58 auf 0x77): nie ok, keine Messung gestartet
  {
    FakeBmp other;
    other.reg[0xD0] = 0x58;
    fakeI2c()[0x76] = &other;
    SyBMP180 x{Wire, 21, 22, 0x76, 1000};
    for (int i = 0; i < 4; i++) run(x, 2600);
    CHECK(!x.ok() && isnan(x.t()) && other.lastCmd == 0);
  }

  // 6) Lesefehler mitten in der Messung → Fehler gezählt, Ablauf beginnt neu
  {
    FakeBmp c2;
    c2.upRaw = (DS_UP0 * 2) << 7;
    fakeI2c()[0x75] = &c2;
    SyBMP180 y{Wire, 21, 22, 0x75, 1000};
    y.update(fakeNow);
    run(y, 6);
    c2.failRead = true;
    run(y, 10);
    CHECK(y.errors() == 1 && isnan(y.t()));
    c2.failRead = false;
    run(y, 2600);
    CHECK(y.ok() && y.errors() == 0);
  }

  // 7) unplausibel (Rohwerte 0xFFFF / 0xFFFFFF wie bei hängendem Bus) → kein Wert
  {
    FakeBmp c3;
    c3.ut = 0xFFFF;
    c3.upRaw = 0xFFFFFF;
    fakeI2c()[0x74] = &c3;
    SyBMP180 z{Wire, 21, 22, 0x74, 1000};
    for (int i = 0; i < 4; i++) run(z, 2600);
    CHECK(!z.ok() && isnan(z.t()) && isnan(z.p()));
  }

  printf("bmp180: %d Prüfungen, %d Fehler\n", checks, fails);
  return fails ? 1 : 0;
}
