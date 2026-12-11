// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// Modbus RTU Master (nur lesen: FC1/2/3/4) – Bus-Planer ohne Arduino (Host-Test mit Fake-Port und Fake-Zeit).
//
// Ein RtuBusCore je UART (Bus). Die Zeilen am Bus (RtuNode) fragen reihum, jede im eigenen Abstand; immer nur
// eine offene Anfrage. Ablauf IDLE → (Senden) → WAIT → fertig/Fehler → IDLE, nie ein Warten in einer Schleife.
// Rahmenende über Länge + CRC (der Master kennt die Länge: 5 + Byte-Zahl, Ausnahme 5 Byte), nicht über Pausen:
// die Bytes liegen im UART-Puffer, der Lesezeitpunkt sagt nichts über ihre Ankunft.
// Zeitstempel des zuletzt gelesenen Bytes nur für den Abstand vor der nächsten Anfrage: ≥ t3,5
// (über 19200 Bd fest 1,75 ms), mindestens 5 ms.
// Führende Bytes, die nicht zu Unit/Funktion/Byte-Zahl passen (z. B. 0x00 beim Umschalten der Richtung), werden
// einzeln verworfen. CRC falsch → ein Byte weiter neu suchen (Resync: Müll-Byte == Unit, Echo bei RE an GND);
// bleibt es bis zur Zeitgrenze ohne gültige Antwort → Fehler RTU_CRC, Bytes verwerfen bis t3,5 Ruhe.
// Keine Antwort bis timeoutMs (Standard 200) → Fehler.
// Bus belegt/Störung: kommen dauernd fremde Bytes (Rauschen, offene A/B-Leitung, zweiter Master), wird nie
// gefragt. Ist der Bus seit ≥ timeoutMs so belegt (kein Ruhe-Abstand, Verwerfen nach CRC-Fehler dauert an) und
// eine Zeile seit everyMs + timeoutMs nicht gefragt, bekommt sie den Fehler RTU_BUSY (zählt wie jeder Fehler).
#include <stddef.h>
#include <stdint.h>
#include "modbus_pdu.h"

namespace sy {

/** CRC-16/Modbus (Polynom 0xA001, Start 0xFFFF); auf der Leitung niedriges Byte zuerst */
inline uint16_t mbCrc(const uint8_t* d, size_t n) {
  uint16_t c = 0xFFFF;
  for (size_t i = 0; i < n; i++) {
    c ^= d[i];
    for (uint8_t k = 0; k < 8; k++) c = (c & 1) ? (uint16_t)((c >> 1) ^ 0xA001) : (uint16_t)(c >> 1);
  }
  return c;
}

/** Lese-Anfrage als RTU-Rahmen (8 Byte): Unit, PDU, CRC */
inline size_t rtuReadFrame(uint8_t* f, uint8_t unit, uint8_t fc, uint16_t addr, uint16_t qty) {
  f[0] = unit;
  mb::readPdu(f + 1, fc, addr, qty);
  uint16_t c = mbCrc(f, 6);
  f[6] = c & 0xFF;
  f[7] = c >> 8;
  return 8;
}

/** Fehlerart einer Abfrage */
enum RtuErr : uint8_t { RTU_OK = 0, RTU_TIMEOUT = 1, RTU_EXCEPTION = 2, RTU_CRC = 3, RTU_BUSY = 4 };

/** Eine Zeile am Bus: Anfrage + Ergebnis-Rückrufe */
class RtuNode {
public:
  uint8_t unit = 1, fc = 3;
  uint16_t addr = 0, qty = 1;
  uint32_t everyMs = 1000, timeoutMs = 200;
  virtual ~RtuNode() {}
  /** Gültige Antwort: Datenbytes (nach der Byte-Zahl) */
  virtual void rtuDone(const uint8_t* data) = 0;
  /** Fehler: Art, bei RTU_EXCEPTION der Ausnahme-Code */
  virtual void rtuFail(RtuErr why, uint8_t exc) = 0;

private:
  template <class>
  friend class RtuBusCore;
  RtuNode* nextNode_ = nullptr;
  uint32_t lastMs_ = 0;
  bool asked_ = false;
};

/** Bus-Planer. Port: int available(), int read(), void send(const uint8_t*, size_t) (mit Richtungsumschaltung). */
template <class Port>
class RtuBusCore {
public:
  static constexpr uint32_t MIN_GAP_US = 5000;
  /** Höchstens so viele Bytes je poll() (Antwort ≤ 255) */
  static constexpr int MAX_READ = 300;

