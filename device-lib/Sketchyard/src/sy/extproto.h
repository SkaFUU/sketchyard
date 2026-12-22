// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#ifndef SY_EXTPROTO_H
#define SY_EXTPROTO_H
// A34: Protokoll zum IO-Erweiterungsboard (sy-ext) über UART, Version 1.
// Reines C++ ohne Arduino – dieselbe Datei liegt byte-gleich in firmware/sy-ext/ (Test prüft das).
//
// Rahmen: 0xA5 | len | seq | cmd | payload[len] | crc16 (CRC-16/MODBUS über len..payload, niedriges Byte zuerst)
// Antworten (INFO, ACK, NAK, PONG, VAL auf READ) tragen die seq der Anfrage; Pushes (EVT, VAL, TEMP, STEPDONE)
// eine eigene laufende seq des Boards.
#include <stddef.h>
#include <stdint.h>

namespace sy {
namespace ext {

constexpr uint8_t SOF = 0xA5;
constexpr uint8_t PROTO = 1;           // Hauptversion; der Hauptcontroller lehnt eine höhere ab
constexpr uint8_t MAX_PAY = 64;        // Puffer des AVR
constexpr uint8_t FRAME_MAX = MAX_PAY + 6;
constexpr uint16_t BYTE_GAP_MS = 50;   // Lücke im Rahmen → verwerfen
constexpr uint16_t PING_MS = 500;      // Herzschlag vom Hauptcontroller
constexpr uint16_t WATCHDOG_MS = 2000; // so lange nichts → Board in den sicheren Zustand
constexpr uint8_t NO_PIN = 0xFF;

// Hauptcontroller → Board
enum Cmd : uint8_t {
  HELLO = 0x01,   // -                          → INFO
  CONFIG = 0x02,  // n × {pin, mode, a, b}       → ACK / NAK
  RUN = 0x03,     // -                          → ACK / NAK (vorher kein CONFIG = NAK E_STATE)
  WRITE = 0x04,   // n × {pin, value}            → ACK / NAK (OUT: 0/1, PWM: 0..255)
  SERVO = 0x05,   // pin, Winkel 0..180          → ACK / NAK
  STEP = 0x06,    // pin, Ziel i32, v u16 Schritte/s, a u16 Schritte/s² → ACK; später STEPDONE
  LED = 0x07,     // pin, start, count, r, g, b  → ACK / NAK
  READ = 0x08,    // pin                         → VAL (gleiche seq) / NAK
  PING_REQ = 0x09,    // -                          → PONG
  SAFE = 0x0A,    // -                          → ACK, danach wieder HELLO/CONFIG/RUN nötig
  // Board → Hauptcontroller
  INFO = 0x81,      // proto, fw[3], board, features u32, pins, build u32
  ACK = 0x82,       // -
  NAK = 0x83,       // err, pin
  EVT = 0x84,       // pin, Pegel
  VAL = 0x85,       // pin, Wert u16 (ADC 0..1023, Eingang 0/1)
  TEMP = 0x86,      // pin, i16 in 1/100 °C (TEMP_ERR = Fehler)
  STEPDONE = 0x87,  // pin, Position i32
  PONG = 0x89,      // Zustand, Pegel aller Pins als Bitmaske (Pin 0 = Bit 0 von Byte 0)
};

// Fähigkeiten der Firmware (INFO.features)
enum Feature : uint32_t {
  F_DIO = 1ul << 0,
  F_ADC = 1ul << 1,
  F_PWM = 1ul << 2,
  F_EVT = 1ul << 3,
  F_SERVO = 1ul << 4,
  F_DS18B20 = 1ul << 5,
  F_STEPPER = 1ul << 6,
  F_LEDSTRIP = 1ul << 7,
  // reserviert: 1<<8 BOOT_UART (Stufe 2), 1<<9 CUSTOM (Stufe 3)
};

// Board-IDs (INFO.board)
enum Board : uint8_t { B_UNKNOWN = 0, B_328P = 1, B_PROMINI_3V3 = 2, B_PROMINI_5V = 3, B_MEGA = 4, B_PICO = 16 };

// CONFIG: Modus je Pin; a/b je Modus
enum Mode : uint8_t {
  M_OFF = 0,       // hochohmig, nicht benutzt
  M_IN = 1,        // a = Entprellung in ms (0 = 20), b bit0 = Pull-up
  M_OUT = 2,       // a bit0 = Startpegel, a bit1 = Pegel im sicheren Zustand
  M_PWM = 3,       // a = Startwert 0..255; sicherer Zustand = 0
  M_ADC = 4,       // a = Schwelle (Zählwerte, 0 = 4), b = zyklisch alle b s (0 = nur bei Schwelle)
  M_SERVO = 5,     // a = Startwinkel; sicherer Zustand: Impulse aus
  M_DS18B20 = 6,   // a = Abfrage alle a s (0 = 10)
  M_STEPPER = 7,   // pin = STEP, a = DIR-Pin, b = EN-Pin (NO_PIN = keiner); sicherer Zustand: stopp, EN aus
  M_LEDSTRIP = 8,  // a = Anzahl LEDs; sicherer Zustand: aus
};
constexpr uint8_t CFG_ENTRY = 4;
constexpr uint8_t MAX_CFG_PER_FRAME = MAX_PAY / CFG_ENTRY;  // 16

// NAK-Fehler
enum Err : uint8_t {
  E_OK = 0,
  E_CMD = 1,      // unbekannter Befehl
  E_LEN = 2,      // falsche Länge
  E_PIN = 3,      // Pin gibt es nicht / ist die Verbindung
  E_MODE = 4,     // Modus auf diesem Pin nicht möglich (z. B. PWM auf einem Pin ohne Timer)
  E_FEATURE = 5,  // Funktion nicht in dieser Firmware
  E_STATE = 6,    // falscher Zustand (z. B. WRITE vor RUN)
  E_RANGE = 7,    // Wert außerhalb (Winkel > 180, LED-Bereich)
  E_FULL = 8,     // kein Platz (zu viele Servos/Stepper, RAM für LEDs)
};

// PONG.Zustand
enum State : uint8_t { S_WAIT = 0, S_RUN = 1, S_SAFE = 2 };

constexpr int16_t TEMP_ERR = (int16_t)0x8000;

inline uint16_t crc16(const uint8_t* d, size_t n) {
  uint16_t c = 0xFFFF;
  for (size_t i = 0; i < n; i++) {
    c ^= d[i];
    for (uint8_t k = 0; k < 8; k++) c = (c & 1) ? (uint16_t)((c >> 1) ^ 0xA001) : (uint16_t)(c >> 1);
  }
  return c;
}

/** Rahmen bauen; liefert die Länge (0 = Nutzlast zu groß). out braucht FRAME_MAX Bytes. */
inline uint8_t encode(uint8_t* out, uint8_t seq, uint8_t cmd, const uint8_t* pay, uint8_t n) {
  if (n > MAX_PAY) return 0;
  out[0] = SOF;
  out[1] = n;
  out[2] = seq;
  out[3] = cmd;
  for (uint8_t i = 0; i < n; i++) out[4 + i] = pay[i];
  uint16_t c = crc16(out + 1, 3u + n);
  out[4 + n] = (uint8_t)c;
  out[5 + n] = (uint8_t)(c >> 8);
  return (uint8_t)(6 + n);
}

inline void put16(uint8_t* p, uint16_t v) {
  p[0] = (uint8_t)v;
  p[1] = (uint8_t)(v >> 8);
}
inline void put32(uint8_t* p, uint32_t v) {
  for (uint8_t i = 0; i < 4; i++) p[i] = (uint8_t)(v >> (8 * i));
}
inline uint16_t get16(const uint8_t* p) { return (uint16_t)(p[0] | (uint16_t)p[1] << 8); }
inline uint32_t get32(const uint8_t* p) {
  return (uint32_t)p[0] | (uint32_t)p[1] << 8 | (uint32_t)p[2] << 16 | (uint32_t)p[3] << 24;
}

/** Empfänger: Byte für Byte füttern; true = ein gültiger Rahmen liegt in seq/cmd/len/pay. */
class Parser {
public:
  uint8_t seq = 0, cmd = 0, len = 0;
  uint8_t pay[MAX_PAY];
  uint16_t crcErrors = 0, dropped = 0;  // Zähler für die Diagnose

