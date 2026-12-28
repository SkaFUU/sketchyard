// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// Farb-TFT ST7735 (SPI) als Textanzeige – Bibliotheken: Adafruit ST7735 and ST7789 (MIT),
// Adafruit GFX (BSD), Adafruit BusIO (MIT).
//
//   SyPower vext{3, true};
//   SyST7735 anzeige{38, 40, 39, 41, 42, 21, SyST7735::Mini160x80Plugin, 1, 2, &vext};
//     // CS, DC, Reset, SCLK, MOSI, Hintergrundlicht, Panel, Drehung, Schriftgröße, Versorgung
//
// Eigener SPI-Bus (ESP32: HSPI), damit Funk/SD am Standard-SPI ungestört bleiben.
#include "SketchyardDisplay.h"
#include <SPI.h>
#include <Adafruit_GFX.h>
#include <Adafruit_ST7735.h>

class SyST7735 : public SyDisplay {
public:
  static constexpr uint8_t NO_PIN = 255;
  /** Panel-Varianten der Bibliothek (Versatz, Farbreihenfolge, Invertierung). */
  enum Panel : uint8_t { GreenTab = INITR_GREENTAB, RedTab = INITR_REDTAB, BlackTab = INITR_BLACKTAB, GreenTab128 = INITR_144GREENTAB, Mini160x80 = INITR_MINI160x80, Mini160x80Plugin = INITR_MINI160x80_PLUGIN };

  SyST7735(uint8_t cs, uint8_t dc, uint8_t rst, uint8_t sclk, uint8_t mosi, uint8_t backlight = NO_PIN, Panel panel = Mini160x80Plugin, uint8_t rotation = 1, uint8_t textSize = 2, SyPower* power = nullptr)
      : SyDisplay(cs, power), dc_(dc), rst_(rst), sclk_(sclk), mosi_(mosi), bl_(backlight), panel_(panel), rot_(rotation & 3), size_(textSize ? textSize : 1) {
    uint16_t w = 160, h = 128;
    if (panel == GreenTab128) w = h = 128;
    else if (panel == Mini160x80 || panel == Mini160x80Plugin) h = 80;
    if (!(rot_ & 1)) {  // hochkant
      uint16_t t = w;
      w = h;
      h = t;
    }
    w_ = w;
    h_ = h;
    setGrid(h / (8 * size_), w / (6 * size_));
  }
  /** Farben (RGB565, z. B. ST77XX_WHITE, ST77XX_BLACK, ST77XX_YELLOW). */
  void setColors(uint16_t fg, uint16_t bg) {
    fg_ = fg;
    bg_ = bg;
  }
  /** Direkter Zugriff für eigene Grafik (nach ready()). */
  Adafruit_ST7735* gfx() { return tft_; }

protected:
  bool hwBegin() override {
#if defined(ESP32)
    spi_ = new SPIClass(HSPI);
#else
    spi_ = &SPI;
#endif
#if defined(ESP32)
    spi_->begin(sclk_, -1, mosi_, pin_);
#else
    spi_->begin();
#endif
#if defined(ESP8266)
    // Die Adafruit-Bibliothek kennt am ESP8266 nur das feste Hardware-SPI
    tft_ = new Adafruit_ST7735(pin_, dc_, rst_ == NO_PIN ? -1 : rst_);
#else
    tft_ = new Adafruit_ST7735(spi_, pin_, dc_, rst_ == NO_PIN ? -1 : rst_);
#endif
    tft_->initR(panel_);
    tft_->setRotation(rot_);
    tft_->fillScreen(bg_);
    tft_->setTextWrap(false);
    tft_->setTextSize(size_);
    if (bl_ != NO_PIN) sy::outputWithLevel(bl_, true);
    return true;  // SPI hat keine Antwort – „gefunden“ lässt sich nicht prüfen
  }
  void hwLine(uint8_t i, const char* s) override {
    // Text mit Hintergrundfarbe, Rest der Zeile mit Leerzeichen: überschreibt ohne Löschen (kein Flackern)
    char b[MAX_COLS + 1];
    uint8_t n = columns(), k = 0;
    for (; s[k] && k < n; k++) b[k] = s[k];
    for (; k < n; k++) b[k] = ' ';
    b[n] = 0;
    tft_->setTextColor(fg_, bg_);
    tft_->setCursor(0, i * 8 * size_);
    tft_->print(b);
  }
  void hwPower(bool on) override {
    tft_->enableDisplay(on);
    if (bl_ != NO_PIN) digitalWrite(bl_, on ? HIGH : LOW);
  }

private:
  uint8_t dc_, rst_, sclk_, mosi_, bl_;
  Panel panel_;
  uint8_t rot_, size_;
  uint16_t w_, h_, fg_ = ST77XX_WHITE, bg_ = ST77XX_BLACK;
  SPIClass* spi_ = nullptr;
  Adafruit_ST7735* tft_ = nullptr;
};
