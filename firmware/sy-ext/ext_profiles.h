// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// A34: Board-Profile der Erweiterungs-Firmware (Pinnummern wie in Arduino: Nano A0 = 14, Mega A0 = 54).
// Die App prüft dieselben Regeln schon beim Generieren (server: ext-boards) – beide Seiten gleich halten.
#include "ext_board.h"

namespace syext {

struct ProfileDef {
  uint8_t board, pins;
  const uint8_t *pwm, *adc, *adcOnly, *link, *servoKill;
  uint8_t nPwm, nAdc, nAdcOnly, nLink, nServoKill;
  uint16_t ledMax;
  uint8_t maxServos, maxDs;
};

#if defined(__AVR_ATmega2560__) || defined(__AVR_ATmega1280__)
// Mega 2560: Verbindung Serial1 (18 TX1 / 19 RX1), Debug auf Serial (0/1) – alle vier gesperrt
static const uint8_t P_PWM[] = {2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 44, 45, 46};
static const uint8_t P_ADC[] = {54, 55, 56, 57, 58, 59, 60, 61, 62, 63, 64, 65, 66, 67, 68, 69};
static const uint8_t P_ADC_ONLY[] = {0xFF};
static const uint8_t P_LINK[] = {0, 1, 18, 19};
static const uint8_t P_SERVO_KILL[] = {44, 45, 46};  // Servo-Bibliothek nimmt beim Mega zuerst Timer5
static const ProfileDef DEF = {B_MEGA, 70, P_PWM, P_ADC, P_ADC_ONLY, P_LINK, P_SERVO_KILL, 15, 16, 0, 4, 3, 500, 8, 8};
#else
// ATmega328P: Nano, Uno, Pro Mini – Verbindung auf D0/D1 (Hardware-UART, beim Nano/Uno auch USB)
static const uint8_t P_PWM[] = {3, 5, 6, 9, 10, 11};
static const uint8_t P_ADC[] = {14, 15, 16, 17, 18, 19, 20, 21};
static const uint8_t P_ADC_ONLY[] = {20, 21};  // A6/A7 (Nano, Pro Mini) – nur analog
static const uint8_t P_LINK[] = {0, 1};
static const uint8_t P_SERVO_KILL[] = {9, 10};  // Servo-Bibliothek nimmt Timer1
#if F_CPU == 8000000L
static const uint8_t BOARD_ID = B_PROMINI_3V3;
#else
static const uint8_t BOARD_ID = B_328P;  // Pro Mini 5 V ist davon nicht unterscheidbar
#endif
static const ProfileDef DEF = {BOARD_ID, 22, P_PWM, P_ADC, P_ADC_ONLY, P_LINK, P_SERVO_KILL, 6, 8, 2, 2, 2, 100, 4, 4};
#endif

/** Bitmasken aus den Listen bauen (einmal beim Start). */
struct ProfileMasks {
  uint8_t pwm[9] = {}, adc[9] = {}, adcOnly[9] = {}, link[9] = {}, servoKill[9] = {};
  Profile prof;
  static void set(uint8_t* m, const uint8_t* l, uint8_t n) {
    for (uint8_t i = 0; i < n; i++)
      if (l[i] < 72) m[l[i] >> 3] |= (uint8_t)(1 << (l[i] & 7));
  }
  explicit ProfileMasks(const ProfileDef& d) {
    set(pwm, d.pwm, d.nPwm);
    set(adc, d.adc, d.nAdc);
    set(adcOnly, d.adcOnly, d.nAdcOnly);
    set(link, d.link, d.nLink);
    set(servoKill, d.servoKill, d.nServoKill);
    prof = {d.board, d.pins, pwm, adc, adcOnly, link, servoKill, d.ledMax};
  }
};

}  // namespace syext
