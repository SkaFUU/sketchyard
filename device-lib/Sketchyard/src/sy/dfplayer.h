// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// DFPlayer Mini (MP3-Modul, UART 9600 8N1) – Protokollkern ohne Arduino-Abhängigkeit
// (Host-Test test/dfplayer_test.cpp). Eigene Umsetzung nach der Protokollbeschreibung des Moduls,
// keine Bibliothek.
//
// Rahmen, 10 Byte: 7E FF 06 CMD ACK P_H P_L CK_H CK_L EF
//   Prüfsumme = -(FF + 06 + CMD + ACK + P_H + P_L) als 16 Bit.
// Manche Klone senden ohne Prüfsumme (8 Byte: 7E FF 06 CMD ACK P_H P_L EF) – der Parser nimmt beide.
// Antworten des Moduls (ohne Anfrage):
//   3D Track fertig (P = Nummer), 3A Karte eingesteckt, 3B Karte entfernt, 3F Start fertig (P = Medien),
//   40 Fehler (P = Code), 41 Quittung (nur mit ACK = 1).
// Antwort auf eine Abfrage: 48 Anzahl Dateien auf der SD-Karte (P = Anzahl).
#include <stdint.h>
#include <stddef.h>

namespace sy {

namespace df {
/** Befehle an das Modul */
enum Cmd : uint8_t {
  NEXT = 0x01,
  PREV = 0x02,
  PLAY = 0x03,        // P = Track 1–2999 (Reihenfolge auf der Karte bzw. /mp3/0001.mp3)
  VOLUME = 0x06,      // P = 0–30
  EQ = 0x07,          // P = 0 normal, 1 pop, 2 rock, 3 jazz, 4 classic, 5 bass
  SOURCE = 0x09,      // P = 2 = SD-Karte
  RESET = 0x0C,
  RESUME = 0x0D,
  PAUSE = 0x0E,
  PLAY_FOLDER = 0x0F, // P_H = Ordner 01–99, P_L = Datei 001–255 (/01/001.mp3)
  STOP = 0x16,
  QUERY_FILES = 0x48, // Abfrage: Anzahl Dateien auf der SD-Karte (Antwort 48)
};
/** Meldungen des Moduls */
enum Reply : uint8_t {
  CARD_IN = 0x3A,
  CARD_OUT = 0x3B,
  DONE = 0x3D,
  READY = 0x3F,
  ERROR = 0x40,
  ACK = 0x41,
  FILES = 0x48,
};
constexpr uint8_t LEN = 10;
}  // namespace df

/** Prüfsumme über Byte 1–6 eines Rahmens. */
inline uint16_t dfChecksum(const uint8_t* f) {
  uint16_t s = 0;
  for (uint8_t i = 1; i < 7; i++) s += f[i];
  return (uint16_t)(0 - s);
}

/** Rahmen bauen (10 Byte mit Prüfsumme). ack: Modul soll mit 41 quittieren. */
inline void dfFrame(uint8_t* f, uint8_t cmd, uint16_t param, bool ack = false) {
  f[0] = 0x7E;
  f[1] = 0xFF;
  f[2] = 0x06;
  f[3] = cmd;
  f[4] = ack ? 1 : 0;
  f[5] = (uint8_t)(param >> 8);
  f[6] = (uint8_t)param;
  uint16_t c = dfChecksum(f);
  f[7] = (uint8_t)(c >> 8);
  f[8] = (uint8_t)c;
  f[9] = 0xEF;
}

/** Empfang: Byte für Byte füttern; true = ein gültiger Rahmen ist da (cmd()/param()). */
class DfParser {
public:
  bool feed(uint8_t b) {
    if (n_ == 0 && b != 0x7E) {
      junk_++;
      return false;
    }
    buf_[n_++] = b;
    if (n_ == 2 && b != 0xFF) return resync();
    if (n_ == 3 && b != 0x06) return resync();
    // 8-Byte-Form ohne Prüfsumme (Klone)
    if (n_ == 8 && b == 0xEF) return take();
    if (n_ == df::LEN) {
      if (b != 0xEF) return resync();
      uint16_t c = (uint16_t)(buf_[7] << 8 | buf_[8]);
      if (c != dfChecksum(buf_)) {
        bad_++;
        n_ = 0;
        return false;
      }
      return take();
    }
    return false;
  }
  uint8_t cmd() const { return cmd_; }
  uint16_t param() const { return param_; }
  /** Gültige Rahmen, Prüfsummenfehler, verworfene Bytes (Diagnose). */
  uint32_t frames() const { return frames_; }
  uint32_t badSums() const { return bad_; }
  uint32_t junk() const { return junk_; }

private:
  uint8_t buf_[df::LEN];
  uint8_t n_ = 0, cmd_ = 0;
  uint16_t param_ = 0;
  uint32_t frames_ = 0, bad_ = 0, junk_ = 0;

