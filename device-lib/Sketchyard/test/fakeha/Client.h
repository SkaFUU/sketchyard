// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
// Host-Test: Client wie Arduino (Basisklasse) und ein Fake mit Empfangs-/Sendepuffer.
#pragma once
#include "Arduino.h"

class Client : public Print {
public:
  virtual int connect(const char* host, uint16_t port) = 0;
  virtual uint8_t connected() = 0;
  virtual int available() = 0;
  virtual int read() = 0;
  virtual int read(uint8_t* b, size_t n) = 0;
  virtual void stop() = 0;
  using Print::write;
};

/** Broker-Ersatz: rx = was der „Broker“ schickt, tx = was das Gerät gesendet hat. */
class FakeClient : public Client {
public:
  uint8_t rx[8192];
  size_t rxLen = 0, rxPos = 0;
  uint8_t tx[65536];
  size_t txLen = 0;
  bool up = false;
  uint32_t slowEvery = 0;  // Test: alle n gesendeten Bytes vergeht 1 ms (langsames Netz)
  bool failWrite = false;  // Test: Schreiben schlägt fehl (Sendepuffer voll)

  int connect(const char*, uint16_t) override {
    up = true;
    return 1;
  }
  uint8_t connected() override { return up; }
  int available() override { return (int)(rxLen - rxPos); }
  int read() override { return rxPos < rxLen ? rx[rxPos++] : -1; }
  int read(uint8_t* b, size_t n) override {
    size_t k = 0;
    while (k < n && rxPos < rxLen) b[k++] = rx[rxPos++];
    return (int)k;
  }
  void stop() override { up = false; }
  size_t write(uint8_t b) override {
    if (failWrite) return 0;
    if (txLen < sizeof(tx)) tx[txLen++] = b;
    if (slowEvery && !(txLen % slowEvery)) fakeNow++;
    return 1;
  }
  using Client::write;

  void feed(const uint8_t* b, size_t n) {
    if (rxPos == rxLen) rxPos = rxLen = 0;
    memcpy(rx + rxLen, b, n);
    rxLen += n;
  }
  /** PUBLISH vom Broker (retained = lag schon am Broker, kam beim Abonnieren). */
  void publish(const char* topic, const char* payload, bool retained) { publishQ(topic, payload, retained, 0); }
  /** PUBLISH mit QoS 1, wenn pid != 0 (Paket-ID nach dem Topic). */
  void publishQ(const char* topic, const char* payload, bool retained, uint16_t pid) {
    size_t tl = strlen(topic), pl = strlen(payload), len = 2 + tl + pl + (pid ? 2 : 0);
    uint8_t h[4] = {(uint8_t)((retained ? 0x31 : 0x30) | (pid ? 0x02 : 0))};
    size_t n = 1;
    do {
      uint8_t b = len % 128;
      len /= 128;
      if (len) b |= 0x80;
      h[n++] = b;
    } while (len);
    feed(h, n);
    const uint8_t L[] = {(uint8_t)(tl >> 8), (uint8_t)tl};
    feed(L, 2);
    feed(reinterpret_cast<const uint8_t*>(topic), tl);
    if (pid) {
      const uint8_t P[] = {(uint8_t)(pid >> 8), (uint8_t)pid};
      feed(P, 2);
    }
    feed(reinterpret_cast<const uint8_t*>(payload), pl);
  }
};
