// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// Display in der Pin-Tabelle: einfache Textzeilen statt Grafik-Programmierung.
//
//   io.ANZEIGE.line(0, "Akku %.2f V", io.AKKU.volts());   // wie printf, Zeile 0 = oben
//   io.ANZEIGE.line(1, "Sat %u", io.GPS.satellites());
//
// Neu gezeichnet wird nur, was sich geändert hat (kein Flackern), höchstens alle 100 ms.
// Seiten: setPages(n); der Taster aus der Tabelle (attachButton) blättert bei jedem Druck weiter.
// Im eigenen Code je Seite andere Zeilen schreiben:
//   switch (io.ANZEIGE.page()) { case 0: … break; case 1: … break; }
// Beim Blättern werden alle Zeilen geleert. Die Chips: SketchyardSSD1306.h, SketchyardST7735.h.
#include "SketchyardPower.h"
#include <stdarg.h>

class SyDisplay : public sy::IoItem {
public:
  static constexpr uint8_t MAX_LINES = 10, MAX_COLS = 27;

  /** Zeile i (0 = oben) mit printf-Format. Zu lange Zeilen werden abgeschnitten. */
  void line(uint8_t i, const char* fmt, ...) __attribute__((format(printf, 3, 4))) {
    char b[MAX_COLS + 1];
    va_list a;
    va_start(a, fmt);
    vsnprintf(b, sizeof(b), fmt, a);
    va_end(a);
    text(i, b);
  }
  /** Zeile i mit festem Text. */
  void text(uint8_t i, const char* s) {
    if (i >= lines_) return;
    char b[MAX_COLS + 1];
    size_t n = 0;
    for (; s && s[n] && n < cols_; n++) b[n] = s[n];
    b[n] = 0;
    if (strcmp(txt_[i], b)) {
      strcpy(txt_[i], b);
      dirty_ |= 1u << i;
    }
  }
  /** Bezeichnung + Zahl + Einheit, z. B. value(0, "Akku", 3.71, 2, "V") → "Akku 3.71 V". NAN → "--". */
  void value(uint8_t i, const char* label, float v, uint8_t prec = 1, const char* unit = "") {
    if (isnan(v)) line(i, "%s --%s%s", label, *unit ? " " : "", unit);
    else line(i, "%s %.*f%s%s", label, (int)prec, (double)v, *unit ? " " : "", unit);
  }
  /** Alle Zeilen leeren. */
  void clear() {
    for (uint8_t i = 0; i < lines_; i++)
      if (txt_[i][0]) {
        txt_[i][0] = 0;
        dirty_ |= 1u << i;
      }
  }
  uint8_t lines() const { return lines_; }
  uint8_t columns() const { return cols_; }

  /** Anzahl Seiten (1 = kein Blättern). */
  void setPages(uint8_t n) {
    pages_ = n ? n : 1;
    if (page_ >= pages_) setPage(0);
  }
  uint8_t pages() const { return pages_; }
  uint8_t page() const { return page_; }
  void setPage(uint8_t p) {
    if (p >= pages_ || p == page_) return;
    page_ = p;
    clear();
  }
  void nextPage() { setPage(page_ + 1 < pages_ ? page_ + 1 : 0); }
  /** Taster: jeder Druck = nächste Seite (sofort beim Drücken; lange/doppelte Drücke bleiben im
   *  eigenen Code nutzbar). */
  void attachButton(SyButton& b) { btn_ = &b; }

  /** Anzeige ein/aus (aus = dunkel, Inhalt bleibt). */
  void setOn(bool on) {
    if (on == on_) return;
    on_ = on;
    if (ready_) hwPower(on);
  }
  bool isOn() const { return on_; }
  /** Display gefunden und eingerichtet. */
  bool ready() const { return ready_; }

  void begin() override {}
  void update(uint32_t now) override {
    if (!ready_) {
      if (failed_) return;
      if (power_) {
        if (!asked_) {
          power_->use();
          asked_ = true;
        }
        if (!power_->ready()) return;
      }
      if (!hwBegin()) {
        failed_ = true;  // kein Display am Bus – nicht dauernd neu versuchen
        return;
      }
      ready_ = true;
      dirty_ = (1u << lines_) - 1;
      if (!on_) hwPower(false);
    }
    if (btn_ && btn_->rose()) nextPage();  // sofort beim Drücken, egal wie lang
    if (!dirty_ || now - drawAt_ < 100) return;
    drawAt_ = now;
    for (uint8_t i = 0; i < lines_; i++)
      if (dirty_ & (1u << i)) hwLine(i, txt_[i]);
    dirty_ = 0;
    hwFlush();
  }
  void idle() override {
    if (asked_ && power_) power_->release();
    asked_ = false;
    ready_ = false;
  }

protected:
  SyDisplay(uint8_t pin, SyPower* power) : IoItem(pin), power_(power) { memset(txt_, 0, sizeof(txt_)); }
  /** Größe festlegen (Pixel ÷ Schriftgröße). */
  void setGrid(uint8_t lines, uint8_t cols) {
    lines_ = lines > MAX_LINES ? MAX_LINES : lines;
    cols_ = cols > MAX_COLS ? MAX_COLS : cols;
  }
  virtual bool hwBegin() = 0;
  virtual void hwLine(uint8_t i, const char* s) = 0;
  virtual void hwFlush() {}
  virtual void hwPower(bool on) = 0;

private:
  SyPower* power_;
  SyButton* btn_ = nullptr;
  char txt_[MAX_LINES][MAX_COLS + 1];
  uint16_t dirty_ = 0;
  uint8_t lines_ = 0, cols_ = 0, pages_ = 1, page_ = 0;
  bool ready_ = false, failed_ = false, asked_ = false, on_ = true;
  uint32_t drawAt_ = 0;
};
