// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
// Interrupt des Funkchips (DIO1) für sy/lora.h – eigene Übersetzungseinheit: eine Inline-Funktion im IRAM
// bricht beim ESP32-S3 das Linken ab („literal placed after use“).
// Dazu der Stand des Sendezeit-Wächters im RTC-Speicher (überlebt Absturz, Watchdog und Neustart, damit
// eine Absturz-Schleife die erlaubte Sendezeit nicht überschreitet).
#if defined(ESP32)
#include <Arduino.h>
#include "sy/duty.h"

namespace sy {
volatile bool loraIrq = false;
void IRAM_ATTR loraIsr() { loraIrq = true; }
RTC_NOINIT_ATTR DutySnap loraDuty;
}  // namespace sy
#endif
