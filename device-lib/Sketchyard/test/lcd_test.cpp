// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
// Host-Test Text-LCD (sy/lcd.h, SyLcd) mit einem nachgebildeten HD44780 hinter dem PCF8574 (fake/Wire.h).
//   g++ -std=gnu++17 -Wall -Wextra -Ifake -I../src lcd_test.cpp -o lcd_test && ./lcd_test
//   g++ -std=gnu++17 -Wall -Wextra -Ifakeha -Ifake -I../src -DSY_HA=1 lcd_test.cpp -o lcd_test_ha && ./lcd_test_ha
#include <Arduino.h>
#include <Wire.h>
#include <string>
#include "SketchyardIO.h"
#include "SketchyardLCD.h"

static int fails = 0, checks = 0;
#define CHECK(cond)                                                                        \
  do {                                                                                     \
    ++checks;                                                                              \
    if (!(cond)) {                                                                         \
      ++fails;                                                                             \
      printf("  FEHLER Zeile %d: %s (t=%lu)\n", __LINE__, #cond, (unsigned long)fakeNow); \
    }                                                                                      \
  } while (0)

// HD44780 im 4-Bit-Betrieb hinter dem Rucksack: übernimmt das Halbbyte an der fallenden E-Flanke.
struct FakeLcd : FakeI2cDev {
  sy::LcdMap m;
  explicit FakeLcd(uint8_t pinmap = 0) : m(sy::lcdMap(pinmap)) { reset(); }
  uint8_t ddram[128];
  uint8_t addr = 0, last = 0, hi = 0;
  bool mode8 = true, half = false, bl = false, on = false;
  int clears = 0, chars = 0, cmds = 0, tx = 0, rw = 0;
  uint32_t nibAt[8] = {};
  int nibs = 0;
  std::string inits;  // Halbbytes im 8-Bit-Modus (Einrichten)
  uint8_t latch = 0xFF;  // Ausgänge des PCF8574 (nach dem Einschalten alle high)
  bool blReadsLow = true;  // Beleuchtungs-Pin hängt an einer Transistor-Basis: liest LOW
  int reads = 0;
  void onRead(uint8_t r) override {
    reads++;
    reg[r] = blReadsLow ? (uint8_t)(latch & ~(1u << m.bl)) : latch;
  }
  void reset() {
    memset(ddram, '#', sizeof(ddram));  // Reste der alten Firmware
    latch = 0xFF;
    mode8 = true;
    half = false;
    on = false;
    nibs = 0;
    inits.clear();
  }
  bool onRaw(const uint8_t* d, uint8_t n) override {
    tx++;
    for (uint8_t i = 0; i < n; i++) {
      uint8_t b = d[i];
      bl = b & (1u << m.bl);
      if (b & (1u << m.rw)) rw++;
      bool eWas = last & (1u << m.en), eNow = b & (1u << m.en);
      if (eWas && !eNow) nibble((last >> m.d4) & 0x0F, last & (1u << m.rs));
      last = b;
      latch = b;
    }
    return true;
  }
  void nibble(uint8_t nib, bool rs) {
    if (nibs < 8) nibAt[nibs] = fakeNow;
    nibs++;
    if (mode8) {
      inits += (char)('0' + nib);
      if (nib == 0x2) {
        mode8 = false;
        half = false;
      }
      return;
    }
    if (!half) {
      hi = nib;
      half = true;
      return;
    }
    half = false;
    uint8_t v = (uint8_t)(hi << 4 | nib);
    if (rs) {
      ddram[addr & 0x7F] = v;
      addr = sy::lcdNextAddr(addr);
      chars++;
      return;
    }
    cmds++;
    if (v == 0x01) clears++;
    if (v & 0x80) addr = v & 0x7F;
    if ((v & 0xF8) == 0x08) on = v & 0x04;
  }
  std::string row(uint8_t r, uint8_t cols) const {
    std::string s;
    for (uint8_t c = 0; c < cols; c++) s += (char)ddram[sy::lcdRowAddr(r, cols) + c];
    return s;
  }
};

static std::string notes;
static void note(const char* m) {
  notes += m;
  notes += '\n';
}
static void fresh(FakeLcd& chip, uint8_t addr = 0x27) {
  fakeReset();
  fakeNow = 1000;
  fakeMicros = 0;
  sy::IoItem::first() = nullptr;
  sy::Expander::first() = nullptr;
  sy::ioStarted() = false;
  sy::ioNote() = note;
  notes.clear();
  fakeI2c().clear();
  fakeI2c()[addr] = &chip;
}
static void tick(uint32_t ms) {
  for (uint32_t t = 0; t < ms; t++) {
    fakeNow++;
    fakeMicros += 1000;
    sy::ioLoopAll();
  }
}
static std::string pad(const char* s, size_t n) {
  std::string r(s);
  r.resize(n, ' ');
  return r;
}

// ---- Kern ----
static void testCore() {
  sy::LcdMap s = sy::lcdMap(0), a = sy::lcdMap(1);
  uint8_t b[4];
  sy::lcdByte(s, 0x41, true, true, b);  // 'A' = 0100 0001
  CHECK(b[0] == (0x40 | 0x04 | 0x08 | 0x01) && b[1] == (0x40 | 0x08 | 0x01));
  CHECK(b[2] == (0x10 | 0x04 | 0x08 | 0x01) && b[3] == (0x10 | 0x08 | 0x01));
  sy::lcdByte(a, 0x41, true, false, b);  // alt: D4–D7 = P0–P3, E = P4, RS = P6, BL = P7
  CHECK(b[0] == (0x04 | 0x10 | 0x40) && b[1] == (0x04 | 0x40) && b[2] == (0x01 | 0x10 | 0x40));
  CHECK(sy::lcdPort(s, 0, false, false) == 0 && sy::lcdPort(a, 0, false, true) == 0x80);
  CHECK(sy::lcdRowAddr(0, 20) == 0x00 && sy::lcdRowAddr(1, 20) == 0x40 && sy::lcdRowAddr(2, 20) == 0x14 && sy::lcdRowAddr(3, 20) == 0x54);
  CHECK(sy::lcdRowAddr(1, 16) == 0x40);
  CHECK(sy::lcdNextAddr(0x13) == 0x14 && sy::lcdNextAddr(0x27) == 0x40 && sy::lcdNextAddr(0x67) == 0x00);
  // UTF-8 → A00
  const char* p = "aä€";
  CHECK(sy::utf8Next(p) == 'a' && sy::utf8Next(p) == 0xE4 && sy::utf8Next(p) == 0x20AC && sy::utf8Next(p) == 0);
  p = "\xC3";  // abgeschnitten
  CHECK(sy::utf8Next(p) == 0xFFFD);
  CHECK(sy::lcdGlyph(0xE4, false) == 0xE1 && sy::lcdGlyph(0xC4, false) == 0xE1);  // ä, Ä → ä
  CHECK(sy::lcdGlyph(0xF6, false) == 0xEF && sy::lcdGlyph(0xFC, false) == 0xF5 && sy::lcdGlyph(0xDF, false) == 0xE2);
  CHECK(sy::lcdGlyph(0xB0, false) == 0xDF && sy::lcdGlyph(0xB5, false) == 0xE4 && sy::lcdGlyph(0x20AC, false) == '?');
  CHECK(sy::lcdGlyph(0xC4, true) == 0xC4 && sy::lcdGlyph(0xB0, true) == 0xB0 && sy::lcdGlyph(0x20AC, true) == '?');
  CHECK(sy::lcdUnglyph(0xE1, false) == 0xE4 && sy::lcdUnglyph(0xDF, false) == 0xB0 && sy::lcdUnglyph(0x7F, false) == '?');
  // Puffer: abschneiden, auffüllen, Diff
  sy::LcdBuf f;
  f.setup(16, 2, false);
  for (int i = 0; i < 32; i++) {
    CHECK(f.next() == i);
    f.done(i, f.want(i));
  }
  CHECK(f.next() == -1);
  f.takeChanged();
  f.put(0, 0, "Hallo", true);
  CHECK(f.next() == 0 && f.takeChanged() == 1);
  f.put(1, 14, "abcdef", false);  // abgeschnitten nach 2 Zeichen
  char t[41];
  f.rowText(1, t);
  CHECK(std::string(t) == pad("", 14) + "ab");
  f.put(0, 0, "Grüße 21°C", true);
  f.rowText(0, t);
  CHECK(std::string(t) == "Grüße 21°C");
  f.put(0, 0, "ÄÖÜ", true);
  f.rowText(0, t);
  CHECK(std::string(t) == "äöü");  // A00 hat keine großen Umlaute
}

// ---- Einrichten ohne delay(), kein Clear ----
static void testInit() {
  FakeLcd chip;
  fresh(chip);
  SyLcd lcd{Wire, 21, 22, 0x27};
  sy::ioBeginAll();
  tick(49);
  CHECK(chip.nibs == 0 && !lcd.online());
  tick(30);
  CHECK(lcd.online() && chip.inits == "3332" && !chip.mode8);
  CHECK(chip.nibAt[1] - chip.nibAt[0] >= 5);  // ≥ 4,1 ms zwischen dem 1. und 2. 0x3
  CHECK(chip.nibAt[2] - chip.nibAt[1] >= 2);  // Uhr ≥ 2 ms = sicher ≥ 1 ms (≥ 100 µs nötig)
  CHECK(chip.on && chip.clears == 0 && chip.rw == 0 && chip.bl);
  tick(20);
  CHECK(chip.row(0, 16) == pad("", 16) && chip.row(1, 16) == pad("", 16));  // Reste überschrieben
  CHECK(notes.empty());
}

// ---- Nur Geänderte schreiben, je Zeichen eine Übertragung mit 4 Bytes ----
static void testDiff() {
  FakeLcd chip;
  fresh(chip);
  SyLcd lcd{Wire, 21, 22, 0x27};
  sy::ioBeginAll();
  tick(100);
  lcd.print(0, "Hallo %d", 7);
  tick(5);
  CHECK(chip.row(0, 16) == pad("Hallo 7", 16));
  int c0 = chip.chars, t0 = chip.tx;
  lcd.print(0, "Hallo %d", 7);  // gleich: nichts
  tick(5);
  CHECK(chip.chars == c0 && chip.tx == t0);
  lcd.print(0, "Hallo 8");  // ein Zeichen: Cursor setzen + Zeichen
  tick(5);
  CHECK(chip.chars == c0 + 1 && chip.tx == t0 + 2);
  lcd.print(1, 13, "%3d", 42);  // nur Spalte 13–15
  lcd.print(0, 0, "J");         // print(0, 0, …) = Zeile/Spalte, nicht Format
  tick(5);
  CHECK(chip.row(1, 16) == pad("", 13) + " 42" && chip.row(0, 16) == pad("Jallo 8", 16));
  lcd.print(0, "Ein sehr langer Text");  // abgeschnitten
  tick(10);
  CHECK(chip.row(0, 16) == "Ein sehr langer ");
  int clr = chip.chars;
  lcd.clear();
  tick(10);
  CHECK(chip.row(0, 16) == pad("", 16) && chip.row(1, 16) == pad("", 16));
  CHECK(chip.chars - clr == 13 + 2);  // nur nicht-leere Zellen: "Ein sehr langer" 13, " 42" 2
  CHECK(chip.clears == 0);
}

// ---- Zeitbudget: höchstens 8 Zeichen je loop() ----
static void testBudget() {
  FakeLcd chip;
  fresh(chip);
  SyLcd lcd{Wire, 21, 22, 0x27, SyLcd::S20x4};
  sy::ioBeginAll();
  tick(200);
  for (uint8_t r = 0; r < 4; r++) lcd.print(r, "ABCDEFGHIJKLMNOPQRST");
  int c0 = chip.chars;
  fakeNow++;
  sy::ioLoopAll();
  CHECK(chip.chars - c0 == 8);
  tick(20);
  CHECK(chip.row(2, 20) == "ABCDEFGHIJKLMNOPQRST" && chip.row(3, 20) == "ABCDEFGHIJKLMNOPQRST");
  // Zeile 0 Ende → DDRAM springt auf 0x14 (Zeile 2): der Cursor wird gesetzt, nichts landet falsch
  CHECK(chip.row(0, 20) == "ABCDEFGHIJKLMNOPQRST" && chip.row(1, 20) == "ABCDEFGHIJKLMNOPQRST");
}

// ---- Umlaute A00/A02 bis ins Display ----
static void testCharset() {
  FakeLcd chip;
  fresh(chip);
  SyLcd lcd{Wire, 21, 22, 0x27, SyLcd::S16x2, SyLcd::STANDARD, false, SyLcd::A00};
  sy::ioBeginAll();
  tick(100);
  lcd.print(0, "Ü 21°C µ€");
  tick(5);
  std::string want = std::string("\xF5 21\xDF") + "C \xE4?";
  CHECK(chip.row(0, 16) == pad(want.c_str(), 16));
  FakeLcd c2;
  fresh(c2);
  SyLcd l2{Wire, 21, 22, 0x27, SyLcd::S16x2, SyLcd::STANDARD, false, SyLcd::A02};
  sy::ioBeginAll();
  tick(100);
  l2.print(0, "Ü°");
  tick(5);
  CHECK(c2.row(0, 16) == pad("\xDC\xB0", 16));
}

// ---- Rucksack alt (mjkdz), Beleuchtung aktiv low ----
static void testAltBacklight() {
  FakeLcd chip(1);
  fresh(chip, 0x20);
  SyLcd lcd{Wire, 21, 22, 0x20, SyLcd::S16x2, SyLcd::ALT, true};
  sy::ioBeginAll();
  tick(100);
  CHECK(lcd.online() && !chip.bl);  // an = Bit 0
  lcd.print(1, "alt");
  tick(5);
  CHECK(chip.row(1, 16) == pad("alt", 16));
  lcd.backlight(false);
  tick(2);
  CHECK(chip.bl);
  FakeLcd c2;
  fresh(c2);
  SyLcd l2{Wire, 21, 22};
  sy::ioBeginAll();
  tick(100);
  CHECK(c2.bl);
  l2.backlight(false);
  tick(2);
  CHECK(!c2.bl && !l2.backlight());
}

// ---- Rucksack weg/zurück: einmal ins Log, alle 5 s neu, danach alles neu geschrieben ----
static void testOffline() {
  FakeLcd chip;
  fresh(chip);
  chip.present = false;
  SyLcd lcd{Wire, 21, 22, 0x27};
  sy::ioBeginAll();
  tick(3000);
  CHECK(notes == "LCD 0x27: no answer - wiring/address?\n" && !lcd.online());
  lcd.print(0, "da");
  tick(5000);
  CHECK(notes == "LCD 0x27: no answer - wiring/address?\n");  // nur einmal
  chip.present = true;
  tick(5200);
  CHECK(lcd.online() && notes.find("answers again") != std::string::npos);
  CHECK(chip.row(0, 16) == pad("da", 16) && chip.row(1, 16) == pad("", 16));
  // im Betrieb abgezogen, neu (leer) gesteckt
  chip.present = false;
  lcd.print(1, "weg");
  tick(10);
  CHECK(!lcd.online());
  chip.reset();
  chip.present = true;
  tick(5200);
  CHECK(lcd.online() && chip.inits == "3332");
  CHECK(chip.row(0, 16) == pad("da", 16) && chip.row(1, 16) == pad("weg", 16));
}

// ---- M1: neu gesteckt mit unverändertem Inhalt (kein Schreibfehler): Rücklesen 1×/s erkennt es ----
static void testReplug() {
  for (uint8_t pinmap = 0; pinmap < 2; pinmap++) {
    FakeLcd chip(pinmap);
    fresh(chip);
    SyLcd lcd{Wire, 21, 22, 0x27, SyLcd::S16x2, (SyLcd::Pinmap)pinmap, pinmap == 1};
    sy::ioBeginAll();
    tick(100);
    lcd.print(0, "Temp 21");
    lcd.print(1, "ok");
    tick(20);
    CHECK(lcd.online() && chip.row(0, 16) == pad("Temp 21", 16));
    // Ruhe: Rücklesen findet das geschriebene Byte (Beleuchtungs-Bit liest LOW) → nichts neu
    int r0 = chip.reads, c0 = chip.chars;
    tick(5000);
    CHECK(chip.reads - r0 >= 4 && chip.reads - r0 <= 6);  // ≈ 1×/s
    CHECK(chip.chars == c0 && chip.inits == "3332" && notes.empty());
    // abgezogen und sofort wieder gesteckt: PCF 0xFF, HD44780 im 8-Bit-Modus mit Müll
    chip.reset();
    tick(1100);
    CHECK(lcd.online() && chip.inits == "3332" && !chip.mode8);
    tick(20);
    CHECK(chip.row(0, 16) == pad("Temp 21", 16) && chip.row(1, 16) == pad("ok", 16));
    CHECK(notes == "LCD 0x27: plugged in again - set up anew\n");
    // abgezogen ohne Schreiben: Lesen ohne Antwort → offline, einmal ins Log
    notes.clear();
    chip.present = false;
    tick(1100);
    CHECK(!lcd.online() && notes == "LCD 0x27: no answer - wiring/address?\n");
    chip.reset();
    chip.present = true;
    tick(5200);
    tick(20);
    CHECK(lcd.online() && chip.row(0, 16) == pad("Temp 21", 16) && chip.row(1, 16) == pad("ok", 16));
  }
  // Beleuchtungs-Pin liest high (anderer Rucksack): genauso still
  FakeLcd chip;
  chip.blReadsLow = false;
  fresh(chip);
  SyLcd lcd{Wire, 21, 22, 0x27};
  sy::ioBeginAll();
  tick(100);
  int r0 = chip.reads;
  tick(3000);
  CHECK(chip.reads > r0 && notes.empty() && lcd.online());
  // anderes Bit als geschrieben (Störung am Port): neu einrichten wie nach dem Stecken
  lcd.print(0, "x");
  tick(20);
  int c1 = chip.chars;
  chip.latch ^= 0x10;
  tick(1100);
  tick(20);
  CHECK(lcd.online() && chip.chars - c1 == 32 && notes == "LCD 0x27: plugged in again - set up anew\n");
}

#if SY_HA
struct TText : HaText {
  using HaText::HaText;
  using HaText::command;
};
struct TSwitch : HaSwitch {
  using HaSwitch::HaSwitch;
  using HaSwitch::command;
};
// HA: Text je Zeile (letzter Schreiber gilt), Bericht höchstens 1×/s, Beleuchtungs-Schalter
static void testHa() {
  FakeLcd chip;
  fresh(chip);
  SyLcd lcd{Wire, 21, 22, 0x27, SyLcd::S16x2};
  TText l1{"lcd_l1"}, l2{"lcd_l2"}, l3{"lcd_l3"};
  TSwitch bl{"lcd_bl"};
  lcd.attachL1(l1);
  lcd.attachL2(l2);
  lcd.attachL3(l3);  // 16x2: keine 3. Zeile – bleibt unverbunden
  lcd.attachBacklight(bl);
  sy::ioBeginAll();
  tick(100);
  l1.command("st", "Grüße aus HA", false);
  tick(5);
  CHECK(chip.row(0, 16) == pad("Gr\xF5\xE2" "e aus HA", 16));
  tick(1000);
  CHECK(!strcmp(l1.getCurrentState(), "Grüße aus HA"));
  lcd.print(0, "Sketch %d", 1);  // Sketch schreibt danach: gewinnt
  tick(1001);
  CHECK(chip.row(0, 16) == pad("Sketch 1", 16) && !strcmp(l1.getCurrentState(), "Sketch 1"));
  lcd.print(0, "Sketch 2");
  tick(10);
  CHECK(!strcmp(l1.getCurrentState(), "Sketch 1"));  // höchstens 1×/s
  tick(1000);
  CHECK(!strcmp(l1.getCurrentState(), "Sketch 2"));
  l3.command("st", "x", false);  // ohne Wirkung
  bl.command("st", "OFF", false);
  tick(2);
  CHECK(!chip.bl && !lcd.backlight() && !bl.getCurrentState());
  lcd.backlight(true);
  tick(1100);
  CHECK(chip.bl && bl.getCurrentState());
}
#endif

int main() {
  testCore();
  testInit();
  testDiff();
  testBudget();
  testCharset();
  testAltBacklight();
  testOffline();
  testReplug();
#if SY_HA
  testHa();
#endif
  printf("lcd_test: %d/%d ok\n", checks - fails, checks);
  return fails ? 1 : 0;
}
