// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// HLK-LD2410/LD2410B/LD2410C (24-GHz-Präsenzradar, UART 256000 8N1) – Protokollkern ohne Arduino-Abhängigkeit
// (Host-Test test/ld2410_test.cpp). Eigene Umsetzung nach der seriellen Protokollbeschreibung des Moduls,
// keine Bibliothek.
//
// Datenrahmen (Modul sendet ca. 10× je Sekunde):
//   F4 F3 F2 F1  LEN_L LEN_H  TYP AA  ZUSTAND  BEW_L BEW_H  BEW_E  RUH_L RUH_H  RUH_E  ERK_L ERK_H  [Tore …]  55 00  F8 F7 F6 F5
//   TYP 02 = Grunddaten (LEN 13), 01 = Engineering-Modus (gleicher Anfang, danach Energie je Tor).
//   ZUSTAND 0 keiner, 1 bewegt, 2 ruhend, 3 beides; Entfernungen in cm, Energie 0–100.
// Befehle/Antworten:
//   FD FC FB FA  LEN_L LEN_H  CMD_L CMD_H  [Wert …]  04 03 02 01
//   Antwort: CMD | 0x0100, danach Status 2 Byte (0 = ok) und Daten.
//   00FF Konfig an (Wert 0001), 00FE Konfig aus, 0060 max. Tor + Haltezeit, 0061 Parameter lesen.
//   Im Konfig-Modus schickt das Modul keine Daten; es speichert Einstellungen selbst.
#include <stdint.h>
#include <stddef.h>

