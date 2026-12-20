// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// Kleiner MQTT-3.1.1-Client (Last Will, Keepalive) über einen Arduino-Client. Ausgehend QoS 0;
// eingehend QoS 1 (Abo mit QoS 1, PUBACK erst nach dem Callback). Zusammen mit "qos":1 in der Discovery ist
// HA→Broker bestätigt. Clean Session bleibt: nach einer Trennung verwirft der Broker Unbestätigtes – dafür
// sorgen retained Befehle bzw. der Abgleich nach dem Verbinden; QoS 1 ist kein Speicher über Trennungen.
// Eigener Code statt Fremdbibliothek: feste Puffer, nichts blockiert länger als der Verbindungsaufbau.
#include <Arduino.h>
#include <Client.h>

namespace sy {

class Mqtt {
public:
  using Handler = void (*)(const char* topic, const char* payload, void* ctx);

  void setClient(Client& c) { c_ = &c; }
  void onMessage(Handler h, void* ctx) {
    handler_ = h;
    ctx_ = ctx;
  }
  bool connected() { return c_ && up_ && c_->connected(); }

  /** Verbindet (blockiert höchstens die Verbindungszeit des Clients). */
  bool connect(const char* host, uint16_t port, const char* clientId, const char* user, const char* pass, const char* willTopic, const char* willMsg) {
    if (!c_) return false;
    up_ = false;
    lastRc_ = 0;  // 0 = keine Antwort des Brokers (TCP/Zeitüberschreitung)
    c_->stop();
    if (!c_->connect(host, port)) return false;
    uint8_t flags = 0x02;  // clean session
    size_t len = 10 + str(clientId);
    if (willTopic) {
      flags |= 0x04 | 0x20;  // will, will retain (QoS 0)
      len += str(willTopic) + str(willMsg);
    }
    if (user && *user) {
      flags |= 0x80;
      len += str(user);
      if (pass) {
        flags |= 0x40;
        len += str(pass);
      }
    }
    head(0x10, len);
    const uint8_t v[] = {0, 4, 'M', 'Q', 'T', 'T', 4, flags, 0, KEEPALIVE};
    c_->write(v, sizeof(v));
    put(clientId);
    if (willTopic) {
      put(willTopic);
      put(willMsg);
    }
    if (flags & 0x80) put(user);
    if (flags & 0x40) put(pass);
    // CONNACK abwarten (max. 3 s)
    uint32_t t0 = millis();
    while (c_->available() < 4) {
      if (millis() - t0 > 3000 || !c_->connected()) {
        c_->stop();
        return false;
      }
      delay(5);
    }
    uint8_t a[4];
    c_->read(a, 4);
    if (a[0] != 0x20 || a[3] != 0) {
      lastRc_ = a[3];
      c_->stop();
      return false;
    }
    lastRc_ = 0;
    up_ = true;
    lastIn_ = lastOut_ = millis();
    return true;
  }
  /** Antwortcode des Brokers beim letzten Fehlversuch (5 = nicht berechtigt). */
  uint8_t lastRc() const { return lastRc_; }
  /** Im Nachrichten-Callback: die Nachricht lag retained am Broker (kam beim Abonnieren). */
  bool lastRetained() const { return lastRetained_; }

  bool publish(const char* topic, const char* payload, bool retain = false) {
    if (!connected()) return false;
    size_t pl = strlen(payload);
    head(retain ? 0x31 : 0x30, str(topic) + pl);
    put(topic);
    size_t n = c_->write(reinterpret_cast<const uint8_t*>(payload), pl);
    lastOut_ = millis();
#if defined(SY_SLEEP_DIAG) && SY_SLEEP_DIAG
    diagPubs++;
#endif
    return n == pl;
  }
#if defined(SY_SLEEP_DIAG) && SY_SLEEP_DIAG
  uint32_t diagPubs = 0;  // Messhilfe sleepdiag.h: gesendete PUBLISH
#endif

  /** Nachricht in Stücken senden (z. B. Discovery-JSON, das nicht in den RAM passt):
   *  beginPublish → client()->write(…) genau len Bytes → endPublish. */
  bool beginPublish(const char* topic, size_t len, bool retain) {
    if (!connected()) return false;
    head(retain ? 0x31 : 0x30, str(topic) + len);
    put(topic);
#if defined(SY_SLEEP_DIAG) && SY_SLEEP_DIAG
    diagPubs++;
#endif
    return true;
  }
  Client* client() { return c_; }
  void endPublish() { lastOut_ = millis(); }

  bool subscribe(const char* topic) {
    if (!connected()) return false;
    head(0x82, 2 + str(topic) + 1);
    const uint8_t id[] = {0, ++pid_ ? pid_ : ++pid_};
    c_->write(id, 2);
    put(topic);
    c_->write((uint8_t)1);  // höchste gewünschte QoS
    lastOut_ = millis();
    return true;
  }

  bool unsubscribe(const char* topic) {
    if (!connected()) return false;
    head(0xA2, 2 + str(topic));
    const uint8_t id[] = {0, ++pid_ ? pid_ : ++pid_};
    c_->write(id, 2);
    put(topic);
    lastOut_ = millis();
    return true;
  }

