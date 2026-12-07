// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
// Host-Test modbus_tcp: IPAddress, WiFiClient und ein Modbus-Slave je Port im selben Prozess.
// Der Slave antwortet sofort beim write() (oder gar nicht, falsch, mit Ausnahme …, je nach mode).
#pragma once
#include <Arduino.h>
#include <stdio.h>
#include <map>

class IPAddress {
public:
  uint8_t b[4] = {0, 0, 0, 0};
  bool fromString(const char* s) {
    unsigned a[4];
    char extra;
    if (sscanf(s, "%u.%u.%u.%u%c", &a[0], &a[1], &a[2], &a[3], &extra) != 4) return false;
    for (int i = 0; i < 4; i++) {
      if (a[i] > 255) return false;
      b[i] = (uint8_t)a[i];
    }
    return true;
  }
};

struct FakeSlave {
  enum Mode { Normal, Silent, WrongTid, WrongUnit, Exception, CloseOnRequest, WrongCount };
  Mode mode = Normal;
  uint8_t excCode = 2;
  bool accept = true;     // Verbindungsaufbau gelingt
  int connects = 0;       // Aufbau-Versuche
  int requests = 0;       // empfangene Anfragen
  int overlap = 0;        // Anfrage, während die vorige noch offen war (darf nie passieren)
  int release = -1;       // nur so viele Antwort-Bytes lesbar (-1 = alle)
  uint8_t last[12] = {};  // letzte Anfrage
  std::map<uint16_t, uint16_t> holding, input;
  std::map<uint16_t, bool> coils, discrete;
};
inline std::map<uint16_t, FakeSlave>& fakeSlaves() {
  static std::map<uint16_t, FakeSlave> s;
  return s;
}

class WiFiClient {
public:
  int connect(const IPAddress& ip, uint16_t port) {
    (void)ip;
    FakeSlave& s = fakeSlaves()[port];
    s.connects++;
    if (!s.accept) return 0;
    port_ = port;
    up_ = true;
    awaiting_ = false;
    rxLen_ = rxPos_ = 0;
    return 1;
  }
  uint8_t connected() { return up_; }
  int available() {
    int n = (int)(rxLen_ - rxPos_);
    FakeSlave& s = slave();
    if (s.release >= 0 && n > s.release) n = s.release;
    return n;
  }
  int read() {
    if (rxPos_ >= rxLen_) return -1;
    FakeSlave& s = slave();
    if (s.release == 0) return -1;
    if (s.release > 0) s.release--;
    int b = rx_[rxPos_++];
    if (rxPos_ == rxLen_) awaiting_ = false;
    return b;
  }
  size_t write(const uint8_t* q, size_t n) {
    if (!up_) return 0;
    FakeSlave& s = slave();
    if (awaiting_) s.overlap++;
    if (n != 12) return n;
    memcpy(s.last, q, 12);
    s.requests++;
    awaiting_ = true;
    rxLen_ = rxPos_ = 0;
    respond(s, q);
    return n;
  }
  void stop() {
    up_ = false;
    awaiting_ = false;
    rxLen_ = rxPos_ = 0;
  }
  void setTimeout(uint32_t) {}
  void setNoDelay(bool) {}

private:
  FakeSlave& slave() { return fakeSlaves()[port_]; }
  void put(uint8_t b) { rx_[rxLen_++] = b; }
  void respond(FakeSlave& s, const uint8_t* q) {
    if (s.mode == FakeSlave::Silent) return;
    if (s.mode == FakeSlave::CloseOnRequest) {
      up_ = false;
      return;
    }
    uint16_t tid = (uint16_t)(q[0] << 8 | q[1]);
    if (s.mode == FakeSlave::WrongTid) tid++;
    uint8_t unit = s.mode == FakeSlave::WrongUnit ? (uint8_t)(q[6] + 1) : q[6];
    uint8_t fc = q[7];
    uint16_t addr = (uint16_t)(q[8] << 8 | q[9]), qty = (uint16_t)(q[10] << 8 | q[11]);
    uint8_t pdu[256];
    size_t pl = 0;
    if (s.mode == FakeSlave::Exception) {
      pdu[pl++] = fc | 0x80;
      pdu[pl++] = s.excCode;
    } else if (fc == 3 || fc == 4) {
      auto& m = fc == 3 ? s.holding : s.input;
      pdu[pl++] = fc;
      pdu[pl++] = (uint8_t)(qty * 2 + (s.mode == FakeSlave::WrongCount ? 2 : 0));
      for (uint16_t i = 0; i < qty + (s.mode == FakeSlave::WrongCount ? 1 : 0); i++) {
        uint16_t v = m.count((uint16_t)(addr + i)) ? m[(uint16_t)(addr + i)] : 0;
        pdu[pl++] = v >> 8;
        pdu[pl++] = v & 0xFF;
      }
    } else {
      auto& m = fc == 1 ? s.coils : s.discrete;
      pdu[pl++] = fc;
      uint8_t nb = (uint8_t)((qty + 7) / 8);
      pdu[pl++] = nb;
      for (uint8_t k = 0; k < nb; k++) {
        uint8_t v = 0;
        for (int bit = 0; bit < 8 && k * 8 + bit < qty; bit++)
          if (m.count((uint16_t)(addr + k * 8 + bit)) && m[(uint16_t)(addr + k * 8 + bit)]) v |= (uint8_t)(1 << bit);
        pdu[pl++] = v;
      }
    }
    put(tid >> 8);
    put(tid & 0xFF);
    put(0);
    put(0);
    put((uint8_t)((pl + 1) >> 8));
    put((uint8_t)((pl + 1) & 0xFF));
    put(unit);
    for (size_t i = 0; i < pl; i++) put(pdu[i]);
  }

  uint16_t port_ = 0;
  bool up_ = false, awaiting_ = false;
  uint8_t rx_[300];
  size_t rxLen_ = 0, rxPos_ = 0;
};
