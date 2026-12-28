// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
// Host-Test Verbindung zum Broker in Schritten (1.1, sy/tcpdial.h) mit echten Sockets auf 127.0.0.1: kein
// Schritt wartet, Namensauflösung hängt/scheitert/kommt zu spät, Broker aus, Anmeldung abgelehnt (rc 5), Abbruch.
//   g++ -std=gnu++17 -Wall -Wextra -Ifakelwip -Ifakeha -I../src tcpdial_test.cpp -o /tmp/td && /tmp/td
#include <netinet/tcp.h>
#include <stdio.h>
#include <string>
#include "Client.h"
#include "sy/tcpdial.h"

static int fails = 0, checks = 0;
#define CHECK(c)                                            \
  do {                                                      \
    checks++;                                               \
    if (!(c)) {                                             \
      fails++;                                              \
      printf("FEHLER %s:%d: %s\n", __FILE__, __LINE__, #c); \
    }                                                       \
  } while (0)

// ---- Namensauflösung ----
enum class Dns { Now, Later, Error, Never };
static Dns mode = Dns::Now;
static dns_found_callback cb = nullptr;
static void* cbArg = nullptr;
static bool taskFull = false;
err_t dns_gethostbyname(const char*, ip_addr_t* a, dns_found_callback f, void* arg) {
  if (mode == Dns::Error) return ERR_ARG;
  if (mode == Dns::Now) {
    a->addr = htonl(INADDR_LOOPBACK);
    return ERR_OK;
  }
  cb = f;
  cbArg = arg;
  return ERR_INPROGRESS;
}
err_t tcpip_callback(void (*fn)(void*), void* arg) {
  if (taskFull) return ERR_MEM;
  fn(arg);
  return ERR_OK;
}

// ---- Client aus einem Socket, wie WiFiClient(int) ----
class Sock : public Client {
public:
  int fd = -1;
  Sock() {}
  explicit Sock(int f) : fd(f) {
    int on = 1;  // sonst sammelt der Rechner die kleinen Pakete
    setsockopt(f, IPPROTO_TCP, TCP_NODELAY, &on, sizeof on);
  }
  int connect(const char*, uint16_t) override {
    CHECK(!"blockierendes connect() darf nie laufen");
    return 0;
  }
  uint8_t connected() override {
    char c;
    return fd >= 0 && recv(fd, &c, 1, MSG_PEEK | MSG_DONTWAIT) != 0;
  }
  int available() override {
    char b[64];
    ssize_t n = fd < 0 ? 0 : recv(fd, b, sizeof b, MSG_PEEK | MSG_DONTWAIT);
    return n > 0 ? (int)n : 0;
  }
  int read() override {
    uint8_t b;
    return read(&b, 1) == 1 ? b : -1;
  }
  int read(uint8_t* b, size_t n) override { return (int)recv(fd, b, n, MSG_DONTWAIT); }
  void stop() override {
    if (fd >= 0) ::close(fd);
    fd = -1;
  }
  size_t write(uint8_t b) override { return send(fd, &b, 1, MSG_NOSIGNAL) == 1; }
  using Client::write;
};

// ---- Broker ----
static int srv = -1, peer = -1;
static uint16_t port = 0;
static void listenOn() {
  srv = socket(AF_INET, SOCK_STREAM, 0);
  sockaddr_in a = {};
  a.sin_family = AF_INET;
  a.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  CHECK(bind(srv, (sockaddr*)&a, sizeof a) == 0 && listen(srv, 4) == 0);
  socklen_t l = sizeof a;
  getsockname(srv, (sockaddr*)&a, &l);
  port = ntohs(a.sin_port);
}
static std::string got() {
  char b[256];
  usleep(2000);
  ssize_t n = recv(peer, b, sizeof b, MSG_DONTWAIT);
  return n > 0 ? std::string(b, (size_t)n) : "";
}

static Sock net;
static sy::Mqtt mq;
static sy::MqttDial<Sock> dial;
static sy::Step step() { return dial.step(mq, net, "sy-t", "u", "p", "t/a", "offline"); }
/** Schritte, bis ein Ergebnis da ist oder n erreicht ist (Testzeit steht dabei still: nichts darf warten). */
static sy::Step run(int n = 200) {
  uint32_t t = fakeNow;
  sy::Step s = sy::Step::Busy;
  while (n-- && (s = step()) == sy::Step::Busy) usleep(500);
  CHECK(fakeNow == t);
  return s;
}
static void toConnack() {  // TCP steht, CONNECT ist beim Broker
  dial.start(mq, "b", port);
  CHECK(run(20) == sy::Step::Busy);
  peer = accept(srv, nullptr, nullptr);
  std::string c = got();
  CHECK(c.size() > 14 && c[0] == 0x10 && c.find("sy-t") != std::string::npos && c.find("offline") != std::string::npos);
}
static void answer(uint8_t rc) {
  const uint8_t a[] = {0x20, 2, 0, rc};
  CHECK(send(peer, a, 4, 0) == 4);
}

int main() {
  mq.setClient(net);
  listenOn();

  // Normal, danach senden
  toConnack();
  CHECK(!mq.connected() && dial.active());
  CHECK(!mq.publish("a", "b"));  // vor der Antwort des Brokers nichts senden
  answer(0);
  CHECK(run() == sy::Step::Ok && mq.connected() && !dial.active());
  CHECK(mq.publish("a", "bc") && got() == std::string("\x30\x05\x00\x01" "abc", 7));

  // Anmeldung abgelehnt, Broker trennt sofort danach
  toConnack();
  answer(5);
  ::close(peer);
  CHECK(run() == sy::Step::Failed && mq.lastRc() == 5 && !mq.connected() && net.fd < 0);

  // Broker schweigt: Ende nach SY_MQTT_CONNACK_MS, rc wieder 0
  toConnack();
  CHECK(mq.lastRc() == 0);
  fakeNow += SY_MQTT_CONNACK_MS + 1;
  CHECK(step() == sy::Step::Failed && mq.lastRc() == 0 && net.fd < 0);

  // Broker trennt ohne Antwort
  toConnack();
  ::close(peer);
  CHECK(run() == sy::Step::Failed && mq.lastRc() == 0);

  // Namensauflösung kommt später
  mode = Dns::Later;
  dial.start(mq, "b", port);
  CHECK(run(5) == sy::Step::Busy);
  ip_addr_t lo = {htonl(INADDR_LOOPBACK)};
  cb("b", &lo, cbArg);
  CHECK(run(20) == sy::Step::Busy);
  peer = accept(srv, nullptr, nullptr);
  CHECK(got().size() > 14);
  answer(0);
  CHECK(run() == sy::Step::Ok);

  // Name unbekannt (Rückruf ohne Adresse), sofortiger Fehler, TCP/IP-Task voll
  dial.start(mq, "b", port);
  cb("b", nullptr, cbArg);
  CHECK(run() == sy::Step::Failed);
  mode = Dns::Error;
  dial.start(mq, "b", port);
  CHECK(run() == sy::Step::Failed);
  taskFull = true;
  dial.start(mq, "b", port);
  CHECK(run() == sy::Step::Failed);
  taskFull = false;

  // Namensauflösung hängt; die späte Antwort des alten Versuchs zählt beim neuen nicht
  mode = Dns::Never;
  dial.start(mq, "b", port);
  auto oldCb = cb;
  void* oldArg = cbArg;
  CHECK(step() == sy::Step::Busy);
  fakeNow += SY_MQTT_DNS_MS + 1;
  CHECK(step() == sy::Step::Failed);
  dial.start(mq, "b", port);
  oldCb("b", &lo, oldArg);
  CHECK(run(5) == sy::Step::Busy);
  cb("b", nullptr, cbArg);
  CHECK(run() == sy::Step::Failed);

  // Abbruch mitten im Aufbau und während der Anmeldung
  mode = Dns::Now;
  dial.start(mq, "b", port);
  dial.abort();
  CHECK(!dial.active() && step() == sy::Step::Failed);
  toConnack();
  dial.abort();
  mq.disconnect();
  CHECK(!dial.active() && net.fd < 0);
  usleep(2000);
  char x;
  CHECK(recv(peer, &x, 1, MSG_DONTWAIT) == 0);  // Broker sieht die Trennung

  // Broker aus: abgelehnt, danach wieder da
  ::close(srv);
  dial.start(mq, "b", port);
  CHECK(run() == sy::Step::Failed && mq.lastRc() == 0);
  listenOn();
  toConnack();
  answer(0);
  CHECK(run() == sy::Step::Ok && mq.connected());

  // Volle Warteschlange des Brokers: SYN bleibt ohne Antwort → Ende nach SY_MQTT_TCP_MS
  int full = socket(AF_INET, SOCK_STREAM, 0);
  sockaddr_in a = {};
  a.sin_family = AF_INET;
  a.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  CHECK(bind(full, (sockaddr*)&a, sizeof a) == 0 && listen(full, 0) == 0);
  socklen_t l = sizeof a;
  getsockname(full, (sockaddr*)&a, &l);
  int fill[4];
  for (int& f : fill) {
    f = socket(AF_INET, SOCK_STREAM | SOCK_NONBLOCK, 0);
    (void)!connect(f, (sockaddr*)&a, sizeof a);
  }
  usleep(5000);
  dial.start(mq, "b", ntohs(a.sin_port));
  CHECK(run(20) == sy::Step::Busy);
  fakeNow += SY_MQTT_TCP_MS + 1;
  CHECK(step() == sy::Step::Failed);

  printf("%d Prüfungen, %d Fehler\n", checks, fails);
  return fails ? 1 : 0;
}