namespace sy {

namespace ld {
enum Cmd : uint16_t {
  CFG_ON = 0x00FF,
  CFG_OFF = 0x00FE,
  SET_GATE_HOLD = 0x0060,
  READ_PARAMS = 0x0061,
};
/** Zustand im Datenrahmen */
enum State : uint8_t { NONE = 0, MOVING = 1, STILL = 2, BOTH = 3 };
/** Längster Rahmen, den wir annehmen (Engineering-Daten: 35 Byte Nutzdaten + 10). */
constexpr uint8_t MAX = 64;
/** Tore: 0,75 m je Tor; max. Tor 2–8 */
constexpr uint8_t GATE_MIN = 2, GATE_MAX = 8;
}  // namespace ld

/** Befehlsrahmen bauen. value/len: Wert-Bytes (Little Endian wie im Rahmen). Rückgabe: Länge. */
inline size_t ldCmdFrame(uint8_t* f, uint16_t cmd, const uint8_t* value = nullptr, uint8_t len = 0) {
  static const uint8_t H[4] = {0xFD, 0xFC, 0xFB, 0xFA}, T[4] = {0x04, 0x03, 0x02, 0x01};
  size_t n = 0;
  for (uint8_t b : H) f[n++] = b;
  uint16_t l = (uint16_t)(2 + len);
  f[n++] = (uint8_t)l;
  f[n++] = (uint8_t)(l >> 8);
  f[n++] = (uint8_t)cmd;
  f[n++] = (uint8_t)(cmd >> 8);
  for (uint8_t i = 0; i < len; i++) f[n++] = value[i];
  for (uint8_t b : T) f[n++] = b;
  return n;
}

/** Wert für 0060: max. Tor bewegt = ruhend = gate, Haltezeit holdS (s). 18 Byte. */
inline void ldGateHoldValue(uint8_t* v, uint8_t gate, uint16_t holdS) {
  const uint32_t w[3] = {gate, gate, holdS};
  for (uint8_t i = 0; i < 3; i++) {
    uint8_t* p = v + i * 6;
    p[0] = i;  // Parameterwort 0000/0001/0002
    p[1] = 0;
    for (uint8_t k = 0; k < 4; k++) p[2 + k] = (uint8_t)(w[i] >> (8 * k));
  }
}

/** Messwerte aus einem Datenrahmen */
struct LdTarget {
  uint8_t state = ld::NONE;
  uint16_t movingCm = 0, stillCm = 0, detectCm = 0;
  uint8_t movingEnergy = 0, stillEnergy = 0;
};

/** Empfang: Byte für Byte füttern. Rückgabe DATA = neuer Messwert (target()), ACK = Antwort auf einen Befehl
 *  (ackCmd()/ackStatus()/ackData()), NOTHING sonst. Beide Rahmenarten kommen auf derselben Leitung. */
class LdParser {
public:
  enum Got : uint8_t { NOTHING, DATA, ACK };
  Got feed(uint8_t b) {
    if (n_ < 4) {
      // Kopf suchen: F4 F3 F2 F1 (Daten) oder FD FC FB FA (Antwort)
      static const uint8_t HD[4] = {0xF4, 0xF3, 0xF2, 0xF1}, HA[4] = {0xFD, 0xFC, 0xFB, 0xFA};
      if (n_ == 0) {
        if (b == HD[0]) kind_ = DATA;
        else if (b == HA[0]) kind_ = ACK;
        else {
          junk_++;
          return NOTHING;
        }
        buf_[n_++] = b;
        return NOTHING;
      }
      const uint8_t* h = kind_ == DATA ? HD : HA;
      if (b != h[n_]) return restart(b);
      buf_[n_++] = b;
      return NOTHING;
    }
    buf_[n_++] = b;
    if (n_ == 6) {
      len_ = (uint16_t)(buf_[4] | buf_[5] << 8);
      if (len_ < 2 || len_ + 10u > ld::MAX) {
        bad_++;
        n_ = 0;
        return NOTHING;
      }
    }
    if (n_ < 6 || n_ < len_ + 10u) return NOTHING;
    // komplett: Ende prüfen
    static const uint8_t TD[4] = {0xF8, 0xF7, 0xF6, 0xF5}, TA[4] = {0x04, 0x03, 0x02, 0x01};
    const uint8_t* t = kind_ == DATA ? TD : TA;
    const uint8_t* e = buf_ + 6 + len_;
    n_ = 0;
    for (uint8_t i = 0; i < 4; i++)
      if (e[i] != t[i]) {
        bad_++;
        return NOTHING;
      }
    const uint8_t* d = buf_ + 6;
    if (kind_ == DATA) {
      // TYP 01/02, AA, … , 55 00 am Ende der Nutzdaten
      if (len_ < 13 || (d[0] != 0x01 && d[0] != 0x02) || d[1] != 0xAA || d[len_ - 2] != 0x55) {
        bad_++;
        return NOTHING;
      }
      t_.state = d[2] & 3;
      t_.movingCm = (uint16_t)(d[3] | d[4] << 8);
      t_.movingEnergy = d[5];
      t_.stillCm = (uint16_t)(d[6] | d[7] << 8);
      t_.stillEnergy = d[8];
      t_.detectCm = (uint16_t)(d[9] | d[10] << 8);
      frames_++;
      return DATA;
    }
    if (len_ < 4 || !(d[1] & 0x01)) {  // Antwort: Befehlswort mit gesetztem Bit 8
      bad_++;
      return NOTHING;
    }
    ackCmd_ = (uint16_t)((d[0] | d[1] << 8) & ~0x0100);
    ackStatus_ = (uint16_t)(d[2] | d[3] << 8);
    ackData_ = d + 4;
    ackLen_ = (uint8_t)(len_ - 4);
    acks_++;
    return ACK;
  }
  const LdTarget& target() const { return t_; }
  uint16_t ackCmd() const { return ackCmd_; }
  uint16_t ackStatus() const { return ackStatus_; }
  /** Daten nach dem Status (gültig bis zum nächsten feed()). */
  const uint8_t* ackData() const { return ackData_; }
  uint8_t ackLen() const { return ackLen_; }
  uint32_t frames() const { return frames_; }
  uint32_t acks() const { return acks_; }
  uint32_t bad() const { return bad_; }
  uint32_t junk() const { return junk_; }

private:
  uint8_t buf_[ld::MAX];
  uint8_t n_ = 0, kind_ = NOTHING, ackLen_ = 0;
  uint16_t len_ = 0, ackCmd_ = 0, ackStatus_ = 0;
  const uint8_t* ackData_ = nullptr;
  LdTarget t_;
  uint32_t frames_ = 0, acks_ = 0, bad_ = 0, junk_ = 0;