  /** In jedem Durchlauf: Pakete lesen, Keepalive. */
  void loop() {
    if (!up_) return;
    if (!c_->connected()) {
      up_ = false;
      return;
    }
    uint32_t now = millis();
    // Ping, wenn lange nichts vom Broker kam – auch wenn wir selbst laufend senden (sonst
    // fehlt die Antwort, an der wir einen toten Broker erkennen)
    if ((now - lastOut_ > KEEPALIVE * 1000UL / 2 || now - lastIn_ > KEEPALIVE * 1000UL / 2) && now - lastPing_ > 10000UL) {
      const uint8_t ping[] = {0xC0, 0};
      c_->write(ping, 2);
      lastOut_ = lastPing_ = now;
    }
    if (now - lastIn_ > KEEPALIVE * 1500UL) {  // Broker antwortet nicht mehr
      c_->stop();
      up_ = false;
      return;
    }
    while (c_->available() >= 2) readPacket();
  }

  /** Vor dem Tiefschlaf: höchstens maxMs warten, bis der Broker alles bisher Gesendete hat (PINGREQ →
   *  PINGRESP; TCP liefert in Reihenfolge). Sonst schneidet das Abschalten des Funks die letzten Pakete ab
   *  (A20: letzte Logzeile fehlte etwa 1 von 8 Mal). Befehle, die dabei ankommen, werden normal ausgeführt und
   *  bestätigt (Callback + PUBACK). true = Antwort kam. */
  bool drain(uint32_t maxMs) {
    if (!connected()) return false;
    const uint8_t ping[] = {0xC0, 0};
    c_->write(ping, 2);
    lastOut_ = millis();
    uint32_t t0 = millis();
    pong_ = false;
    while (!pong_ && millis() - t0 < maxMs && c_->connected()) {
      if (c_->available() >= 2) readPacket();
      else delay(1);
    }
    return pong_;
  }

  void disconnect() {
    if (up_ && c_->connected()) {
      const uint8_t d[] = {0xE0, 0};
      c_->write(d, 2);
    }
    if (c_) c_->stop();
    up_ = false;
  }

private:
  static constexpr uint8_t KEEPALIVE = 30;
  static constexpr size_t BUF = 384;
  Client* c_ = nullptr;
  bool up_ = false, lastRetained_ = false, pong_ = false;
  uint8_t pid_ = 0;
  uint8_t lastRc_ = 0;
  uint32_t lastIn_ = 0, lastOut_ = 0, lastPing_ = 0;
  Handler handler_ = nullptr;
  void* ctx_ = nullptr;
  char buf_[BUF];

  static size_t str(const char* s) { return 2 + (s ? strlen(s) : 0); }
  void puback(const uint8_t pid[2]) {
    if (!up_ || !c_->connected()) return;  // Callback hat getrennt: Broker sendet beim nächsten Mal neu
    const uint8_t a[] = {0x40, 2, pid[0], pid[1]};
    c_->write(a, 4);
    lastOut_ = millis();
  }
  void head(uint8_t type, size_t len) {
    uint8_t h[5];
    size_t n = 0;
    h[n++] = type;
    do {
      uint8_t b = len % 128;
      len /= 128;
      if (len) b |= 0x80;
      h[n++] = b;
    } while (len && n < 5);
    c_->write(h, n);
  }
  void put(const char* s) {
    size_t l = s ? strlen(s) : 0;
    const uint8_t L[] = {(uint8_t)(l >> 8), (uint8_t)l};
    c_->write(L, 2);
    if (l) c_->write(reinterpret_cast<const uint8_t*>(s), l);
  }
  int readByte(uint32_t timeout = 1000) {
    uint32_t t0 = millis();
    while (!c_->available()) {
      if (millis() - t0 > timeout || !c_->connected()) return -1;
      delay(1);
    }
    return c_->read();
  }
  void readPacket() {
    int type = readByte();
    if (type < 0) return;
    size_t len = 0, mul = 1;
    for (int i = 0; i < 4; i++) {
      int b = readByte();
      if (b < 0) return;
      len += (b & 0x7f) * mul;
      mul *= 128;
      if (!(b & 0x80)) break;
    }
    lastIn_ = millis();
    if ((type & 0xF0) == 0x30) {  // PUBLISH
      int qos = (type >> 1) & 3;
      bool fits = len < BUF - 2;
      size_t tl = 0;
      uint8_t pid[2] = {0, 0};
      for (size_t k = 0; k < len; k++) {
        int b = readByte();
        if (b < 0) return;
        if (fits) buf_[k] = (char)b;
        // Topic-Länge und Paket-ID auch bei zu großen Nachrichten mitlesen (PUBACK trotzdem senden)
        if (k < 2) tl = (tl << 8) | (uint8_t)b;
        else if (qos && k == 2 + tl) pid[0] = (uint8_t)b;
        else if (qos && k == 3 + tl) pid[1] = (uint8_t)b;
      }
      size_t off = 2 + tl + (qos ? 2 : 0);
      if (fits && len >= 2 && off <= len) {
        buf_[len] = 0;
        // Topic nullterminieren: Payload verschieben
        memmove(buf_, buf_ + 2, tl);
        buf_[tl] = 0;
        const char* payload = buf_ + off;
        lastRetained_ = type & 1;
        if (handler_) handler_(buf_, payload, ctx_);
        lastRetained_ = false;
      }
      if (qos == 1 && off <= len) puback(pid);
    } else {
      if ((type & 0xF0) == 0xD0) pong_ = true;  // PINGRESP
      for (size_t k = 0; k < len; k++)
        if (readByte() < 0) return;  // CONNACK/SUBACK/PINGRESP: Inhalt egal
    }
  }
};

}  // namespace sy