  bool feed(uint8_t b, uint32_t nowMs) {
    if (pos_ && (uint32_t)(nowMs - last_) > BYTE_GAP_MS) {
      dropped++;
      pos_ = 0;
    }
    last_ = nowMs;
    if (pos_ == 0) {
      if (b == SOF) pos_ = 1;
      return false;
    }
    if (pos_ == 1 && b > MAX_PAY) {  // kann kein Rahmen sein
      dropped++;
      pos_ = b == SOF ? 1 : 0;
      return false;
    }
    raw_[pos_ - 1] = b;  // raw_ = len, seq, cmd, payload…, crcLo, crcHi
    if (++pos_ < 6u + raw_[0]) return false;  // SOF + 5 + n Bytes
    pos_ = 0;
    const uint8_t n = raw_[0];
    if (crc16(raw_, 3u + n) != get16(raw_ + 3 + n)) {
      crcErrors++;
      return false;
    }
    len = n;
    seq = raw_[1];
    cmd = raw_[2];
    for (uint8_t i = 0; i < n; i++) pay[i] = raw_[3 + i];
    return true;
  }
  void reset() { pos_ = 0; }

private:
  uint8_t pos_ = 0;
  uint8_t raw_[MAX_PAY + 5];
  uint32_t last_ = 0;
};

/** INFO-Nutzlast (14 Bytes). */
struct Info {
  uint8_t proto = PROTO;
  uint8_t fw[3] = {0, 0, 0};
  uint8_t board = B_UNKNOWN;
  uint32_t features = 0;
  uint8_t pins = 0;
  uint32_t build = 0;
  static constexpr uint8_t SIZE = 14;
  void write(uint8_t* p) const {
    p[0] = proto;
    p[1] = fw[0];
    p[2] = fw[1];
    p[3] = fw[2];
    p[4] = board;
    put32(p + 5, features);
    p[9] = pins;
    put32(p + 10, build);
  }
  bool read(const uint8_t* p, uint8_t n) {
    if (n < SIZE) return false;
    proto = p[0];
    fw[0] = p[1];
    fw[1] = p[2];
    fw[2] = p[3];
    board = p[4];
    features = get32(p + 5);
    pins = p[9];
    build = get32(p + 10);
    return true;
  }
};

/** Fähigkeit, die ein Modus braucht (für den Abgleich mit INFO.features). */
inline uint32_t featureOf(uint8_t mode) {
  switch (mode) {
    case M_IN: return F_DIO | F_EVT;
    case M_OUT: return F_DIO;
    case M_PWM: return F_PWM;
    case M_ADC: return F_ADC;
    case M_SERVO: return F_SERVO;
    case M_DS18B20: return F_DS18B20;
    case M_STEPPER: return F_STEPPER;
    case M_LEDSTRIP: return F_LEDSTRIP;
    default: return 0;
  }
}

/** Name einer Fähigkeit (Log „Erweiterung ext1: Funktion SERVO fehlt“). */
inline const char* featureName(uint32_t f) {
  switch (f) {
    case F_DIO: return "DIO";
    case F_ADC: return "ADC";
    case F_PWM: return "PWM";
    case F_EVT: return "EVT";
    case F_SERVO: return "SERVO";
    case F_DS18B20: return "DS18B20";
    case F_STEPPER: return "STEPPER";
    case F_LEDSTRIP: return "LEDSTRIP";
    default: return "?";
  }
}

}  // namespace ext
}  // namespace sy

#endif  // SY_EXTPROTO_H
