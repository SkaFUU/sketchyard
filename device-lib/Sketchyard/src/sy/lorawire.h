// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// LoRa-Protokoll Version 1 und 2 (docs/lora-protocol.md): Rahmen mit AES-128-CCM, Zähler gegen Replay,
// Datensätze (PUB, FRAG, SUB, HELLO, DIAG). Ohne Arduino/Funk – Host-Test test/lorawire_test.cpp.
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include "ccm.h"

namespace sy {
namespace lora {

/** Version 1: devId = FNV-1a 32. Version 2 (A33, ab 0.20.0): devId2 = Netz-ID ‖ fnv16, sonst gleich. Die Version
 *  steht im oberen Halbbyte von Byte 0; der Kopf ist AAD, sie ist also durch den Tag geschützt. */
constexpr uint8_t VERSION = 1, VERSION2 = 2;
// Kopf: Version/Richtung (1) ‖ Gerät (4) ‖ Epoche (4) ‖ Zähler (4). Die Epoche ist eine Zufallszahl des
// Geräts (neu, wenn der Flash gelöscht wurde) – so wiederholt sich eine Nonce nie, auch wenn der Zähler
// wieder bei 1 beginnt.
constexpr size_t HDR = 13, TAG = 8, MAX_FRAME = 255, MAX_PLAIN = MAX_FRAME - HDR - TAG;  // 234
enum Dir : uint8_t { Up = 0, Down = 1 };
/** ACK (ab 0.15.0): im Uplink 4 Byte = letzter angenommener Downlink-Zähler des Geräts und die Bitte um
 *  Bestätigung; im Downlink = „Uplink bestätigt“. Ältere Gegenstellen überspringen den Satz.
 *  Ab 1.3 trägt das ACK im Downlink 1 Byte: kürzester Abstand der Abfragen in s (vorher leer = keine zyklischen
 *  Abfragen). Eine Abfrage an ein solches Gateway trägt 2 Byte mehr: die unteren 16 Bit der Gateway-Epoche. */
/** HELLO_REQ (ab 0.17.0, nur Downlink, leer): „Gateway kennt dich noch nicht mit Namen – HELLO und Abos bitte
 *  neu senden“ (gelerntes Gerät, A31). Geräte bis 0.16 überspringen unbekannte Sätze still (loracore.h). */
enum Rec : uint8_t { PUB = 1, FRAG = 2, SUB = 3, HELLO = 4, DIAG = 5, ACK = 6, HELLO_REQ = 7 };
constexpr size_t ACK_UP = 2 + 4, ACK_DOWN = 2 + 1;  // Platz im Klartext
constexpr size_t ACK_POLL = ACK_UP + 2;              // 1.3: Abfrage, dazu die unteren 16 Bit der Gateway-Epoche
/** PUB-Flags: retain; Befehlsnummer (2 Byte LE) folgt dem Flag-Byte – nur Downlinks, das Gerät führt
 *  dieselbe Nummer für ein Topic nur einmal aus (Wiederholung nach unsicherem Senden). */
enum PubFlag : uint8_t { PUB_RETAIN = 1, PUB_NUM = 2 };
/** Länge der PUB-Daten (Topic t, Payload p Zeichen). */
inline size_t pubLen(size_t t, size_t p, uint16_t num) { return 1 + (num ? 2 : 0) + t + 1 + p; }
constexpr uint8_t TOPIC_DEV = 0x01, TOPIC_DISC = 0x02;  // Kürzel am Topic-Anfang

/** Geräte-Kennung im Rahmen: FNV-1a 32 über den Gerätenamen. */
inline uint32_t devId(const char* name) {
  uint32_t h = 2166136261u;
  for (; *name; name++) h = (h ^ (uint8_t)*name) * 16777619u;
  return h;
}

/** A33, Version 2: Kurz-ID = FNV-1a 32 XOR-gefaltet auf 16 Bit. */
inline uint16_t fnv16(const char* name) {
  uint32_t h = devId(name);
  return (uint16_t)((h >> 16) ^ (h & 0xFFFF));
}
/** A33, Version 2: Geräte-Kennung = Netz-ID (16 Bit) ‖ Kurz-ID. */
inline uint32_t devId2(uint16_t net, const char* name) { return ((uint32_t)net << 16) | fnv16(name); }
inline uint16_t netOf(uint32_t dev2) { return (uint16_t)(dev2 >> 16); }

inline void put32(uint8_t* p, uint32_t v) {
  p[0] = (uint8_t)v, p[1] = (uint8_t)(v >> 8), p[2] = (uint8_t)(v >> 16), p[3] = (uint8_t)(v >> 24);
}
inline uint32_t get32(const uint8_t* p) { return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24); }

/** Nonce (13 Byte): Gerät ‖ Epoche ‖ Zähler ‖ Richtung – eindeutig je Schlüssel, solange (Epoche, Zähler) neu ist. */
inline void nonce(uint8_t n[13], uint32_t dev, uint32_t epoch, uint32_t ctr, uint8_t dir) {
  put32(n, dev);
  put32(n + 4, epoch);
  put32(n + 8, ctr);
  n[12] = dir;
}

/** Rahmen bauen: liefert die Länge (0 = Klartext zu lang). */
inline size_t seal(const uint8_t key[16], uint32_t dev, uint32_t epoch, uint32_t ctr, uint8_t dir, const uint8_t* plain, size_t len, uint8_t* frame, uint8_t ver = VERSION) {
  if (len > MAX_PLAIN) return 0;
  frame[0] = (uint8_t)((ver << 4) | (dir & 1));
  put32(frame + 1, dev);
  put32(frame + 5, epoch);
  put32(frame + 9, ctr);
  uint8_t n[13];
  nonce(n, dev, epoch, ctr, dir);
  Ccm(key, TAG).seal(n, frame, HDR, plain, len, frame + HDR);
  return HDR + len + TAG;
}

/** Kopf lesen ohne Schlüssel (Gateway: welcher Schlüssel?). false = kein Sketchyard-Rahmen v1/v2; ver = 1 oder 2. */
inline bool peek(const uint8_t* frame, size_t len, uint32_t& dev, uint32_t& epoch, uint32_t& ctr, uint8_t& dir, uint8_t& ver) {
  if (len < HDR + TAG || len > MAX_FRAME || (frame[0] & 0x0E)) return false;
  ver = frame[0] >> 4;
  if (ver != VERSION && ver != VERSION2) return false;
  dir = frame[0] & 1;
  dev = get32(frame + 1);
  epoch = get32(frame + 5);
  ctr = get32(frame + 9);
  return true;
}
inline bool peek(const uint8_t* frame, size_t len, uint32_t& dev, uint32_t& epoch, uint32_t& ctr, uint8_t& dir) {
  uint8_t ver;
  return peek(frame, len, dev, epoch, ctr, dir, ver);
}

/** Rahmen prüfen und entschlüsseln: Länge des Klartexts oder -1 (falscher Schlüssel/verändert). */
inline int open(const uint8_t key[16], const uint8_t* frame, size_t len, uint8_t* plain) {
  uint32_t dev, epoch, ctr;
  uint8_t dir;
  if (!peek(frame, len, dev, epoch, ctr, dir)) return -1;
  uint8_t n[13];
  nonce(n, dev, epoch, ctr, dir);
  size_t pl = len - HDR - TAG;
  return Ccm(key, TAG).open(n, frame, HDR, frame + HDR, pl, plain) ? (int)pl : -1;
}

/**
 * Downlink: Im Kopf steht die Epoche des GATEWAYS (Zufallszahl, neu nach Löschen/Tausch des Gateways und bei
 * jeder neuen Geräte-Epoche), der Zähler ist der des beantworteten Uplinks. Die Epoche des Geräts ist über
 * die AAD gebunden (Kopf ‖ Geräte-Epoche) – ein Downlink gilt nur für die Epoche, in der das Gerät gefragt hat.
 */
inline size_t sealDown(const uint8_t key[16], uint32_t dev, uint32_t gwEpoch, uint32_t devEpoch, uint32_t ctr, const uint8_t* plain, size_t len, uint8_t* frame, uint8_t ver = VERSION) {
  if (len > MAX_PLAIN) return 0;
  uint8_t aad[HDR + 4];
  frame[0] = (uint8_t)((ver << 4) | Down);
  put32(frame + 1, dev);
  put32(frame + 5, gwEpoch);
  put32(frame + 9, ctr);
  memcpy(aad, frame, HDR);
  put32(aad + HDR, devEpoch);
  uint8_t n[13];
  nonce(n, dev, gwEpoch, ctr, Down);
  Ccm(key, TAG).seal(n, aad, sizeof aad, plain, len, frame + HDR);
  return HDR + len + TAG;
}
/** Downlink prüfen (Gerät mit seiner Epoche): Länge des Klartexts oder -1. */
inline int openDown(const uint8_t key[16], uint32_t devEpoch, const uint8_t* frame, size_t len, uint8_t* plain) {
  uint32_t dev, epoch, ctr;
  uint8_t dir;
  if (!peek(frame, len, dev, epoch, ctr, dir) || dir != Down) return -1;
  uint8_t aad[HDR + 4], n[13];
  memcpy(aad, frame, HDR);
  put32(aad + HDR, devEpoch);
  nonce(n, dev, epoch, ctr, Down);
  size_t pl = len - HDR - TAG;
  return Ccm(key, TAG).open(n, aad, sizeof aad, frame + HDR, pl, plain) ? (int)pl : -1;
}

/** Schutz gegen Wiederholung: nur strikt steigende Zähler. */
class Replay {
public:
  bool accept(uint32_t ctr) {
    if (seen_ && ctr <= last_) return false;
    last_ = ctr, seen_ = true;
    return true;
  }
  uint32_t last() const { return last_; }
  bool seen() const { return seen_; }
  void set(uint32_t last) { last_ = last, seen_ = true; }

private:
  uint32_t last_ = 0;
  bool seen_ = false;
};

/**
 * Gateway: Uplinks eines Geräts prüfen (nach dem erfolgreichen open). Hält die aktuelle Epoche mit dem
 * letzten Zähler und die letzten KNOWN früheren Epochen. Ergebnis:
 *  OK         – aktuelle Epoche, Zähler steigt
 *  NEW_EPOCH  – unbekannte Epoche: Gerät hat seinen Zählerstand verloren (Flash gelöscht) oder ist neu;
 *               angenommen, alte Epoche wandert in die Liste (Diagnose „Gerät neu gestartet ohne Zählerstand“)
 *  REPLAY     – aktuelle Epoche, Zähler nicht größer → verworfen
 *  OLD_EPOCH  – frühere Epoche (Mitschnitt von vor dem Löschen) → verworfen
 * Den Zustand muss das Gateway dauerhaft speichern (Stufe 4), sonst nimmt es nach seinem Neustart
 * Mitschnitte als NEW_EPOCH an.
 */
class UpGuard {
public:
  static constexpr uint8_t KNOWN = 16;
  enum Result : uint8_t { OK, NEW_EPOCH, REPLAY, OLD_EPOCH };

