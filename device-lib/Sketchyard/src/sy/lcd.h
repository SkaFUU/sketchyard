// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// Kern des Text-LCD (HD44780 über PCF8574-Rucksack) ohne I2C: Bitzuordnung, Halbbytes,
// UTF-8 → Zeichen-ROM (A00/A02), Soll-/Ist-Puffer mit Diff. Host-Test: test/lcd_test.cpp.
#include <stdint.h>
#include <string.h>

namespace sy {

/** Bits des PCF8574 je Rucksack: RS, RW, E, Beleuchtung, D4 (D4–D7 folgen aufeinander). */
struct LcdMap {
  uint8_t rs, rw, en, bl, d4;
};
/** 0 = Standard (HW-061/FC-113, LiquidCrystal_I2C): P0 RS, P1 RW, P2 E, P3 BL, P4–P7 D4–D7.
 *  1 = alt (mjkdz): P6 RS, P5 RW, P4 E, P7 BL, P0–P3 D4–D7. */
inline LcdMap lcdMap(uint8_t pinmap) { return pinmap == 1 ? LcdMap{6, 5, 4, 7, 0} : LcdMap{0, 1, 2, 3, 4}; }

/** Port-Byte ohne E: Halbbyte, RS, Beleuchtung (blOn xor blLow), RW immer 0 (nur schreiben). */
inline uint8_t lcdPort(const LcdMap& m, uint8_t nib, bool rs, bool blBit) {
  uint8_t b = (uint8_t)((nib & 0x0F) << m.d4);
  if (rs) b |= (uint8_t)(1u << m.rs);
  if (blBit) b |= (uint8_t)(1u << m.bl);
  return b;
}
/** Ein Halbbyte = 2 Bytes (E high, E low – das LCD übernimmt an der fallenden Flanke). */
inline void lcdNibble(const LcdMap& m, uint8_t nib, bool rs, bool blBit, uint8_t out[2]) {
  uint8_t b = lcdPort(m, nib, rs, blBit);
  out[0] = (uint8_t)(b | (1u << m.en));
  out[1] = b;
}
/** Ein Befehl/Zeichen = 4 Bytes in einer I2C-Übertragung (oberes, dann unteres Halbbyte). */
inline void lcdByte(const LcdMap& m, uint8_t v, bool rs, bool blBit, uint8_t out[4]) {
  lcdNibble(m, (uint8_t)(v >> 4), rs, blBit, out);
  lcdNibble(m, v, rs, blBit, out + 2);
}

/** DDRAM-Adresse der Zeile (16x2/20x4: 0x00, 0x40, 0x14, 0x54; bei 16 Spalten 0x10/0x50). */
inline uint8_t lcdRowAddr(uint8_t row, uint8_t cols) {
  static const uint8_t a[4] = {0x00, 0x40, 0x14, 0x54};
  uint8_t r = a[row & 3];
  if (cols == 16 && row >= 2) r = (uint8_t)(r - 4);
  return r;
}
/** Nächste DDRAM-Adresse nach einem geschriebenen Zeichen (2-Zeilen-Modus: 0x27 → 0x40, 0x67 → 0x00). */
inline uint8_t lcdNextAddr(uint8_t a) {
  if (a == 0x27) return 0x40;
  if (a == 0x67) return 0x00;
  return (uint8_t)(a + 1);
}

/** Nächster Unicode-Codepunkt aus UTF-8; p rückt weiter. Ungültige Folgen = 0xFFFD. */
inline uint32_t utf8Next(const char*& p) {
  uint8_t c = (uint8_t)*p;
  if (!c) return 0;
  p++;
  if (c < 0x80) return c;
  uint8_t n = (c & 0xE0) == 0xC0 ? 1 : (c & 0xF0) == 0xE0 ? 2 : (c & 0xF8) == 0xF0 ? 3 : 0;
  if (!n) return 0xFFFD;
  uint32_t cp = c & (0x3F >> n);
  for (uint8_t i = 0; i < n; i++) {
    uint8_t d = (uint8_t)*p;
    if ((d & 0xC0) != 0x80) return 0xFFFD;  // abgeschnitten: Rest bleibt für den nächsten Aufruf
    cp = (cp << 6) | (d & 0x3F);
    p++;
  }
  return cp;
}

/** Codepunkt → Zeichen im ROM. A00 (japanisch, häufigste): ä ö ü ß ° µ an ihren Plätzen, Ä/Ö/Ü als
 *  Kleinbuchstaben (keine großen Umlaute im ROM); A02 (europäisch): Latin-1 direkt. Sonst '?'. */
inline uint8_t lcdGlyph(uint32_t cp, bool a02) {
  if (cp >= 0x20 && cp < 0x7F) return (uint8_t)cp;
  if (a02) return cp >= 0xA0 && cp <= 0xFF ? (uint8_t)cp : '?';
  switch (cp) {
    case 0xE4: case 0xC4: return 0xE1;  // ä Ä
    case 0xF6: case 0xD6: return 0xEF;  // ö Ö
    case 0xFC: case 0xDC: return 0xF5;  // ü Ü
    case 0xDF: return 0xE2;              // ß
    case 0xB0: return 0xDF;              // °
    case 0xB5: case 0x3BC: return 0xE4;  // µ (Mikro, griechisches My)
  }
  return '?';
}
/** Zeichen im ROM → Codepunkt (für den HA-Zustand); unbekannte = '?'. */
inline uint32_t lcdUnglyph(uint8_t g, bool a02) {
  if (g >= 0x20 && g < 0x7F) return g;
  if (a02) return g >= 0xA0 ? g : '?';
  switch (g) {
    case 0xE1: return 0xE4;
    case 0xEF: return 0xF6;
    case 0xF5: return 0xFC;
    case 0xE2: return 0xDF;
    case 0xDF: return 0xB0;
    case 0xE4: return 0xB5;
  }
  return '?';
}
/** Codepunkt (< 0x800) als UTF-8 schreiben; Länge zurück. */
inline uint8_t utf8Put(uint32_t cp, char* o) {
  if (cp < 0x80) {
    o[0] = (char)cp;
    return 1;
  }
  o[0] = (char)(0xC0 | (cp >> 6));
  o[1] = (char)(0x80 | (cp & 0x3F));
  return 2;
}

/**
 * Soll- und Ist-Inhalt (höchstens 20x4). put()/clear() ändern nur das Soll; next() liefert die nächste
 * Zelle, die sich vom Ist unterscheidet, done() übernimmt sie ins Ist. Nach invalidate() (Start,
 * Wiederkehr) gelten alle Zellen als verschieden – so ersetzt das Neuschreiben jedes clear-Kommando.
 */
class LcdBuf {
public:
  static constexpr uint8_t MAX = 80;
  void setup(uint8_t cols, uint8_t rows, bool a02) {
    cols_ = cols > 20 ? 20 : cols;
    rows_ = rows > 4 ? 4 : rows;
    a02_ = a02;
    memset(want_, ' ', sizeof(want_));
    invalidate();
  }
  uint8_t cols() const { return cols_; }
  uint8_t rows() const { return rows_; }
  bool a02() const { return a02_; }
  /** Text (UTF-8) ab Spalte col in Zeile row; am Zeilenende abgeschnitten. pad: Rest der Zeile mit
   *  Leerzeichen (print(row, …) ersetzt die ganze Zeile). Ändert sich etwas, wird die Zeile markiert. */
  void put(uint8_t row, uint8_t col, const char* s, bool pad) {
    if (row >= rows_ || col >= cols_) return;
    uint8_t* r = want_ + row * cols_;
    uint8_t c = col;
    bool ch = false;
    while (*s && c < cols_) {
      uint32_t cp = utf8Next(s);
      if (cp < 0x20) cp = ' ';  // Steuerzeichen (\n, \t) als Leerzeichen
      uint8_t g = lcdGlyph(cp, a02_);
      ch |= r[c] != g;
      r[c++] = g;
    }
    while (pad && c < cols_) {
      ch |= r[c] != ' ';
      r[c++] = ' ';
    }
    if (ch) changed_ |= (uint8_t)(1u << row);
  }
  void clear() {
    for (uint8_t i = 0; i < rows_; i++) put(i, 0, "", true);
  }
  /** Alle Zellen neu schreiben (Start, LCD war weg). */
  void invalidate() { force_ = 0; }
  /** Nächste zu schreibende Zelle ab from (Index row*cols+col), -1 = alles aktuell. */
  int next(int from = 0) const {
    int n = cols_ * rows_;
    if (force_ < n) return force_;  // nach invalidate: der Reihe nach alles
    for (int i = from; i < n; i++)
      if (want_[i] != have_[i]) return i;
    for (int i = 0; i < from && i < n; i++)
      if (want_[i] != have_[i]) return i;
    return -1;
  }
  /** Zelle i mit Zeichen g ist geschrieben. */
  void done(int i, uint8_t g) {
    have_[i] = g;
    if (force_ < cols_ * rows_ && i == force_) force_++;
  }
  uint8_t want(int i) const { return want_[i]; }
  uint8_t addr(int i) const { return (uint8_t)(lcdRowAddr((uint8_t)(i / cols_), cols_) + i % cols_); }
  /** Geänderte Zeilen (Bit je Zeile) abholen und zurücksetzen. */
  uint8_t takeChanged() {
    uint8_t c = changed_;
    changed_ = 0;
    return c;
  }
  /** Zeile als UTF-8 (ohne Leerzeichen am Ende) für den HA-Zustand; out ≥ 2*20+1. */
  void rowText(uint8_t row, char* out) const {
    char* o = out;
    const uint8_t* r = want_ + row * cols_;
    for (uint8_t c = 0; c < cols_; c++) o += utf8Put(lcdUnglyph(r[c], a02_), o);
    while (o > out && o[-1] == ' ') o--;
    *o = 0;
  }

private:
  uint8_t cols_ = 16, rows_ = 2;
  bool a02_ = false;
  uint8_t want_[MAX], have_[MAX] = {};
  int force_ = 0;  // Zellen ab hier werden ohne Vergleich geschrieben (nach invalidate)
  uint8_t changed_ = 0;
};

}  // namespace sy
