// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
// Interrupt des Funkchips (DIO1) für sy/lora.h – eigene Übersetzungseinheit: eine Inline-Funktion im IRAM
// bricht beim ESP32-S3 das Linken ab („literal placed after use“).
#if defined(ESP32)
#include <Arduino.h>

namespace sy {
volatile bool loraIrq = false;
void IRAM_ATTR loraIsr() { loraIrq = true; }
}  // namespace sy
#endif
