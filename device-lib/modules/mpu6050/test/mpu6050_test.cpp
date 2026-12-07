// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
// Host-Test Modul mpu6050 (SyMPU6050) gegen einen Fake-Chip am Fake-I2C:
// Umrechnung laut Register-Map (±2 g, ±250 °/s, Temperatur), Aufwecken + Einstellungen, ein Lesevorgang
// je Messung, Reset des Chips → wieder aufwecken, Chip weg → nach 3 Fehlern NAN (nie 0), wieder da,
// SDA hängt (alles 0xFF) → Fehler statt Unsinn.
//   cd device-lib/modules/mpu6050/test
//   g++ -std=gnu++17 -Wall -Wextra -I../../../Sketchyard/test/fake -I../../../Sketchyard/src -I../src mpu6050_test.cpp -o /tmp/mpu6050_test && /tmp/mpu6050_test
#include <Arduino.h>
#include <Wire.h>
#include "SketchyardMPU6050.h"

static int fails = 0, checks = 0;
#define CHECK(c)                                                                      \
  do {                                                                                \
    checks++;                                                                         \
    if (!(c)) {                                                                       \
      fails++;                                                                        \
      printf("  FEHLER Zeile %d: %s (t=%lu)\n", __LINE__, #c, (unsigned long)fakeNow); \
    }                                                                                 \
  } while (0)
#define NEAR(a, b, e) CHECK(fabsf((a) - (b)) <= (e))

/** Fake-MPU: schläft nach dem Einschalten (0x6B = 0x40), Messwerte ab 0x3B, WHO_AM_I 0x75 */
struct Mpu : FakeI2cDev {
  int reads = 0;
  Mpu() {
    reg[0x75] = 0x68;
    reg[0x6B] = 0x40;
  }
  void set(uint8_t r, int16_t v) {
    reg[r] = (uint8_t)((uint16_t)v >> 8);
    reg[(uint8_t)(r + 1)] = (uint8_t)v;
  }
  void onRead(uint8_t r) override {
    if (r == 0x3B) reads++;
  }
  void powerCycle() {
    reg[0x6B] = 0x40;
    reg[0x1A] = reg[0x1B] = reg[0x1C] = 0xAA;  // irgendwas: muss neu gesetzt werden
  }
};
static void run(SyMPU6050& s, uint32_t ms) {
  for (uint32_t t = 0; t < ms; t++) {
    fakeNow++;
    s.update(fakeNow);
  }
}

int main() {
  // 1) Umrechnung
  NEAR(SyMPU6050::accel(16384), 1.0f, 1e-6f);
  NEAR(SyMPU6050::accel(-8192), -0.5f, 1e-6f);
  NEAR(SyMPU6050::gyro(131), 1.0f, 1e-6f);
  NEAR(SyMPU6050::gyro(-32768), -250.14f, 0.01f);
  NEAR(SyMPU6050::temp(0), 36.53f, 1e-4f);
  NEAR(SyMPU6050::temp(-3400), 26.53f, 1e-4f);  // Datenblatt: /340 + 36,53

  // 2) erste Messung: aufwecken, Bereiche, Filter, dann 14 Bytes lesen
  Mpu chip;
  chip.set(0x3B, 0);      // ax
  chip.set(0x3D, -8192);  // ay -0,5 g
  chip.set(0x3F, 16384);  // az 1 g (liegt flach)
  chip.set(0x41, -3400);  // 26,53 °C
  chip.set(0x43, 131);    // gx 1 °/s
  chip.set(0x45, -262);   // gy -2 °/s
  chip.set(0x47, 0);      // gz
  fakeI2c()[0x68] = &chip;
  fakeNow = 1000;
  SyMPU6050 s{Wire, 8, 9, 0x68, 1000};
  CHECK(isnan(s.az()) && !s.ok());
  s.update(fakeNow);
  CHECK(chip.reg[0x6B] == 0x01 && chip.reg[0x1A] == 0x03 && chip.reg[0x1B] == 0x00 && chip.reg[0x1C] == 0x00);
  CHECK(s.ok() && chip.reads == 1);
  CHECK(s.ax() == 0.0f);  // 0 ist ein Messwert, kein „kein Wert“
  NEAR(s.ay(), -0.5f, 1e-6f);
  NEAR(s.az(), 1.0f, 1e-6f);
  NEAR(s.gx(), 1.0f, 1e-6f);
  NEAR(s.gy(), -2.0f, 1e-6f);
  CHECK(s.gz() == 0.0f);
  NEAR(s.t(), 26.53f, 1e-4f);

  // 3) Takt: bis zum Intervall Ruhe, keine neue Einrichtung
  int tx = chip.txCount;
  run(s, 999);
  CHECK(chip.reads == 1);
  run(s, 1);
  CHECK(chip.reads == 2 && chip.txCount == tx);
  chip.set(0x3F, -16384);  // umgedreht
  run(s, 1000);
  NEAR(s.az(), -1.0f, 1e-6f);

  // 4) Chip zurückgesetzt (Spannungseinbruch): schläft wieder → neu einrichten, Messung gültig
  chip.powerCycle();
  run(s, 1000);
  CHECK(chip.reg[0x6B] == 0x01 && chip.reg[0x1C] == 0x00 && s.ok() && s.errors() == 0);

  // 5) SDA hängt: alles 0xFF → Fehler, alte Werte bleiben bis zum 3. Fehler
  uint8_t keep[14];
  for (int i = 0; i < 14; i++) keep[i] = chip.reg[0x3B + i], chip.reg[0x3B + i] = 0xFF;
  run(s, 1000);
  CHECK(s.errors() == 1 && s.ok());
  NEAR(s.az(), -1.0f, 1e-6f);
  for (int i = 0; i < 14; i++) chip.reg[0x3B + i] = keep[i];
  run(s, 2500);
  CHECK(s.errors() == 0 && s.ok());

  // 6) Chip weg: nach 3 Fehlern alles NAN (nie 0), wieder da → neu eingerichtet
  chip.present = false;
  run(s, 3000);
  CHECK(!s.ok() && s.errors() == 3 && isnan(s.ax()) && isnan(s.gz()) && isnan(s.t()));
  chip.present = true;
  chip.powerCycle();
  run(s, 2500);
  CHECK(s.ok() && s.errors() == 0 && chip.reg[0x6B] == 0x01);
  CHECK(s.ax() == 0.0f);

  // 7) Lesefehler → Fehler, nächste Runde richtet neu ein
  chip.failRead = true;
  run(s, 1000);
  CHECK(s.errors() == 1);
  chip.failRead = false;
  run(s, 2500);
  CHECK(s.ok() && s.errors() == 0);

  // 8) WHO_AM_I 0x00 (kein MPU, Bus defekt) → nicht einrichten; Nachbau mit 0x72 → geht
  Mpu c2;
  c2.reg[0x75] = 0x00;
  fakeI2c()[0x69] = &c2;
  SyMPU6050 s2{Wire, 8, 9, 0x69, 100};
  s2.update(fakeNow);
  CHECK(!s2.ok() && s2.errors() == 1 && c2.reg[0x6B] == 0x40);
  c2.reg[0x75] = 0x72;
  run(s2, 2500);
  CHECK(s2.ok() && c2.reg[0x6B] == 0x01);

  // 9) Intervall unter 20 ms → 20 ms
  SyMPU6050 s3{Wire, 8, 9, 0x68, 1};
  int r0 = chip.reads;
  run(s3, 100);
  CHECK(chip.reads - r0 == 5);

  printf("mpu6050: %d Prüfungen, %d Fehler\n", checks, fails);
  return fails ? 1 : 0;
}
