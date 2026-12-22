// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// A34: Hauptcontroller-Seite des Erweiterungsboards. Reines C++ – die UART kommt über Port,
// damit der Host-Test beide Seiten über eine simulierte Leitung verbinden kann.
//
// Ablauf: HELLO → INFO (Version + Fähigkeiten prüfen) → CONFIG (in Stücken) → RUN → Betrieb.
// Im Betrieb: immer nur eine Anfrage unterwegs; Antwort binnen REPLY_MS, sonst bis RETRIES Mal wiederholen,
// danach offline und neuer Handshake. PING_REQ alle PING_MS hält den Board-Watchdog ruhig; PONG trägt die Pegel
// aller Pins und heilt so verlorene EVT.
#include <string.h>
#include "extproto.h"

namespace sy {
namespace ext {

class Port {
public:
  virtual int read() = 0;  // -1 = nichts da
  virtual void write(const uint8_t* d, uint8_t n) = 0;
  virtual uint32_t ms() = 0;
};

class Main {
public:
  static constexpr uint8_t PINS = 72;
  static constexpr uint16_t REPLY_MS = 100;
  static constexpr uint8_t RETRIES = 3;
  static constexpr uint16_t HELLO_EVERY_MS = 1000;
  static constexpr uint16_t FAIL_RETRY_MS = 5000;  // nach Fehler: nur neu versuchen, wenn sich die Firmware ändert
  static constexpr uint8_t QUEUE = 8;

  enum Phase : uint8_t { P_OFF, P_HELLO, P_CONFIG, P_RUN, P_ONLINE };

  explicit Main(Port& p) : p_(p) {
    for (uint8_t i = 0; i < PINS; i++) {
      mode_[i] = M_OFF;
      temp_[i] = TEMP_ERR;
    }
  }

  /** Pin anmelden (vor dem ersten loop() oder danach – dann gilt er ab dem nächsten Handshake). */
  bool add(uint8_t pin, uint8_t mode, uint8_t a = 0, uint8_t b = 0) {
    if (pin >= PINS || mode == M_OFF || mode > M_LEDSTRIP) return false;
    mode_[pin] = mode;
    a_[pin] = a;
    b_[pin] = b;
    if (mode == M_OUT) want_[pin] = a & 1;
    if (mode == M_PWM) want_[pin] = a;
    return true;
  }

  void loop() {
    const uint32_t now = p_.ms();
    int c;
    while ((c = p_.read()) >= 0)
      if (parser_.feed((uint8_t)c, now)) onFrame();
    if (pendLen_) {
      if ((uint32_t)(now - sentAt_) < REPLY_MS) return;
      if (++tries_ < RETRIES) return resend();
      timeouts++;
      return offline();
    }
    switch (phase_) {
      case P_OFF:
        if (helloAt_ && (uint32_t)(now - helloAt_) < (failed_ ? FAIL_RETRY_MS : HELLO_EVERY_MS)) return;
        helloAt_ = now ? now : 1;
        phase_ = P_HELLO;
        return request(HELLO, nullptr, 0);
      case P_CONFIG: return sendConfig();
      case P_ONLINE:
        if (sendWrites() || sendQueued()) return;
        if ((uint32_t)(now - pingAt_) >= PING_MS) {
          pingAt_ = now;
          request(PING_REQ, nullptr, 0);
        }
        return;
      default: return;
    }
  }

