// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// OLED SSD1306 (I2C) als Textanzeige – Bibliotheken: Adafruit SSD1306 (BSD), Adafruit GFX (BSD),
// Adafruit BusIO (MIT).
//
//   SyPower vext{36, false};
//   SySSD1306 anzeige{Wire, 17, 18, 0x3C, 21, 128, 64, 1, &vext};
//     // Bus, SDA, SCL, Adresse, Reset, Breite, Höhe, Schriftgröße, Versorgung
#include "SketchyardDisplay.h"
#include <Wire.h>
#include <Adafruit_GFX.h>
#include <Adafruit_SSD1306.h>

class SySSD1306 : public SyDisplay {
public:
  static constexpr uint8_t NO_PIN = 255;
  SySSD1306(TwoWire& wire, uint8_t sda, uint8_t scl, uint8_t address = 0x3C, uint8_t rst = NO_PIN, uint8_t width = 128, uint8_t height = 64, uint8_t textSize = 1, SyPower* power = nullptr, uint8_t rotation = 0)
      : SyDisplay(sda, power), wire_(wire), scl_(scl), addr_(address), rst_(rst), w_(width), h_(height), size_(textSize ? textSize : 1), rot_(rotation & 3) {
    uint8_t w = (rot_ & 1) ? h_ : w_, h = (rot_ & 1) ? w_ : h_;
    setGrid(h / (8 * size_), w / (6 * size_));
  }
  /** Direkter Zugriff für eigene Grafik (nach ready(); danach display() selbst aufrufen). */
  Adafruit_SSD1306* gfx() { return oled_; }

protected:
  bool hwBegin() override {
#if defined(ESP32) || defined(ARDUINO_ARCH_RP2040)
    wire_.setPins(pin_, scl_);
#endif
    wire_.begin();
    // Gerät da? (sonst würde die Bibliothek ins Leere schreiben)
    wire_.beginTransmission(addr_);
    if (wire_.endTransmission() != 0) return false;
    oled_ = new Adafruit_SSD1306(w_, h_, &wire_, rst_ == NO_PIN ? -1 : rst_);
    if (!oled_->begin(SSD1306_SWITCHCAPVCC, addr_, rst_ != NO_PIN, false)) return false;
    oled_->setRotation(rot_);
    oled_->clearDisplay();
    oled_->setTextWrap(false);
    oled_->setTextSize(size_);
    oled_->setTextColor(SSD1306_WHITE, SSD1306_BLACK);
    return true;
  }
  void hwLine(uint8_t i, const char* s) override {
    int16_t y = i * 8 * size_;
    oled_->fillRect(0, y, oled_->width(), 8 * size_, SSD1306_BLACK);
    oled_->setCursor(0, y);
    oled_->print(s);
  }
  void hwFlush() override { oled_->display(); }
  void hwPower(bool on) override { oled_->ssd1306_command(on ? SSD1306_DISPLAYON : SSD1306_DISPLAYOFF); }

private:
  TwoWire& wire_;
  uint8_t scl_, addr_, rst_, w_, h_, size_, rot_;
  Adafruit_SSD1306* oled_ = nullptr;
};
