// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// ESP32: Verbindung zum Broker in Schritten aufbauen, ohne loop() anzuhalten (1.1). Namensauflösung über den
// lwIP-Rückruf, TCP über einen nicht blockierenden Socket, dann Anmeldung (sy::Mqtt::open/openPoll).
// WiFiClient::connect wartet dagegen bis zu 3 s auf TCP und bei der Namensauflösung noch länger.
// Andere Plattformen und Geräte mit Tiefschlaf: weiter sy::Mqtt::connect.
#include <Arduino.h>
#include <errno.h>
#include <fcntl.h>
#include <string.h>
#include <lwip/dns.h>
#include <lwip/sockets.h>
#include <lwip/tcpip.h>

#include "mqtt.h"

#ifndef SY_MQTT_DNS_MS  // max. Zeit für die Namensauflösung (loop() läuft weiter)
#define SY_MQTT_DNS_MS 15000
#endif
#ifndef SY_MQTT_TCP_MS  // max. Zeit für den TCP-Aufbau (loop() läuft weiter)
#define SY_MQTT_TCP_MS 5000
#endif

namespace sy {

class TcpDial {
public:
  /** Aufbau beginnen; host muss gültig bleiben (fester Text). */
  void start(const char* host, uint16_t port) {
    abort();
    port_ = port;
    t0_ = millis();
    Dns& d = dns();
    d.host = host;
    gen_ = (gen_ + 1) & 0x3FFFFFFF;
    phase_ = Phase::Dns;
    // DNS-Funktionen von lwIP laufen nur im TCP/IP-Task (kein Lock nötig)
    if (tcpip_callback(&TcpDial::resolve, reinterpret_cast<void*>(static_cast<uintptr_t>(gen_))) != ERR_OK) phase_ = Phase::Failed;
  }

  /** Ein Schritt, wartet nie. Busy = weiter aufrufen, Ok = take(), Failed = nicht erreichbar. */
  Step poll() {
    if (phase_ == Phase::Dns) {
      Dns& d = dns();
      uint32_t done = __atomic_load_n(&d.done, __ATOMIC_ACQUIRE);
      if (done == ((gen_ << 2) | 1)) connectTo(d.addr);
      else if (done == ((gen_ << 2) | 2) || millis() - t0_ > SY_MQTT_DNS_MS) phase_ = Phase::Failed;
    }
    if (phase_ == Phase::Tcp) {
      fd_set w;
      FD_ZERO(&w);
      FD_SET(fd_, &w);
      struct timeval tv = {};
      int r = select(fd_ + 1, nullptr, &w, nullptr, &tv);
      if (r > 0) {
        int err = 0;
        socklen_t l = sizeof(err);
        if (getsockopt(fd_, SOL_SOCKET, SO_ERROR, &err, &l) < 0 || err) fail();
        else phase_ = Phase::Up;
      } else if (r < 0 || millis() - t0_ > SY_MQTT_TCP_MS) {
        fail();
      }
    }
    return phase_ == Phase::Up ? Step::Ok : phase_ == Phase::Dns || phase_ == Phase::Tcp ? Step::Busy : Step::Failed;
  }

  /** Verbundenen Socket übernehmen (wie WiFiClient::connect: blockierend mit 3 s Grenze je Lesen/Schreiben). */
  int take() {
    int fd = fd_;
    fd_ = -1;
    phase_ = Phase::Idle;
    if (fd < 0) return -1;
    struct timeval tv = {};
    tv.tv_sec = 3;
    setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &tv, sizeof(tv));
    setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof(tv));
    fcntl(fd, F_SETFL, fcntl(fd, F_GETFL, 0) & ~O_NONBLOCK);
    return fd;
  }

  void abort() {
    fail();
    phase_ = Phase::Idle;
  }