  // --- Zustand ---
  bool online() const { return phase_ == P_ONLINE; }
  Phase phase() const { return phase_; }
  bool hasInfo() const { return hasInfo_; }
  const Info& info() const { return info_; }
  /** Fähigkeiten, die angemeldete Pins brauchen, die Firmware aber nicht hat. Dann setzt die Erweiterung gar keine Pins. */
  uint32_t missing() const { return missing_; }
  /** Firmware spricht eine neuere Protokollversion → Hauptcontroller (Sketchyard) aktualisieren. */
  bool protoTooNew() const { return protoBad_; }
  /** Keine Teil-Anlage: Funktion fehlt (missing) oder Board lehnt einen Pin ab (lastErr/lastErrPin) → nicht in Betrieb,
   *  alle Pins im sicheren Zustand. Neuer Versuch erst, wenn das Board eine andere INFO meldet (neue Firmware). */
  bool failed() const { return failed_; }
  /** Letzter NAK: Fehler + Pin (Log/Diagnose). */
  uint8_t lastErr = E_OK, lastErrPin = NO_PIN;
  uint16_t timeouts = 0, sessions = 0;
  /** Zählt bei jeder Änderung eines Eingangs-/Messwerts hoch (Expander fragt das ab). */
  uint16_t gen() const { return gen_; }
  bool active(uint8_t pin) const { return pin < PINS && on_[pin]; }

  // --- Werte vom Board ---
  bool level(uint8_t pin) const { return pin < PINS && lvl_[pin]; }
  /** Pegel des Eingangs schon einmal vom Board gemeldet (EVT/PONG)? Vorher ist level() nur ein Platzhalter. */
  bool seen(uint8_t pin) const { return pin < PINS && seen_[pin]; }
  /** Angemeldeter Modus (M_OFF = keiner). */
  uint8_t mode(uint8_t pin) const { return pin < PINS ? mode_[pin] : (uint8_t)M_OFF; }
  uint16_t value(uint8_t pin) const { return pin < PINS ? val_[pin] : 0; }
  int16_t temp(uint8_t pin) const { return pin < PINS ? temp_[pin] : TEMP_ERR; }
  int32_t stepPos(uint8_t pin) const { return pin < PINS ? pos_[pin] : 0; }
  bool stepBusy(uint8_t pin) const { return pin < PINS && busy_[pin]; }

  // --- Befehle (laufen offline auf; gesendet wird online) ---
  /** OUT 0/1 oder PWM 0..255; der jüngste Wert gewinnt, nach einem neuen Handshake geht er als Startwert mit. */
  void write(uint8_t pin, uint8_t v) {
    if (pin >= PINS) return;
    want_[pin] = v;
    dirty_[pin >> 3] |= (uint8_t)(1 << (pin & 7));
  }
  uint8_t wanted(uint8_t pin) const { return pin < PINS ? want_[pin] : 0; }
  bool servo(uint8_t pin, uint8_t deg) {
    uint8_t d[2] = {pin, deg};
    return enqueue(SERVO, d, 2, 1);
  }
  bool step(uint8_t pin, int32_t target, uint16_t v, uint16_t a) {
    uint8_t d[9] = {pin};
    put32(d + 1, (uint32_t)target);
    put16(d + 5, v);
    put16(d + 7, a);
    if (!enqueue(STEP, d, 9, 1)) return false;
    if (pin < PINS) busy_[pin] = true;
    return true;
  }
  bool led(uint8_t pin, uint8_t start, uint8_t count, uint8_t r, uint8_t g, uint8_t b) {
    uint8_t d[6] = {pin, start, count, r, g, b};
    return enqueue(LED, d, 6, 3);
  }

private:
  struct Q {
    uint8_t cmd, n, d[9];
  };

  void request(uint8_t cmd, const uint8_t* d, uint8_t n) {
    pendCmd_ = cmd;
    pendSeq_ = ++seq_;
    pendLen_ = encode(pend_, pendSeq_, cmd, d, n);
    tries_ = 0;
    resend();
  }
  void resend() {
    sentAt_ = p_.ms();
    p_.write(pend_, pendLen_);
  }
  void done() { pendLen_ = 0; }

  void offline() {
    done();
    if (phase_ == P_ONLINE) helloAt_ = 0;  // Verbindung war da → sofort neu versuchen
    phase_ = P_OFF;
    parser_.reset();
    for (uint8_t i = 0; i < PINS; i++) busy_[i] = false;
  }