  bool take() {
    cmd_ = buf_[3];
    param_ = (uint16_t)(buf_[5] << 8 | buf_[6]);
    frames_++;
    n_ = 0;
    return true;
  }
  /** Falsches Byte: neu anfangen; ist es selbst ein Rahmenanfang, gleich damit. */
  bool resync() {
    uint8_t b = buf_[n_ - 1];
    junk_ += n_ - 1;
    n_ = 0;
    if (b == 0x7E) buf_[n_++] = b;
    else junk_++;
    return false;
  }
};

/** Warteschlange für Befehle (Ring, N Einträge). Gleicher Befehl hinten ersetzt den Parameter
 *  (Lautstärke-Schieber schickt viele Werte – nur der letzte zählt). */
template <uint8_t N = 4>
class DfQueue {
public:
  struct Item {
    uint8_t cmd;
    uint16_t param;
  };
  /** false = voll (Befehl verworfen). */
  bool push(uint8_t cmd, uint16_t param) {
    if (n_ && last().cmd == cmd && (cmd == df::VOLUME || cmd == df::EQ)) {
      last().param = param;
      return true;
    }
    if (n_ >= N) {
      lost_++;
      return false;
    }
    q_[(h_ + n_) % N] = {cmd, param};
    n_++;
    return true;
  }
  bool empty() const { return n_ == 0; }
  uint8_t size() const { return n_; }
  Item pop() {
    Item i = q_[h_];
    h_ = (uint8_t)((h_ + 1) % N);
    n_--;
    return i;
  }
  void clear() { n_ = 0; }
  uint32_t lost() const { return lost_; }

private:
  Item q_[N];
  uint8_t h_ = 0, n_ = 0;
  uint32_t lost_ = 0;
  Item& last() { return q_[(h_ + n_ - 1) % N]; }
};

/**
 * Ablauf ohne Hardware: Befehle in die Warteschlange, senden mit Abstand, erst nach dem Start des Moduls;
 * Meldungen auswerten. Die Arduino-Klasse (SketchyardDFPlayer.h) liefert Zeit, Bytes und den BUSY-Pin.
 */
class DfCore {
public:
  /** Standard-Abstand zwischen zwei Befehlen (Modul verschluckt sonst Befehle; Nachbauten wie MH2024K/GD3200B
   *  brauchen mehr als das Original). setGap() ändert ihn. */
  static constexpr uint32_t GAP_MS = 100;
  static constexpr uint16_t GAP_MIN = 20, GAP_MAX = 1000;
  void setGap(uint16_t ms) { gap_ = ms < GAP_MIN ? GAP_MIN : ms > GAP_MAX ? GAP_MAX : ms; }
  uint16_t gap() const { return gap_; }
  /** Nach dem Einschalten: auf 3F (Start fertig) warten, höchstens so lange. */
  static constexpr uint32_t BOOT_MS = 3000;
  /** Nach einem Neustart des Boards ohne Stromverlust (OTA, Absturz, Aufwachen) läuft das Modul schon und
   *  schickt kein 3F: nach dieser Zeit einmal fragen (48). Jede Antwort heißt „bereit“. */
  static constexpr uint32_t PROBE_MS = 700;
  /** BUSY folgt einem Startbefehl erst nach ca. 100–300 ms – so lange gilt der Befehl. */
  static constexpr uint32_t BUSY_LAG_MS = 500;
  /** Doppeltes 3D (gleiche Nummer) innerhalb dieser Zeit zählt nur einmal. */
  static constexpr uint32_t DONE_DUP_MS = 500;