  explicit RtuBusCore(Port& p) : port_(p) { setBaud(9600); }

  /** t3,5 aus der Baudrate (11 Bit je Zeichen), über 19200 Bd fest 1,75 ms */
  void setBaud(uint32_t baud) {
    if (!baud) baud = 9600;
    t35Us_ = baud > 19200 ? 1750 : (uint32_t)(38500000UL / baud);
    gapUs_ = t35Us_ > MIN_GAP_US ? t35Us_ : MIN_GAP_US;
  }
  uint32_t t35Us() const { return t35Us_; }
  uint32_t gapUs() const { return gapUs_; }

  /** Zeile anmelden (mehrfach egal) */
  void add(RtuNode* n) {
    RtuNode** p = &first_;
    for (; *p; p = &(*p)->nextNode_)
      if (*p == n) return;
    n->nextNode_ = nullptr;
    *p = n;
  }
  /** Nach Neustart des UART: offene Anfrage vergessen (ohne Rückruf) */
  void reset() {
    state_ = IDLE;
    cur_ = nullptr;
    got_ = 0;
  }
  bool busy() const { return state_ != IDLE; }
  /** Verworfene Bytes (Müll, Reste) seit dem Start */
  uint32_t junk() const { return junk_; }
  /** Gesendete Anfragen seit dem Start */
  uint32_t requests() const { return requests_; }
  /** Fehler „Bus belegt/Störung“ seit dem Start */
  uint32_t busyFails() const { return busyFails_; }

  /** Lesen, Zeitgrenze prüfen, nächste fällige Zeile fragen. Je Aufruf höchstens eine neue Anfrage. */
  void poll(uint32_t nowMs, uint32_t nowUs) {
    for (int k = 0; k < MAX_READ && port_.available() > 0; k++) {
      int b = port_.read();
      if (b < 0) break;
      lastRxUs_ = nowUs;
      heard_ = true;
      if (state_ == WAIT) onByte((uint8_t)b);
      else junk_++;
    }
    if (state_ == WAIT && nowMs - sentMs_ >= cur_->timeoutMs) {
      bool crc = crcBad_;
      junk_ += got_;
      finish(crc ? RTU_CRC : RTU_TIMEOUT, 0, nullptr);
      if (crc) state_ = DRAIN;  // Rest des kaputten Rahmens bis t3,5 Ruhe verwerfen
    }
    if (state_ == DRAIN && nowUs - lastRxUs_ >= t35Us_) state_ = IDLE;
    if (!started_) {
      started_ = true;
      startMs_ = nowMs;
    }
    // durch fremde Bytes belegt: Verwerfen läuft oder kein Ruhe-Abstand seit dem letzten Byte
    bool noisy = state_ == DRAIN || (state_ == IDLE && heard_ && nowUs - lastRxUs_ < gapUs_);
    if (!noisy) noisy_ = false;
    else if (!noisy_) {
      noisy_ = true;
      noisyMs_ = nowMs;
    } else busyCheck(nowMs);
    if (state_ != IDLE || !first_) return;
    if (noisy) return;
    if (sentAny_ && nowUs - sentUs_ < gapUs_) return;
    // reihum: ab der Zeile nach der zuletzt gefragten die erste fällige
    RtuNode* n = cursor_ ? cursor_ : first_;
    for (RtuNode* start = n;;) {
      if (!n->asked_ || nowMs - n->lastMs_ >= n->everyMs) {
        ask(n, nowMs, nowUs);
        return;
      }
      n = n->nextNode_ ? n->nextNode_ : first_;
      if (n == start) return;
    }
  }

private:
  enum State : uint8_t { IDLE, WAIT, DRAIN };