  /** Gleicher Befehl für denselben Pin (bzw. LED-Bereich) ersetzt den alten in der Warteschlange. */
  bool enqueue(uint8_t cmd, const uint8_t* d, uint8_t n, uint8_t key) {
    if (d[0] >= PINS) return false;
    for (uint8_t i = 0; i < qn_; i++) {
      Q& q = q_[(qh_ + i) % QUEUE];
      bool same = q.cmd == cmd;
      for (uint8_t k = 0; same && k < key; k++) same = q.d[k] == d[k];
      if (same) {
        for (uint8_t k = 0; k < n; k++) q.d[k] = d[k];
        return true;
      }
    }
    if (qn_ == QUEUE) return false;
    Q& q = q_[(qh_ + qn_++) % QUEUE];
    q.cmd = cmd;
    q.n = n;
    for (uint8_t k = 0; k < n; k++) q.d[k] = d[k];
    return true;
  }

  bool sendWrites() {
    uint8_t d[MAX_PAY], n = 0;
    for (uint8_t p = 0; p < PINS && n + 2 <= MAX_PAY; p++) {
      if (!(dirty_[p >> 3] >> (p & 7) & 1)) continue;
      dirty_[p >> 3] &= (uint8_t) ~(1 << (p & 7));
      if (!on_[p] || (mode_[p] != M_OUT && mode_[p] != M_PWM)) continue;
      d[n++] = p;
      d[n++] = mode_[p] == M_OUT ? (want_[p] ? 1 : 0) : want_[p];
    }
    if (!n) return false;
    request(WRITE, d, n);
    return true;
  }

  bool sendQueued() {
    while (qn_) {
      Q& q = q_[qh_];
      qh_ = (uint8_t)((qh_ + 1) % QUEUE);
      qn_--;
      if (!on_[q.d[0]]) continue;  // Pin nicht aktiv (z. B. Funktion fehlt) → verwerfen
      request(q.cmd, q.d, q.n);
      return true;
    }
    return false;
  }

  /** Aktive Pins nach INFO bestimmen: Pin existiert und Funktion ist da. */
  void plan() {
    missing_ = 0;
    for (uint8_t p = 0; p < PINS; p++) {
      on_[p] = false;
      if (mode_[p] == M_OFF) continue;
      const uint32_t need = featureOf(mode_[p]) & ~(uint32_t)F_EVT;
      if ((info_.features & need) != need) {
        missing_ |= need & ~info_.features;
        continue;
      }
      if (p >= info_.pins) continue;
      on_[p] = true;
    }
    cfgPin_ = 0;
  }

  void sendConfig() {
    uint8_t d[MAX_PAY], n = 0, p = cfgPin_;
    for (; p < PINS && n + CFG_ENTRY <= MAX_PAY; p++) {
      if (!on_[p]) continue;
      uint8_t a = a_[p];
      if (mode_[p] == M_OUT) a = (uint8_t)((a & ~1u) | (want_[p] ? 1 : 0));  // Startpegel = gewünschter Pegel
      if (mode_[p] == M_PWM) a = want_[p];
      d[n++] = p;
      d[n++] = mode_[p];
      d[n++] = a;
      d[n++] = b_[p];
    }
    cfgNext_ = p;
    if (!n) {
      phase_ = P_RUN;
      return request(RUN, nullptr, 0);
    }
    request(CONFIG, d, n);
  }