  /** Start (Einschalten/Aufwachen): Zeit merken, Warteschlange leeren. */
  void start(uint32_t now) {
    q_.clear();
    bootAt_ = now;
    ready_ = false;
    timeout_ = false;
    probed_ = false;
    seenAt_ = 0;
    playing_ = false;
    card_ = true;
    sentAt_ = now - gap_;
  }
  bool push(uint8_t cmd, uint16_t param) {
    if (cmd == df::STOP || cmd == df::PAUSE) {
      // Stop/Pause sofort wirksam: offene Startbefehle davor verwerfen
      DfQueue<6> keep;
      while (!q_.empty()) {
        auto i = q_.pop();
        if (!starts(i.cmd)) keep.push(i.cmd, i.param);
      }
      while (!keep.empty()) {
        auto i = keep.pop();
        q_.push(i.cmd, i.param);
      }
    }
    return q_.push(cmd, param);
  }
  /** Zeitpunkt prüfen; write(frame, 10) sendet. true = gesendet. */
  template <class Write>
  bool tick(uint32_t now, Write write) {
    if (!ready_ && now - bootAt_ >= BOOT_MS) {
      ready_ = true;  // kein 3F (manche Klone schweigen) – trotzdem senden
      timeout_ = true;
    }
    uint8_t f[df::LEN];
    if (!ready_ && !probed_ && now - bootAt_ >= PROBE_MS && now - sentAt_ >= gap_) {
      // Modul läuft vielleicht schon (Board-Neustart ohne Stromverlust): einmal fragen
      probed_ = true;
      dfFrame(f, df::QUERY_FILES, 0);
      write(f, (size_t)df::LEN);
      sentAt_ = now;
      return true;
    }
    if (!ready_ || q_.empty() || now - sentAt_ < gap_) return false;
    auto i = q_.pop();
    dfFrame(f, i.cmd, i.param);
    write(f, (size_t)df::LEN);
    sentAt_ = now;
    lastCmd_ = i.cmd;
    if (starts(i.cmd)) {
      playing_ = true;
      startAt_ = now ? now : 1;
      doneAt_ = 0;  // neuer Start: das nächste 3D zählt wieder
      err_ = 0;
    } else if (i.cmd == df::STOP || i.cmd == df::PAUSE) {
      playing_ = false;
      startAt_ = 0;
    }
    return true;
  }
  /** Meldung des Moduls (aus DfParser). */
  void onFrame(uint8_t cmd, uint16_t param, uint32_t now) {
    seenAt_ = now ? now : 1;
    ready_ = true;  // jede Meldung heißt: das Modul läuft (3F oder Antwort auf die Abfrage)
    switch (cmd) {
      case df::READY:
        media_ = param;
        card_ = param != 0;  // Medien 0: keine Karte (und kein USB-Stick)
        break;
      case df::DONE:
        if (startAt_ && now - startAt_ < 100) break;  // altes „fertig“ direkt nach neuem Start
        // Viele Module schicken 3D zweimal kurz hintereinander: gleiche Nummer innerhalb DONE_DUP_MS zählt einmal
        if (doneAt_ && param == done_ && now - doneAt_ < DONE_DUP_MS) break;
        playing_ = false;
        startAt_ = 0;
        done_ = param;
        doneAt_ = now ? now : 1;
        doneCount_++;
        break;
      case df::ERROR:
        err_ = param ? param : 0xFF;
        playing_ = false;
        startAt_ = 0;
        break;
      case df::CARD_OUT:
        card_ = false;
        playing_ = false;
        startAt_ = 0;
        break;
      case df::CARD_IN:
        card_ = true;
        break;
      default:
        break;
    }
  }
  /** Spielt: mit BUSY-Pin (busyLow = Pin ist LOW) nach der Anlaufzeit der Pin, sonst aus den Meldungen.
   *  hasBusy = false: busyLow wird nicht beachtet. */
  bool playing(uint32_t now, bool hasBusy, bool busyLow) const {
    if (!hasBusy) return playing_;
    if (startAt_ && now - startAt_ < BUSY_LAG_MS) return playing_;
    return busyLow;
  }
  /** Mit BUSY-Pin: Zustand aus dem Pin übernehmen (Track zu Ende ohne 3D-Meldung). */
  void syncBusy(uint32_t now, bool busyLow) {
    if (startAt_ && now - startAt_ < BUSY_LAG_MS) return;
    startAt_ = 0;
    playing_ = busyLow;
  }
  bool ready() const { return ready_; }
  /** Nach BOOT_MS weder 3F noch eine Antwort auf die Abfrage (seenAt() == 0: nicht angeschlossen, kein Strom;
   *  sonst schweigsamer Klon). */
  bool bootTimeout() const { return timeout_; }
  /** Letzter Fehlercode (0 = keiner): 1 beschäftigt, 2 Schlaf, 3 Übertragung, 4 Prüfsumme, 5 Track fehlt,
   *  6 Track nicht gefunden, 7 Einfügefehler, 8 Karte, 0x0A Schlaf. */
  uint16_t error() const { return err_; }
  void clearError() { err_ = 0; }
  uint32_t seenAt() const { return seenAt_; }
  uint16_t media() const { return media_; }
  /** SD-Karte da: false nach 3F mit Medien 0 oder 3B (Karte entfernt), wieder true mit 3A. */
  bool card() const { return card_; }
  uint16_t lastDone() const { return done_; }
  uint32_t doneCount() const { return doneCount_; }
  uint8_t pending() const { return q_.size(); }
  uint32_t lost() const { return q_.lost(); }

  static bool starts(uint8_t cmd) { return cmd == df::PLAY || cmd == df::PLAY_FOLDER || cmd == df::RESUME || cmd == df::NEXT || cmd == df::PREV; }

private:
  DfQueue<6> q_;
  uint32_t bootAt_ = 0, sentAt_ = 0, startAt_ = 0, seenAt_ = 0, doneAt_ = 0, doneCount_ = 0;
  bool ready_ = false, timeout_ = false, probed_ = false, playing_ = false, card_ = true;
  uint8_t lastCmd_ = 0;
  uint16_t err_ = 0, media_ = 0, done_ = 0, gap_ = GAP_MS;
};

}  // namespace sy
