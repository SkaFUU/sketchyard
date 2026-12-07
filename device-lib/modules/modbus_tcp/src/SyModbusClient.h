// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// Schlanker Modbus-TCP-Client (nur lesen: FC1/2/3/4) für das Modul modbus_tcp der Pin-Tabelle.
//
// Eine Verbindung je Host:Port, geteilt von allen Zeilen dorthin (statische Liste). Immer nur eine
// offene Anfrage je Verbindung: Zeilen am selben Gerät fragen nacheinander, nie gebündelt.
// Blockieren nur beim Verbindungsaufbau: höchstens SY_MODBUS_CONNECT_MS (500 ms) und höchstens ein
// Aufbau je IO-Zyklus (alle Verbindungen zusammen); die Antwort wird ohne Warten abgeholt (Zeitgrenze
// SY_MODBUS_TIMEOUT_MS, 1 s). Nach einem Fehler erst nach der Pause wieder ein Aufbau.
// Fehler: Zeitüberschreitung, getrennte Verbindung, falsche Transaktions-Nr. → Verbindung zu, Pause
// 1 s, 2 s, 4 s … höchstens 30 s, dann neuer Aufbau. Modbus-Ausnahme (Funktion | 0x80) → nur diese
// Anfrage gilt als Fehler, die Verbindung bleibt.
// Hostname statt IP: wird beim Aufbau aufgelöst (DNS kann länger blockieren, auf dem ESP32 ohne eigene
// Zeitgrenze) – IP-Adresse empfohlen.
#include <Arduino.h>
#ifndef SY_MODBUS_HOST_TEST
#if defined(ESP8266)
#include <ESP8266WiFi.h>
#else
#include <WiFi.h>
#endif
#endif
#include <string.h>

#ifndef SY_MODBUS_TIMEOUT_MS
#define SY_MODBUS_TIMEOUT_MS 1000
#endif
#ifndef SY_MODBUS_CONNECT_MS
#define SY_MODBUS_CONNECT_MS 500
#endif

namespace sy {

class ModbusConn {
public:
  /** Ergebnis von poll(): läuft noch, fertig (Daten in data()), Fehler */
  enum Result : int8_t { Busy = 0, Done = 1, Failed = -1 };
  static constexpr uint32_t BACKOFF_MIN_MS = 1000, BACKOFF_MAX_MS = 30000;

  /** Verbindung zu host:port holen (wird beim ersten Mal angelegt und bleibt). */
  static ModbusConn& get(const char* host, uint16_t port) {
    for (ModbusConn* c = first(); c; c = c->next_)
      if (c->port_ == port && !strcmp(c->host_, host)) return *c;
    ModbusConn* c = new ModbusConn(host, port);
    c->next_ = first();
    first() = c;
    return *c;
  }

  /** Frei für eine neue Anfrage? (keine offene Anfrage) */
  bool idle() const { return !owner_; }
  /** In der Pause nach einem Verbindungsfehler? */
  bool backingOff(uint32_t now) {
    if (!waitUntil_) return false;
    if ((int32_t)(now - waitUntil_) < 0) return true;
    waitUntil_ = 0;  // Pause vorbei (zurücksetzen, sonst gilt sie nach dem millis()-Überlauf wieder)
    return false;
  }

  /** Anfrage senden: Sent, Later (belegt oder in diesem Zyklus schon ein Aufbau – nächster Zyklus),
   *  Failed (Pause nach Fehler, Aufbau oder Senden gescheitert). */
  enum Send : int8_t { Later = 0, Sent = 1, NotSent = -1 };
  Send request(const void* who, uint32_t now, uint8_t unit, uint8_t fc, uint16_t addr, uint16_t qty) {
    if (owner_) return Later;
    if (backingOff(now)) return NotSent;
    if (!client_.connected()) {
      if (cycleToken() == now + 1) return Later;  // in diesem Zyklus hat schon eine Verbindung aufgebaut
      cycleToken() = now + 1;
      if (!open()) {
        fail(now);
        return NotSent;
      }
    }
    uint8_t q[12];
    tid_++;
    q[0] = tid_ >> 8;
    q[1] = tid_ & 0xFF;
    q[2] = q[3] = 0;  // Protokoll 0
    q[4] = 0;
    q[5] = 6;  // Länge: Unit + PDU
    q[6] = unit;
    q[7] = fc;
    q[8] = addr >> 8;
    q[9] = addr & 0xFF;
    q[10] = qty >> 8;
    q[11] = qty & 0xFF;
    while (client_.available()) client_.read();  // Reste einer abgebrochenen Antwort weg
    if (client_.write(q, sizeof(q)) != sizeof(q)) {
      fail(now);
      return NotSent;
    }
    owner_ = who;
    unit_ = unit;
    fc_ = fc;
    qty_ = qty;
    sentAt_ = now;
    got_ = 0;
    return Sent;
  }