private:
  enum class Phase : uint8_t { Idle, Dns, Tcp, Up, Failed };
  /** Ergebnis der Namensauflösung; statisch, weil ein später Rückruf noch kommen kann. done = gen << 2 | 1 (ok) / 2 (Fehler):
   *  gehört das Ergebnis zu einem alten Versuch, passt gen nicht. */
  struct Dns {
    const char* host = nullptr;
    ip_addr_t addr = {};
    uint32_t done = 0;
  };
  static Dns& dns() {
    static Dns d;
    return d;
  }
  Phase phase_ = Phase::Idle;
  int fd_ = -1;
  uint16_t port_ = 0;
  uint32_t t0_ = 0, gen_ = 0;

  static void finish(uint32_t gen, const ip_addr_t* a) {
    Dns& d = dns();
    if (a) d.addr = *a;
    __atomic_store_n(&d.done, (gen << 2) | (a ? 1u : 2u), __ATOMIC_RELEASE);
  }
  static void found(const char*, const ip_addr_t* a, void* arg) { finish((uint32_t)reinterpret_cast<uintptr_t>(arg), a); }
  static void resolve(void* arg) {  // im TCP/IP-Task
    ip_addr_t a = {};
    err_t e = dns_gethostbyname(dns().host, &a, &TcpDial::found, arg);
    if (e == ERR_OK) finish((uint32_t)reinterpret_cast<uintptr_t>(arg), &a);  // IP-Adresse oder schon bekannt
    else if (e != ERR_INPROGRESS) finish((uint32_t)reinterpret_cast<uintptr_t>(arg), nullptr);
  }

  void fail() {
    if (fd_ >= 0) ::close(fd_);
    fd_ = -1;
    phase_ = Phase::Failed;
  }

  void connectTo(const ip_addr_t& a) {
    struct sockaddr_storage sa = {};
    socklen_t len = sizeof(struct sockaddr_in);
#if LWIP_IPV6
    if (a.type == IPADDR_TYPE_V6) {
      auto* s6 = reinterpret_cast<struct sockaddr_in6*>(&sa);
      s6->sin6_family = AF_INET6;
      s6->sin6_port = htons(port_);
      memcpy(&s6->sin6_addr, ip_2_ip6(&a)->addr, 16);
#if LWIP_IPV6_SCOPES
      s6->sin6_scope_id = ip6_addr_zone(ip_2_ip6(&a));
#endif
      len = sizeof(struct sockaddr_in6);
    } else
#endif
    {
      auto* s4 = reinterpret_cast<struct sockaddr_in*>(&sa);
      s4->sin_family = AF_INET;
      s4->sin_port = htons(port_);
      s4->sin_addr.s_addr = ip_2_ip4(&a)->addr;
    }
    t0_ = millis();
    fd_ = socket(sa.ss_family, SOCK_STREAM, 0);
    if (fd_ < 0) {
      phase_ = Phase::Failed;
      return;
    }
    fcntl(fd_, F_SETFL, fcntl(fd_, F_GETFL, 0) | O_NONBLOCK);
    if (::connect(fd_, reinterpret_cast<struct sockaddr*>(&sa), len) < 0 && errno != EINPROGRESS) fail();
    else phase_ = Phase::Tcp;
  }
};

/** Ganzer Aufbau (Name → TCP → Anmeldung) in Schritten. C = WiFiClient (muss sich aus einem Socket bilden lassen). */
template <class C>
class MqttDial {
public:
  bool active() const { return on_; }
  void start(Mqtt& m, const char* host, uint16_t port) {
    m.reset();
    dial_.start(host, port);
    on_ = true;
    tcp_ = false;
  }
  Step step(Mqtt& m, C& client, const char* clientId, const char* user, const char* pass, const char* willTopic, const char* willMsg) {
    if (!on_) return Step::Failed;
    Step s;
    if (!tcp_) {
      s = dial_.poll();
      if (s == Step::Ok) {
        client = C(dial_.take());
        m.open(clientId, user, pass, willTopic, willMsg);
        tcp_ = true;
        s = Step::Busy;
      }
    } else {
      s = m.openPoll();
    }
    if (s != Step::Busy) on_ = false;
    return s;
  }
  void abort() {
    dial_.abort();
    on_ = tcp_ = false;
  }

private:
  TcpDial dial_;
  bool on_ = false, tcp_ = false;
};

}  // namespace sy