  /** Falsches Byte im Kopf: verwerfen; ist es selbst ein Kopfanfang, damit weiter. */
  Got restart(uint8_t b) {
    junk_ += n_;
    n_ = 0;
    return feed(b);
  }
};

/**
 * Ablauf ohne Hardware: Messwerte übernehmen, Einstellungen per Konfig-Folge schreiben/lesen
 * (Konfig an → Befehl → Konfig aus, jeder Schritt wartet auf die Antwort, sonst nach ACK_MS einmal wiederholen,
 * dann aufgeben). Die Arduino-Klasse (SketchyardLD2410.h) liefert Zeit und Bytes.
 *
 * Wunschwerte (set/setGate/setHold) liegen getrennt von den Werten im Radar (gate/hold): Lesen überschreibt sie
 * nie, ein set() während einer Folge wird danach geschrieben. gate/hold/known ändern sich nur nach bestätigtem
 * Lesen oder Schreiben. 0060 schreibt beide Werte – fehlt einer und ist der Stand des Radars noch unbekannt, wird
 * zuerst gelesen (sonst landete das Standard-Tor 8 im Radar).
 * Bleiben im Leerlauf DATA_MS lang die Daten aus (z. B. beide „Konfig aus“ verloren, Neustart mitten in einer
 * Folge), schickt der Kern „Konfig aus“ erneut – RESCUE_MAX-mal im Abstand DATA_MS,
 * danach alle RESCUE_SLOW_MS, bis wieder Daten kommen (z. B. nach einer losen TX-Leitung).
 */
class LdCore {
public:
  /** Ohne Datenrahmen so lange: „keine Daten“ (Modul fehlt, TX/RX vertauscht, Baud). */
  static constexpr uint32_t DATA_MS = 3000;
  /** Warten auf eine Antwort, dann wiederholen (einmal), dann aufgeben. */
  static constexpr uint32_t ACK_MS = 300;
  /** Erste Parameter-Abfrage nach dem Start (Modul braucht nach dem Einschalten etwas). */
  static constexpr uint32_t READ_AFTER_MS = 1500;
  /** „Konfig aus“ bei ausbleibenden Daten höchstens so oft je Ausfall. */
  static constexpr uint8_t RESCUE_MAX = 5;
  /** Danach weiter „Konfig aus“ in diesem Abstand (12 Byte, unschädlich), bis wieder Daten kommen. */
  static constexpr uint32_t RESCUE_SLOW_MS = 60000;

  void start(uint32_t now) {
    startAt_ = now;
    dataAt_ = rescueAt_ = 0;
    rescues_ = 0;
    step_ = IDLE;
    wantRead_ = true;
    wantSet_ = false;
    wMask_ = 0;
    t_ = LdTarget();
  }
  /** Max. Tor (2–8) und Haltezeit (s) ins Modul schreiben. */
  void set(uint8_t gate, uint16_t holdS) {
    setGate(gate);
    setHold(holdS);
  }
  /** Nur das max. Tor (2–8); die Haltezeit bleibt wie im Radar. */
  void setGate(uint8_t gate) {
    if (gate < ld::GATE_MIN) gate = ld::GATE_MIN;
    if (gate > ld::GATE_MAX) gate = ld::GATE_MAX;
    wGate_ = gate;
    wMask_ |= W_GATE;
    wantSet_ = true;
  }
  /** Nur die Haltezeit (s); das Tor bleibt wie im Radar. */
  void setHold(uint16_t holdS) {
    wHold_ = holdS;
    wMask_ |= W_HOLD;
    wantSet_ = true;
  }
  /** Einstellungen erneut aus dem Modul lesen. */
  void read() { wantRead_ = true; }

