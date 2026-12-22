// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// A34: IO-Erweiterungsboard (Arduino Nano/Uno/Pro Mini/Mega mit der Firmware sy-ext) an einer UART.
// Die App legt es in sketchyard_io.h an:
//   SyUart sy_uart0{SyUart::HW, 1, 16, 17};   // RX 16 ← TX Board (über Spannungsteiler), TX 17 → RX Board
//   SyExtBoard ext1{sy_uart0, "ext1"};         // 115200 Baud (Pro Mini 3,3 V/8 MHz: 57600)
//   SyButton taster{SyPin(&ext1, 2)};
// Pins und Typen: sy/extboard.h. Firmware: firmware/sy-ext (Optiboot nötig, siehe Doku).
#include "SketchyardIO.h"
#include "sy/uart.h"
#include "sy/extboard.h"

class SyExtBoard : public sy::ExtBoard {
public:
  SyExtBoard(SyUart& uart, const char* name, uint32_t baud = 115200) : ExtBoard(port_, name), port_(uart), baud_(baud) {}
  void start() override {
    ExtBoard::start();
    port_.u.begin(baud_);
  }

private:
  struct UartPort : sy::ext::Port {
    SyUart& u;
    explicit UartPort(SyUart& uart) : u(uart) {}
    int read() override { return u.available() > 0 ? u.read() : -1; }
    void write(const uint8_t* d, uint8_t n) override { u.write(d, n); }
    uint32_t ms() override { return millis(); }
  };
  // Hinweis: port_ wird nach der Basis gebaut; ExtBoard/Main speichern nur die Referenz und nutzen sie erst in loop().
  UartPort port_;
  uint32_t baud_;
};