  void onFrame() {
    const uint8_t* d = parser_.pay;
    const uint8_t n = parser_.len;
    switch (parser_.cmd) {  // Pushes – unabhängig von der Anfrage
      case EVT:
        if (n == 2 && d[0] < PINS) setLvl(d[0], d[1] != 0);
        return;
      case VAL:
        if (n == 3 && d[0] < PINS) {
          const uint16_t v = get16(d + 1);
          if (val_[d[0]] != v) gen_++;
          val_[d[0]] = v;
        }
        break;  // kann auch Antwort auf READ sein
      case TEMP:
        if (n == 3 && d[0] < PINS) {
          temp_[d[0]] = (int16_t)get16(d + 1);
          gen_++;
        }
        return;
      case STEPDONE:
        if (n == 5 && d[0] < PINS) {
          pos_[d[0]] = (int32_t)get32(d + 1);
          busy_[d[0]] = false;
          gen_++;
        }
        return;
      default: break;
    }
    if (!pendLen_ || parser_.seq != pendSeq_) return;  // alte Antwort (nach Wiederholung)
    const uint8_t cmd = parser_.cmd;
    if (cmd == NAK && n == 2) {
      lastErr = d[0];
      lastErrPin = d[1];
    }
    switch (pendCmd_) {
      case HELLO:
        if (cmd != INFO || !info_.read(d, n)) return;
        done();
        hasInfo_ = true;
        if (info_.proto > PROTO) {
          protoBad_ = true;
          phase_ = P_OFF;
          return;
        }
        protoBad_ = false;
        if (failed_ && memcmp(failInfo_, d, Info::SIZE) == 0) {  // gleiche Firmware → gleicher Fehler
          phase_ = P_OFF;
          return;
        }
        failed_ = false;
        plan();
        if (missing_) return fail(d, false);
        phase_ = P_CONFIG;
        return;
      case CONFIG:
        done();
        if (cmd == ACK) {
          cfgPin_ = cfgNext_;
          return;
        }
        // Board lehnt einen Pin ab → keine Teil-Anlage: sicheren Zustand verlangen, nicht in Betrieb
        if (cmd == NAK) {
          uint8_t ib[Info::SIZE];
          info_.write(ib);
          return fail(ib, true);
        }
        return offline();
      case RUN:
        done();
        if (cmd != ACK) return offline();
        phase_ = P_ONLINE;
        sessions++;
        pingAt_ = p_.ms();
        return;
      case PING_REQ:
        if (cmd != PONG || n < 1) return;
        done();
        if (d[0] != S_RUN) return offline();  // Board neu gestartet oder Watchdog → neuer Handshake
        for (uint8_t p = 0; p < PINS && (1u + (p >> 3)) < n; p++)
          if (on_[p] && mode_[p] == M_IN) setLvl(p, (d[1 + (p >> 3)] >> (p & 7)) & 1);
        return;
      default:
        if (cmd == ACK || cmd == NAK || (cmd == VAL && pendCmd_ == READ)) done();  // VAL-Push mit gleicher seq ist keine Antwort
        if (cmd == NAK && n == 2 && d[0] == E_STATE) offline();
        return;
    }
  }

  void fail(const uint8_t* info, bool safe) {
    failed_ = true;
    memcpy(failInfo_, info, Info::SIZE);
    for (uint8_t i = 0; i < PINS; i++) on_[i] = false;
    phase_ = P_OFF;
    helloAt_ = p_.ms() ? p_.ms() : 1;
    if (safe) request(SAFE, nullptr, 0);  // schon gesetzte Pins sofort sicher, nicht erst nach dem Watchdog
  }

  void setLvl(uint8_t p, bool v) {
    seen_[p] = true;
    if (lvl_[p] == v) return;
    lvl_[p] = v;
    gen_++;
  }

  Port& p_;
  Parser parser_;
  Info info_;
  Phase phase_ = P_OFF;
  bool hasInfo_ = false, protoBad_ = false;
  uint32_t missing_ = 0;
  uint8_t mode_[PINS], a_[PINS] = {}, b_[PINS] = {};
  bool on_[PINS] = {}, lvl_[PINS] = {}, seen_[PINS] = {}, busy_[PINS] = {}, failed_ = false;
  uint8_t failInfo_[Info::SIZE] = {};
  uint8_t want_[PINS] = {}, dirty_[(PINS + 7) / 8] = {};
  uint16_t val_[PINS] = {};
  int16_t temp_[PINS];
  int32_t pos_[PINS] = {};
  uint8_t cfgPin_ = 0, cfgNext_ = 0;
  uint8_t pend_[FRAME_MAX], pendLen_ = 0, pendCmd_ = 0, pendSeq_ = 0, seq_ = 0, tries_ = 0;
  uint32_t sentAt_ = 0, helloAt_ = 0, pingAt_ = 0;
  uint16_t gen_ = 0;
  Q q_[QUEUE];
  uint8_t qh_ = 0, qn_ = 0;
};

}  // namespace ext
}  // namespace sy
