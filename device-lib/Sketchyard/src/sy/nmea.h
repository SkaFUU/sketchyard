// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// Schlanker NMEA-0183-Parser (eigener Code, MIT) für GPS/GNSS-Empfänger am UART.
// Zeichenweise füttern; ausgewertet werden RMC (Position, Zeit, Datum, Tempo, Kurs), GGA (Fix,
// Satelliten, HDOP, Höhe) und GSA (2D/3D). Jeder Talker zählt (GP, GN, GL, GA, BD, GB …).
// Sätze mit falscher Prüfsumme oder zu lang werden verworfen und gezählt.
//   sy::Nmea gps;
//   while (Serial1.available()) if (gps.feed(Serial1.read())) { … gps.fix().lat … }
// Kein Arduino nötig (Host-Tests: test/nmea_test.cpp).
#include <stdint.h>
#include <string.h>

namespace sy {

struct NmeaFix {
  /** Position gültig (RMC-Status A und GGA-Qualität > 0, sobald GGA gesehen wurde). */
  bool valid = false;
  double lat = 0, lon = 0;  // Grad, Süd/West negativ
  float altM = 0;           // Höhe über Meer (GGA), m
  float hdop = 0;
  float speedKmh = 0, course = 0;
  uint8_t sats = 0;     // benutzte Satelliten (GGA)
  uint8_t quality = 0;  // GGA: 0 kein Fix, 1 GPS, 2 DGPS, 4/5 RTK, 6 geschätzt
  uint8_t dim = 0;      // GSA: 0 unbekannt, 1 kein Fix, 2 = 2D, 3 = 3D
  bool hasAlt = false, hasTime = false, hasDate = false;
  uint8_t hour = 0, minute = 0, second = 0;  // UTC
  uint8_t day = 0, month = 0;
  uint16_t year = 0;
};

class Nmea {
public:
  /** Ein Zeichen. true, wenn damit ein gültiger RMC/GGA/GSA-Satz fertig wurde. */
  bool feed(char c) {
    if (c == '$') {
      n_ = 0;
      on_ = true;
      return false;
    }
    if (!on_) return false;
    if (c == '\r' || c == '\n') {
      on_ = false;
      buf_[n_] = 0;
      return sentence();
    }
    if (n_ >= sizeof(buf_) - 1) {  // zu lang → verwerfen
      on_ = false;
      bad_++;
      return false;
    }
    buf_[n_++] = c;
    return false;
  }
  /** Ganzen Satz (mit oder ohne $ und Zeilenende). */
  bool parse(const char* s) {
    bool r = false;
    if (*s != '$') feed('$');
    for (; *s; s++) r = feed(*s) || r;
    return feed('\n') || r;
  }

  const NmeaFix& fix() const { return fix_; }
  /** Gültige Sätze (alle Arten, Prüfsumme ok) */
  uint32_t sentences() const { return ok_; }
  /** Verworfene Sätze (Prüfsumme falsch, zu lang, kaputt) */
  uint32_t errors() const { return bad_; }
  /** Zähler für „Positions-Update“: steigt mit jedem ausgewerteten RMC */
  uint32_t updates() const { return upd_; }

private:
  char buf_[100];
  uint8_t n_ = 0;
  bool on_ = false, ggaSeen_ = false, rmcValid_ = false;
  uint32_t ok_ = 0, bad_ = 0, upd_ = 0;
  NmeaFix fix_;
  const char* f_[24];
  uint8_t nf_ = 0;

  static int hex(char c) { return c >= '0' && c <= '9' ? c - '0' : c >= 'A' && c <= 'F' ? c - 'A' + 10 : c >= 'a' && c <= 'f' ? c - 'a' + 10 : -1; }

  bool sentence() {
    // Prüfsumme: XOR aller Zeichen zwischen $ und *
    char* star = strchr(buf_, '*');
    if (!star || star - buf_ < 6 || hex(star[1]) < 0 || hex(star[2]) < 0 || star[3]) {
      bad_++;
      return false;
    }
    uint8_t x = 0;
    for (char* p = buf_; p < star; p++) x ^= (uint8_t)*p;
    if (x != (hex(star[1]) << 4 | hex(star[2]))) {
      bad_++;
      return false;
    }
    *star = 0;
    ok_++;
    // Felder trennen (leere Felder bleiben leer)
    nf_ = 0;
    char* p = buf_;
    f_[nf_++] = p;
    for (; *p; p++)
      if (*p == ',') {
        *p = 0;
        if (nf_ < sizeof(f_) / sizeof(f_[0])) f_[nf_++] = p + 1;
      }
    const char* t = f_[0];
    if (strlen(t) != 5) return false;
    const char* k = t + 2;  // Talker überspringen
    if (!strcmp(k, "RMC")) return rmc();
    if (!strcmp(k, "GGA")) return gga();
    if (!strcmp(k, "GSA")) return gsa();
    return false;
  }
  const char* fld(uint8_t i) const { return i < nf_ ? f_[i] : ""; }