  /** Bus belegt: jede Zeile, die seit everyMs + timeoutMs nicht gefragt wurde, bekommt RTU_BUSY (gilt als Versuch) */
  void busyCheck(uint32_t nowMs) {
    for (RtuNode* n = first_; n; n = n->nextNode_) {
      uint32_t ref = n->asked_ ? n->lastMs_ : startMs_;
      if (nowMs - noisyMs_ < n->timeoutMs || nowMs - ref < n->everyMs + n->timeoutMs) continue;
      n->asked_ = true;
      n->lastMs_ = nowMs;
      busyFails_++;
      n->rtuFail(RTU_BUSY, 0);
    }
  }

  void ask(RtuNode* n, uint32_t nowMs, uint32_t nowUs) {
    uint8_t f[8];
    rtuReadFrame(f, n->unit, n->fc, n->addr, n->qty);
    port_.send(f, sizeof(f));
    cur_ = n;
    cursor_ = n->nextNode_ ? n->nextNode_ : first_;
    n->asked_ = true;
    n->lastMs_ = nowMs;
    sentMs_ = nowMs;
    sentUs_ = nowUs;
    sentAny_ = true;
    got_ = 0;
    crcBad_ = false;
    want_ = mb::dataBytes(n->fc, n->qty);
    state_ = WAIT;
    requests_++;
  }

  void shift() {
    for (uint16_t i = 1; i < got_; i++) buf_[i - 1] = buf_[i];
    got_--;
    junk_++;
  }

  void onByte(uint8_t b) {
    if (got_ < sizeof(buf_)) buf_[got_++] = b;
    for (;;) {
      if (!got_) return;
      // Anfang prüfen: Unit, Funktion (oder Ausnahme), Byte-Zahl
      if (buf_[0] != cur_->unit) {
        shift();
        continue;
      }
      if (got_ < 2) return;
      bool exc = buf_[1] == (cur_->fc | 0x80);
      if (buf_[1] != cur_->fc && !exc) {
        shift();
        continue;
      }
      if (!exc && got_ >= 3 && buf_[2] != want_) {
        shift();
        continue;
      }
      uint16_t need = exc ? 5 : (uint16_t)(5 + want_);
      if (got_ < need) return;
      uint16_t c = mbCrc(buf_, need - 2);
      if (buf_[need - 2] != (c & 0xFF) || buf_[need - 1] != (c >> 8)) {
        // Resync: der Anfang war vielleicht Müll, der zufällig passte (Müll-Byte == Unit, Echo der eigenen
        // Anfrage bei RE an GND) – ein Byte weiter neu suchen. Kommt bis zur Zeitgrenze keine gültige Antwort,
        // meldet sie RTU_CRC statt RTU_TIMEOUT.
        crcBad_ = true;
        shift();
        continue;
      }
      if (exc) finish(RTU_EXCEPTION, buf_[2], nullptr);
      else finish(RTU_OK, 0, buf_ + 3);
      return;
    }
  }

  void finish(RtuErr why, uint8_t exc, const uint8_t* data) {
    RtuNode* n = cur_;
    cur_ = nullptr;
    state_ = IDLE;
    got_ = 0;
    if (!n) return;
    if (why == RTU_OK) n->rtuDone(data);
    else n->rtuFail(why, exc);
  }

  Port& port_;
  RtuNode *first_ = nullptr, *cur_ = nullptr, *cursor_ = nullptr;
  State state_ = IDLE;
  uint8_t want_ = 0;
  uint16_t got_ = 0;
  // 256 Byte je Bus (nicht je Zeile): längste Antwort 5 + 250 Byte. got_ bleibt ≤ need ≤ 255, weil bei voller
  // Länge immer geprüft und sonst verschoben wird – der Puffer läuft nie über.
  uint8_t buf_[256];
  uint32_t t35Us_ = 0, gapUs_ = MIN_GAP_US;
  uint32_t sentMs_ = 0, sentUs_ = 0, lastRxUs_ = 0;
  bool heard_ = false, sentAny_ = false, crcBad_ = false;
  uint32_t junk_ = 0, requests_ = 0, busyFails_ = 0;
  uint32_t startMs_ = 0, noisyMs_ = 0;
  bool started_ = false, noisy_ = false;
};

}  // namespace sy