  /** Nur prüfen (nichts ändern). */
  Result check(uint32_t epoch, uint32_t ctr) const {
    if (!seen_) return NEW_EPOCH;
    if (epoch == epoch_) return ctr > last_ ? OK : REPLAY;
    for (uint8_t i = 0; i < nOld_; i++)
      if (old_[i] == epoch) return OLD_EPOCH;
    return NEW_EPOCH;
  }
  /** Prüfen und bei OK/NEW_EPOCH übernehmen. */
  Result accept(uint32_t epoch, uint32_t ctr) {
    Result r = check(epoch, ctr);
    if (r == NEW_EPOCH) {
      if (seen_) {
        if (nOld_ < KNOWN) nOld_++;
        memmove(old_ + 1, old_, (size_t)(nOld_ - 1) * sizeof old_[0]);  // neueste vorn, älteste fällt hinaus
        old_[0] = epoch_;
      }
      epoch_ = epoch, seen_ = true;
    }
    if (r == OK || r == NEW_EPOCH) last_ = ctr;
    return r;
  }
  uint32_t epoch() const { return epoch_; }
  uint32_t last() const { return last_; }
  bool seen() const { return seen_; }
  uint8_t knownOld() const { return nOld_; }

  /** Zustand zum dauerhaften Speichern (Gateway, NVS-Blob). */
  struct State {
    uint32_t epoch, last;
    uint32_t old[KNOWN];
    uint8_t nOld, seen;
  };
  State state() const {
    State s{};
    s.epoch = epoch_, s.last = last_, s.nOld = nOld_, s.seen = seen_ ? 1 : 0;
    memcpy(s.old, old_, sizeof old_);
    return s;
  }
  void restore(const State& s) {
    epoch_ = s.epoch, last_ = s.last, seen_ = s.seen != 0;
    nOld_ = s.nOld > KNOWN ? KNOWN : s.nOld;
    memcpy(old_, s.old, sizeof old_);
  }
  /** Zähler nach dem Laden anheben (getrennt gespeicherter letzter Zähler der aktuellen Epoche). */
  void raise(uint32_t ctr) {
    if (seen_ && ctr > last_) last_ = ctr;
  }

private:
  uint32_t epoch_ = 0, last_ = 0;
  uint32_t old_[KNOWN] = {};
  uint8_t nOld_ = 0;
  bool seen_ = false;
};

/** Klartext aus Datensätzen zusammensetzen. */
class Writer {
public:
  Writer(uint8_t* buf, size_t cap) : b_(buf), cap_(cap) {}
  size_t len() const { return n_; }
  size_t room() const { return cap_ - n_ > 2 ? cap_ - n_ - 2 : 0; }  // Nutzdaten des nächsten Satzes
  bool rec(uint8_t type, const uint8_t* d, size_t l) {
    if (l > 255 || n_ + 2 + l > cap_) return false;
    b_[n_++] = type;
    b_[n_++] = (uint8_t)l;
    if (l) memcpy(b_ + n_, d, l);
    n_ += l;
    return true;
  }
  /** PUB-Satz (Topic schon gekürzt); num ≠ 0 = Befehlsnummer (Downlink). false = passt nicht (dann fragmentieren). */
  bool pub(const char* topic, const char* payload, bool retain, uint16_t num = 0) {
    size_t t = strlen(topic), p = strlen(payload), l = pubLen(t, p, num);
    if (l > 255 || n_ + 2 + l > cap_) return false;
    b_[n_++] = PUB;
    b_[n_++] = (uint8_t)l;
    b_[n_++] = (uint8_t)((retain ? PUB_RETAIN : 0) | (num ? PUB_NUM : 0));
    if (num) {
      b_[n_++] = (uint8_t)num;
      b_[n_++] = (uint8_t)(num >> 8);
    }
    memcpy(b_ + n_, topic, t + 1);
    n_ += t + 1;
    memcpy(b_ + n_, payload, p);
    n_ += p;
    return true;
  }

private:
  uint8_t* b_;
  size_t cap_, n_ = 0;
};

/** Datensätze lesen: next() liefert Typ und Daten, false am Ende oder bei kaputtem Inhalt. */
class Reader {
public:
  Reader(const uint8_t* buf, size_t len) : b_(buf), n_(len) {}
  bool next(uint8_t& type, const uint8_t*& d, uint8_t& l) {
    if (i_ + 2 > n_) return false;
    type = b_[i_], l = b_[i_ + 1];
    if (i_ + 2 + l > n_) return false;
    d = b_ + i_ + 2;
    i_ += 2 + l;
    return true;
  }

private:
  const uint8_t* b_;
  size_t n_, i_ = 0;
};

/** PUB-Daten zerlegen: retain, Topic (nullterminiert in den Daten), Payload (Zeiger + Länge), num = Befehlsnummer
 *  (0 = keine). l als size_t: zusammengesetzte Fragmente sind länger als ein Satz. */
inline bool parsePub(const uint8_t* d, size_t l, bool& retain, const char*& topic, const uint8_t*& payload, size_t& plen, uint16_t* num = nullptr) {
  if (l < 2) return false;
  retain = d[0] & PUB_RETAIN;
  size_t h = d[0] & PUB_NUM ? 3 : 1;
  if (l < h + 1) return false;  // erst Länge prüfen, dann die Nummer lesen
  if (num) *num = h == 3 ? (uint16_t)(d[1] | (d[2] << 8)) : 0;
  const uint8_t* z = (const uint8_t*)memchr(d + h, 0, l - h);
  if (!z) return false;
  topic = (const char*)(d + h);
  payload = z + 1;
  plen = (size_t)(d + l - payload);
  return true;
}

/**
 * Topic kürzen: "sketchyard/<dev>/" → 0x01, "<prefix>/" → 0x02. out mindestens strlen(topic)+1.
 * Gateway-Seite: expand().
 */
inline void shorten(const char* topic, const char* dev, const char* prefix, char* out, size_t cap) {
  char a[64];
  int na = snprintf(a, sizeof a, "sketchyard/%s/", dev);
  size_t np = strlen(prefix);
  if (na > 0 && strncmp(topic, a, (size_t)na) == 0) {
    snprintf(out, cap, "%c%s", TOPIC_DEV, topic + na);
  } else if (np && strncmp(topic, prefix, np) == 0 && topic[np] == '/') {
    snprintf(out, cap, "%c%s", TOPIC_DISC, topic + np + 1);
  } else
    snprintf(out, cap, "%s", topic);
}
inline void expand(const char* t, const char* dev, const char* prefix, char* out, size_t cap) {
  if ((uint8_t)t[0] == TOPIC_DEV)
    snprintf(out, cap, "sketchyard/%s/%s", dev, t + 1);
  else if ((uint8_t)t[0] == TOPIC_DISC)
    snprintf(out, cap, "%s/%s", prefix, t + 1);
  else
    snprintf(out, cap, "%s", t);
}

/**
 * Zusammensetzen fragmentierter PUB-Sätze (eine Nachricht gleichzeitig je Gegenstelle).
 * add() liefert true, wenn die Nachricht vollständig ist; dann data()/len() = PUB-Daten.
 */
template <size_t CAP>
class Reassembly {
public:
  bool add(const uint8_t* d, uint8_t l) {
    if (l < 3) return false;
    uint8_t id = d[0], idx = d[1], cnt = d[2];
    if (!cnt || idx >= cnt || cnt > 32) return false;
    if (id != id_ || !active_ || idx == 0) {
      if (idx != 0) return false;  // Anfang verpasst → verwerfen bis zum nächsten Anfang
      id_ = id, cnt_ = cnt, next_ = 0, n_ = 0, active_ = true;
    }
    if (idx != next_ || cnt != cnt_) {
      active_ = false;  // Lücke → ganze Nachricht verwerfen
      return false;
    }
    if (n_ + l - 3 > CAP) {
      active_ = false;
      return false;
    }
    memcpy(buf_ + n_, d + 3, l - 3);
    n_ += l - 3;
    next_++;
    if (next_ == cnt_) {
      active_ = false;
      return true;
    }
    return false;
  }
  const uint8_t* data() const { return buf_; }
  size_t len() const { return n_; }
  void reset() { n_ = 0, id_ = 0, cnt_ = 0, next_ = 0, active_ = false; }

private:
  uint8_t buf_[CAP];
  size_t n_ = 0;
  uint8_t id_ = 0, cnt_ = 0, next_ = 0;
  bool active_ = false;
};

}  // namespace lora
}  // namespace sy
