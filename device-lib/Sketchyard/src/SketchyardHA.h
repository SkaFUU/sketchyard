// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// Baustein ha ohne die übrigen Bausteine – für jedes Board mit Netzwerk-Client (z. B. Mega +
// W5100 mit Ethernet.h), auch für Sketches, die Netzwerk/OTA selbst machen. Wie ArduinoHA:
//
//   #include <Ethernet.h>
//   #include <SketchyardHA.h>
//   EthernetClient eth;
//   SketchyardHA ha(eth, "garden", "Garden");        // Topic-Name, Anzeigename
//   HaCover dach("dach", true);
//   void setup() { Ethernet.begin(mac); dach.setName("Dach"); ha.begin(IPAddress(192,168,1,10), "user", "pass"); }
//   void loop()  { Ethernet.maintain(); ha.loop(); }
//
// Mit der Geräte-Bibliothek (Baustein ha in Sketchyard) braucht man diese Datei nicht.
#include "sy/mqtt.h"
#include "sy/ha.h"

#ifndef FW_VERSION
#define FW_VERSION nullptr
#endif
#ifndef SY_HA_SUBS  // subscribe(): Anzahl fremder Topics (je ein Zeiger RAM)
#define SY_HA_SUBS 4
#endif

class SketchyardHA {
public:
  typedef void (*MsgFn)(const char* topic, const char* payload);
  /** id: Topic-Name (a-z 0-9 _), name: Anzeigename in HA */
  SketchyardHA(Client& c, const char* id, const char* name = nullptr) : id_(id), name_(name ? name : id) { mqtt_.setClient(c); }

  HaDevice& device() { return sy::Ha::get().device(); }
  void setDiscoveryPrefix(const char* p) { sy::Ha::get().setDiscoveryPrefix(p); }
  /** Umstieg von ArduinoHA: alte retained Werte "<prefix>/<geräte-id>" einmal übernehmen (vor begin). */
  void legacyRestore(const char* base) { sy::Ha::get().setLegacyRestore(base); }
  /** Fremdes Topic abonnieren (fester Text, bleibt über Neuverbindungen); Nachrichten an onMessage. */
  bool subscribe(const char* topic) {
    if (nSubs_ >= SY_HA_SUBS) return false;
    subs_[nSubs_++] = topic;
    if (mqtt_.connected()) mqtt_.subscribe(topic);
    return true;
  }
  void onMessage(MsgFn fn) { msg_ = fn; }
  void onConnected(void (*fn)()) { conn_ = fn; }
  void onDisconnected(void (*fn)()) { disc_ = fn; }
  /** Während des Wartens auf den Broker alle ~5 ms (Schutzlogik: Endlagen, Motor aus …). */
  void onMqttWait(void (*fn)()) { mqtt_.setWaitHook(fn); }

  bool begin(const IPAddress& host, const char* user = nullptr, const char* pass = nullptr, uint16_t port = 1883) {
    ip_ = host;
    host_ = nullptr;
    return start(user, pass, port);
  }
  bool begin(const char* host, const char* user = nullptr, const char* pass = nullptr, uint16_t port = 1883) {
    host_ = host;
    return start(user, pass, port);
  }

  /** In jedem loop()-Durchlauf. Verbindet bei Bedarf neu (2 s … 60 s Abstand). */
  void loop() {
    if (!started_) return;
    if (!mqtt_.connected()) {
      if (up_) {
        sy::Ha::get().disconnected();
        if (disc_) disc_();
      }
      up_ = false;
      if (millis() - try_ < wait_) return;
      try_ = millis();
      if (!connect()) {
        wait_ = wait_ < 60000UL ? wait_ * 2 : 60000UL;
        return;
      }
      wait_ = 2000;
    }
    mqtt_.loop();
    if (!mqtt_.connected()) return;
    if (!up_) {
      sy::Ha::get().connected();
      for (uint8_t i = 0; i < nSubs_; i++) mqtt_.subscribe(subs_[i]);
      up_ = true;
      if (conn_) conn_();
    }
    sy::Ha::get().loop();
  }

  bool connected() { return mqtt_.connected(); }
  /** Eigene Nachricht senden (Topic frei) */
  bool publish(const char* topic, const char* payload, bool retain = false) { return mqtt_.publish(topic, payload, retain); }

private:
  sy::Mqtt mqtt_;
  const char *id_, *name_, *host_ = nullptr, *user_ = nullptr, *pass_ = nullptr;
  IPAddress ip_;
  uint16_t port_ = 1883;
  char avail_[64] = "";
  bool started_ = false, up_ = false;
  uint32_t try_ = 0, wait_ = 2000;
  const char* subs_[SY_HA_SUBS];
  uint8_t nSubs_ = 0;
  MsgFn msg_ = nullptr;
  void (*conn_)() = nullptr;
  void (*disc_)() = nullptr;

  bool start(const char* user, const char* pass, uint16_t port) {
    user_ = user;
    pass_ = pass;
    port_ = port;
    snprintf(avail_, sizeof(avail_), "sketchyard/%s/dev/avail", id_);
    mqtt_.onMessage(&SketchyardHA::onMsg, this);
    sy::Ha::get().begin(mqtt_, id_, avail_, name_, FW_VERSION);
    started_ = true;
    try_ = millis();
    return connect();
  }
  bool connect() {
    char cid[40];
    snprintf(cid, sizeof(cid), "sy-%s", id_);
    // Name oder IP: Mqtt::connect nimmt einen Namen – IP als Text übergeben
    char ipText[16];
    const char* h = host_;
    if (!h) {
      snprintf(ipText, sizeof(ipText), "%u.%u.%u.%u", ip_[0], ip_[1], ip_[2], ip_[3]);
      h = ipText;
    }
    if (!mqtt_.connect(h, port_, cid, user_, pass_, avail_, "offline")) return false;
    mqtt_.publish(avail_, "online", true);
    return true;
  }
  static void onMsg(const char* topic, const char* payload, void* ctx) {
    if (sy::Ha::get().message(topic, payload)) return;
    SketchyardHA* self = static_cast<SketchyardHA*>(ctx);
    if (self->msg_) self->msg_(topic, payload);
  }
};