  /** Dezimalzahl ohne strtod (Punkt, optional Vorzeichen); ok=false bei leerem/kaputtem Feld. */
  static double num(const char* s, bool* ok = nullptr) {
    bool neg = false, any = false;
    if (*s == '-' || *s == '+') neg = *s++ == '-';
    double v = 0, d = 0.1;
    for (; *s >= '0' && *s <= '9'; s++, any = true) v = v * 10 + (*s - '0');
    if (*s == '.')
      for (s++; *s >= '0' && *s <= '9'; s++, any = true, d /= 10) v += (*s - '0') * d;
    bool good = any && !*s;
    if (ok) *ok = good;
    return good ? (neg ? -v : v) : 0;
  }
  /** ddmm.mmmm / dddmm.mmmm + Halbkugel → Grad */
  static bool coord(const char* v, const char* hemi, double& out) {
    bool ok;
    double x = num(v, &ok);
    if (!ok || x < 0) return false;
    int deg = (int)(x / 100);
    double min = x - deg * 100.0;
    if (min >= 60) return false;
    double r = deg + min / 60.0;
    if (*hemi == 'S' || *hemi == 'W') r = -r;
    else if (*hemi != 'N' && *hemi != 'E') return false;
    out = r;
    return true;
  }
  void time(const char* s) {
    if (strlen(s) < 6) return;
    for (int i = 0; i < 6; i++)
      if (s[i] < '0' || s[i] > '9') return;
    fix_.hour = (s[0] - '0') * 10 + (s[1] - '0');
    fix_.minute = (s[2] - '0') * 10 + (s[3] - '0');
    fix_.second = (s[4] - '0') * 10 + (s[5] - '0');
    fix_.hasTime = fix_.hour < 24 && fix_.minute < 60 && fix_.second < 61;
  }
  void position(uint8_t i) {
    double la, lo;
    if (coord(fld(i), fld(i + 1), la) && coord(fld(i + 2), fld(i + 3), lo) && la <= 90 && la >= -90 && lo <= 180 && lo >= -180) {
      fix_.lat = la;
      fix_.lon = lo;
    }
  }
  void validity() { fix_.valid = rmcValid_ && (!ggaSeen_ || fix_.quality > 0); }

  // $xxRMC,hhmmss.ss,A,llll.ll,a,yyyyy.yy,a,x.x,x.x,ddmmyy,x.x,a*hh
  bool rmc() {
    time(fld(1));
    rmcValid_ = *fld(2) == 'A';
    if (rmcValid_) {
      position(3);
      bool ok;
      double kn = num(fld(7), &ok);
      fix_.speedKmh = ok ? (float)(kn * 1.852) : 0;
      double c = num(fld(8), &ok);
      if (ok) fix_.course = (float)c;
    }
    const char* d = fld(9);
    if (strlen(d) == 6) {
      bool digits = true;
      for (int i = 0; i < 6; i++) digits = digits && d[i] >= '0' && d[i] <= '9';
      if (digits) {
        fix_.day = (d[0] - '0') * 10 + (d[1] - '0');
        fix_.month = (d[2] - '0') * 10 + (d[3] - '0');
        uint8_t yy = (d[4] - '0') * 10 + (d[5] - '0');
        fix_.year = (yy >= 80 ? 1900 : 2000) + yy;  // RMC hat nur zwei Stellen
        fix_.hasDate = fix_.day >= 1 && fix_.day <= 31 && fix_.month >= 1 && fix_.month <= 12;
      }
    }
    validity();
    upd_++;
    return true;
  }
  // $xxGGA,hhmmss.ss,llll.ll,a,yyyyy.yy,a,q,ss,h.h,alt,M,sep,M,,*hh
  bool gga() {
    ggaSeen_ = true;
    time(fld(1));
    bool ok;
    double q = num(fld(6), &ok);
    fix_.quality = ok ? (uint8_t)q : 0;
    double s = num(fld(7), &ok);
    fix_.sats = ok && s < 256 ? (uint8_t)s : 0;
    double h = num(fld(8), &ok);
    fix_.hdop = ok ? (float)h : 0;
    if (fix_.quality > 0) {
      position(2);
      double a = num(fld(9), &ok);
      fix_.hasAlt = ok;
      if (ok) fix_.altM = (float)a;
    }
    validity();
    return true;
  }
  // $xxGSA,A,3,…  Feld 2 = 1/2/3
  bool gsa() {
    bool ok;
    double d = num(fld(2), &ok);
    fix_.dim = ok && d >= 1 && d <= 3 ? (uint8_t)d : 0;
    return true;
  }
};

/**
 * Ausfallmelder für den Empfänger: meldet einmal, wenn quietMs lang kein gültiger Satz kam
 * (SILENT = gar keine Bytes, GARBAGE = Bytes, aber kein gültiger Satz → Baudrate?), und einmal,
 * wenn wieder Sätze kommen (BACK). lastOk/lastByte = Zeitpunkt des letzten Satzes/Bytes, 0 = nie.
 */
class NmeaWatch {
public:
  enum Event : uint8_t { NONE, SILENT, GARBAGE, BACK };
  explicit NmeaWatch(uint32_t quietMs = 5000) : quiet_(quietMs) {}
  /** UART gestartet: ab jetzt zählt die Wartezeit. */
  void start(uint32_t now) {
    since_ = now;
    silent_ = false;
  }
  Event step(uint32_t now, uint32_t lastOk, uint32_t lastByte) {
    uint32_t ref = lastOk ? lastOk : since_;
    if (!silent_) {
      if (now - ref < quiet_) return NONE;
      silent_ = true;
      return lastByte && now - lastByte < quiet_ ? GARBAGE : SILENT;
    }
    if (lastOk && now - lastOk < quiet_) {
      silent_ = false;
      return BACK;
    }
    return NONE;
  }
  bool silent() const { return silent_; }

private:
  uint32_t quiet_, since_ = 0;
  bool silent_ = false;
};

}  // namespace sy