  /** Antwort oder Datenrahmen aus dem Parser. */
  void onData(const LdTarget& t, uint32_t now) {
    t_ = t;
    dataAt_ = now ? now : 1;
    rescues_ = 0;  // Daten wieder da: Ausfall vorbei
    rescueAt_ = 0;
  }
  void onAck(uint16_t cmd, uint16_t status, const uint8_t* d, uint8_t len, uint32_t now) {
    (void)now;
    if (step_ == IDLE || cmd != cmdOf(step_)) return;  // fremde/verspätete Antwort
    if (status != 0) {
      failed_++;
      sentAt_ = 0;
      tries_ = 0;
      if (step_ == CFG_OFF) finish();
      else step_ = CFG_OFF;  // Konfig-Modus immer verlassen
      return;
    }
    if (cmd == ld::READ_PARAMS && len >= 4 && d[0] == 0xAA) {
      // AA, N, max. Tor bewegt, max. Tor ruhend, 9+9 Empfindlichkeiten, Haltezeit (2 Byte)
      gate_ = d[2];
      if (len >= 4 + 18 + 2) hold_ = (uint16_t)(d[22] | d[23] << 8);
      known_ = true;
      readOk_++;
    }
    if (cmd == ld::SET_GATE_HOLD) {
      // erst jetzt gilt der Wert (bestätigt)
      gate_ = sGate_;
      hold_ = sHold_;
      known_ = true;
      setOk_++;
    }
    next();
  }
  /** Zeitpunkt prüfen; write(frame, len) sendet. true = gesendet. */
  template <class Write>
  bool tick(uint32_t now, Write write) {
    uint8_t f[ld::MAX], v[18];
    if (step_ == IDLE) {
      const bool ready = now - startAt_ >= READ_AFTER_MS;
      if (wantSet_ && (wMask_ == (W_GATE | W_HOLD) || known_)) {
        // Werte festhalten: ein set() während der Folge kommt danach dran
        sGate_ = (wMask_ & W_GATE) ? wGate_ : gate_;
        sHold_ = (wMask_ & W_HOLD) ? wHold_ : hold_;
        wantSet_ = false;
        wMask_ = 0;
        op_ = SET;
      } else if ((wantRead_ || wantSet_) && ready) {
        // Lesen; auch vor einem halben set() ohne bekannten Stand
        wantRead_ = false;
        op_ = READ;
      } else {
        // Leerlauf ohne Daten: Radar hängt vielleicht im Konfig-Modus → „Konfig aus“ (begrenzt)
        const uint32_t ref = dataAt_ ? dataAt_ : startAt_;
        const uint32_t gap = rescues_ >= RESCUE_MAX ? RESCUE_SLOW_MS : DATA_MS;  // erst schnell, dann langsam, nie aufgeben
        if (now - ref < DATA_MS || (rescueAt_ && now - rescueAt_ < gap)) return false;
        if (rescues_ < 255) rescues_++;
        rescueSent_++;
        rescueAt_ = now ? now : 1;
        write(f, ldCmdFrame(f, ld::CFG_OFF));
        return true;
      }
      step_ = CFG_ON;
      tries_ = 0;
      sentAt_ = 0;
    }
    if (sentAt_ && now - sentAt_ < ACK_MS) return false;
    if (sentAt_ && ++tries_ > 1) {
      // keine Antwort: aufgeben (Konfig aus trotzdem einmal versuchen)
      timeouts_++;
      if (step_ == CFG_OFF) {
        finish();
        return false;
      }
      step_ = CFG_OFF;
      tries_ = 0;
    }
    size_t n;
    if (step_ == CFG_ON) {
      v[0] = 1;
      v[1] = 0;
      n = ldCmdFrame(f, ld::CFG_ON, v, 2);
    } else if (step_ == CMD && op_ == SET) {
      ldGateHoldValue(v, sGate_, sHold_);
      n = ldCmdFrame(f, ld::SET_GATE_HOLD, v, 18);
    } else if (step_ == CMD) n = ldCmdFrame(f, ld::READ_PARAMS);
    else n = ldCmdFrame(f, ld::CFG_OFF);
    sentAt_ = now ? now : 1;  // vor write(): eine sofortige Antwort setzt den nächsten Schritt
    write(f, n);
    return true;
  }