  /** Antwort abholen, ohne zu warten – nur der Absender der offenen Anfrage. */
  Result poll(const void* who, uint32_t now) {
    if (owner_ != who) return Failed;
    while (got_ < sizeof(buf_) && client_.available()) {
      int b = client_.read();
      if (b < 0) break;
      buf_[got_++] = (uint8_t)b;
    }
    if (got_ >= 7) {
      uint16_t len = (uint16_t)(buf_[4] << 8 | buf_[5]);
      uint16_t tid = (uint16_t)(buf_[0] << 8 | buf_[1]);
      if (tid != tid_ || buf_[2] || buf_[3] || len < 3 || len > 254) return broken(now);  // falsche Antwort: neu verbinden
      if (got_ >= 6u + len) {
        owner_ = nullptr;
        if (buf_[6] != unit_) return broken(now);
        if (buf_[7] == (fc_ | 0x80)) {
          exc_ = len >= 3 ? buf_[8] : 0;
          return Failed;  // Ausnahme: Gerät antwortet, Register/Funktion abgelehnt
        }
        if (buf_[7] != fc_) return broken(now);
        uint8_t want = fc_ <= 2 ? (uint8_t)((qty_ + 7) / 8) : (uint8_t)(qty_ * 2);
        if (buf_[8] != want || len != 3u + want) return broken(now);
        exc_ = 0;
        backoff_ = 0;
        return Done;
      }
    }
    if (!client_.connected() && !client_.available()) return broken(now);
    if (now - sentAt_ >= SY_MODBUS_TIMEOUT_MS) return broken(now);
    return Busy;
  }

  /** Daten der letzten Antwort (nach dem Byte-Zähler) */
  const uint8_t* data() const { return buf_ + 9; }
  /** Code der letzten Modbus-Ausnahme (0 = keine) */
  uint8_t exception() const { return exc_; }

#ifdef SY_MODBUS_HOST_TEST
  WiFiClient& client() { return client_; }
  static void resetAll() {
    while (first()) {
      ModbusConn* c = first();
      first() = c->next_;
      delete c;
    }
    cycleToken() = 0;
  }
#endif

private:
  ModbusConn(const char* host, uint16_t port) : host_(host), port_(port) {}
  static ModbusConn*& first() {
    static ModbusConn* f = nullptr;
    return f;
  }
  /** now+1 des Zyklus, in dem zuletzt aufgebaut wurde (0 = nie) */
  static uint32_t& cycleToken() {
    static uint32_t t = 0;
    return t;
  }

  bool open() {
#if !defined(SY_MODBUS_HOST_TEST) && defined(SY_NETWORK) && SY_NETWORK == 1
    if (WiFi.status() != WL_CONNECTED) return false;
#endif
    if (!resolved_) {
      if (!ip_.fromString(host_)) {
#if defined(SY_MODBUS_HOST_TEST)
        return false;
#elif defined(ESP32)
        if (!WiFi.hostByName(host_, ip_)) return false;
#else
        if (!WiFi.hostByName(host_, ip_, SY_MODBUS_CONNECT_MS)) return false;
#endif
      }
      resolved_ = true;
    }
    client_.stop();
    client_.setTimeout(SY_MODBUS_CONNECT_MS);  // ESP8266/Pico: Zeitgrenze des Aufbaus
#if defined(ESP32) && !defined(SY_MODBUS_HOST_TEST)
    if (!client_.connect(ip_, port_, SY_MODBUS_CONNECT_MS)) return false;
#else
    if (!client_.connect(ip_, port_)) return false;
#endif
    client_.setTimeout(SY_MODBUS_TIMEOUT_MS);
    client_.setNoDelay(true);
    return true;
  }
  void fail(uint32_t now) {
    client_.stop();
    resolved_ = false;  // Hostname beim nächsten Aufbau neu auflösen
    backoff_ = backoff_ ? (backoff_ >= BACKOFF_MAX_MS / 2 ? BACKOFF_MAX_MS : backoff_ * 2) : BACKOFF_MIN_MS;
    waitUntil_ = now + backoff_;
    if (!waitUntil_) waitUntil_ = 1;
  }
  Result broken(uint32_t now) {
    owner_ = nullptr;
    fail(now);
    return Failed;
  }

  ModbusConn* next_ = nullptr;
  const char* host_;
  uint16_t port_;
  WiFiClient client_;
  IPAddress ip_;
  bool resolved_ = false;
  const void* owner_ = nullptr;
  uint16_t tid_ = 0, qty_ = 0;
  uint8_t unit_ = 0, fc_ = 0, exc_ = 0;
  uint32_t sentAt_ = 0, backoff_ = 0, waitUntil_ = 0;
  uint16_t got_ = 0;
  uint8_t buf_[6 + 254];  // MBAP-Kopf (6) + höchste Länge
};

}  // namespace sy