  const LdTarget& target() const { return t_; }
  /** Datenrahmen in den letzten DATA_MS (Antworten zählen nicht: ein im Konfig-Modus hängendes Radar antwortet,
   *  liefert aber keine Messwerte). */
  bool alive(uint32_t now) const { return dataAt_ && now - dataAt_ < DATA_MS; }
  /** Seit dem Start nie Daten, und DATA_MS ist um. */
  bool noData(uint32_t now) const { return !dataAt_ && now - startAt_ >= DATA_MS; }
  /** Daten kamen schon, bleiben aber seit DATA_MS aus. */
  bool stalled(uint32_t now) const { return dataAt_ && now - dataAt_ >= DATA_MS; }
  /** Konfig-Folge läuft (Modul schickt dann keine Daten). */
  bool busy() const { return step_ != IDLE || wantSet_; }
  /** Einstellungen bekannt (gelesen oder bestätigt geschrieben). */
  bool known() const { return known_; }
  /** Werte im Radar (nach Lesen oder bestätigtem Schreiben). */
  uint8_t gate() const { return gate_; }
  uint16_t hold() const { return hold_; }
  uint32_t readOk() const { return readOk_; }
  uint32_t setOk() const { return setOk_; }
  /** Keine Antwort (nach Wiederholung). */
  uint32_t timeouts() const { return timeouts_; }
  /** Radar hat einen Befehl abgelehnt (Status ≠ 0). */
  uint32_t failed() const { return failed_; }
  /** Halbes set() verworfen: Stand des Radars ließ sich nicht lesen. */
  uint32_t dropped() const { return dropped_; }
  /** „Konfig aus“ wegen ausbleibender Daten gesendet (gesamt). */
  uint32_t rescues() const { return rescueSent_; }
  /** Schnelle Versuche dieses Ausfalls verbraucht: nur noch alle RESCUE_SLOW_MS. */
  bool rescueSlow() const { return rescues_ >= RESCUE_MAX; }

private:
  enum Step : uint8_t { IDLE, CFG_ON, CMD, CFG_OFF };
  enum Op : uint8_t { READ, SET };
  enum : uint8_t { W_GATE = 1, W_HOLD = 2 };
  LdTarget t_;
  uint32_t startAt_ = 0, dataAt_ = 0, sentAt_ = 0, rescueAt_ = 0;
  uint32_t readOk_ = 0, setOk_ = 0, timeouts_ = 0, failed_ = 0, dropped_ = 0, rescueSent_ = 0;
  uint16_t hold_ = 5, wHold_ = 5, sHold_ = 5;
  uint8_t gate_ = ld::GATE_MAX, wGate_ = ld::GATE_MAX, sGate_ = ld::GATE_MAX, tries_ = 0, rescues_ = 0, wMask_ = 0;
  Step step_ = IDLE;
  Op op_ = READ;
  bool wantRead_ = false, wantSet_ = false, known_ = false;

  uint16_t cmdOf(Step s) const { return s == CFG_ON ? ld::CFG_ON : s == CFG_OFF ? ld::CFG_OFF : op_ == SET ? ld::SET_GATE_HOLD : ld::READ_PARAMS; }
  void next() {
    if (step_ == CFG_OFF) {
      finish();
      return;
    }
    step_ = step_ == CFG_ON ? CMD : CFG_OFF;
    sentAt_ = 0;
    tries_ = 0;
  }
  /** Folge zu Ende. Ein halbes set() ohne bekannten Stand: Lesen ging nicht → verwerfen statt raten. */
  void finish() {
    step_ = IDLE;
    sentAt_ = 0;
    tries_ = 0;
    if (op_ == READ && wantSet_ && !known_ && wMask_ != (W_GATE | W_HOLD)) {
      wantSet_ = false;
      wMask_ = 0;
      dropped_++;
    }
  }
};
}  // namespace sy
