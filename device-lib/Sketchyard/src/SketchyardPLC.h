// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
// SPS-Bausteine wie in IEC 61131-3 – nicht blockierend, für jedes Board (auch ohne die übrigen Bausteine).
//   #include <SketchyardPLC.h>          // in Sketchyard.h schon enthalten
//   plc::TON ein;                       // Einschaltverzögerung
//   void loop() { if (ein(digitalRead(PIN) == LOW, 2000)) ...; }   // Q nach 2 s
// Zeitglieder TON/TOF/TP, Flanken R_TRIG/F_TRIG, Speicher SR/RS, Zähler CTU/CTD/CTUD,
// dazu HYST (Zweipunkt), DEBOUNCE (Entprellen) und BLINK (Blinker).
// Alle Bausteine einmal pro loop() aufrufen. Zeiten in Millisekunden, millis()-Überlauf (49 Tage)
// ist berücksichtigt. Namensraum plc:: – verträgt sich mit Bibliotheken, die TON/TOF/TP global haben;
// wer keine solche nutzt, kann `using namespace plc;` schreiben.
#pragma once
#include <stdint.h>

#ifndef SY_PLC_MILLIS
#include <Arduino.h>
#define SY_PLC_MILLIS() millis()
#endif

namespace plc {

// Grenzen von CV (eigene Konstanten: avr-libc liefert INT32_MAX in C++ nur mit __STDC_LIMIT_MACROS)
static const int32_t CV_MAX = 2147483647L;
static const int32_t CV_MIN = -2147483647L - 1;

/** Einschaltverzögerung: Q wird true, wenn IN ununterbrochen PT lang true war. ET = abgelaufene Zeit. */
class TON {
public:
  bool IN = false, Q = false;
  uint32_t PT = 0, ET = 0;
  bool operator()(bool in, uint32_t pt) {
    IN = in;
    PT = pt;
    return update();
  }
  bool operator()(bool in) { return (*this)(in, PT); }
  bool update() {
    if (!IN) {
      run_ = Q = false;
      ET = 0;
      return Q;
    }
    uint32_t now = SY_PLC_MILLIS();
    if (!run_) {
      run_ = true;
      start_ = now;
    }
    if (!Q) {  // nach Ablauf festhalten (sonst kippt ET nach 49 Tagen durch den Überlauf)
      ET = now - start_;
      if (ET >= PT) {
        ET = PT;
        Q = true;
      }
    }
    return Q;
  }

private:
  bool run_ = false;
  uint32_t start_ = 0;
};

/** Ausschaltverzögerung: Q folgt IN sofort auf true und fällt erst PT nach dem Abschalten von IN. */
class TOF {
public:
  bool IN = false, Q = false;
  uint32_t PT = 0, ET = 0;
  bool operator()(bool in, uint32_t pt) {
    IN = in;
    PT = pt;
    return update();
  }
  bool operator()(bool in) { return (*this)(in, PT); }
  bool update() {
    if (IN) {
      Q = true;
      run_ = false;
      ET = 0;
      return Q;
    }
    if (!Q) return Q;
    uint32_t now = SY_PLC_MILLIS();
    if (!run_) {
      run_ = true;
      start_ = now;
    }
    ET = now - start_;
    if (ET >= PT) {
      ET = PT;
      Q = run_ = false;
    }
    return Q;
  }

private:
  bool run_ = false;
  uint32_t start_ = 0;
};

/** Impuls: steigende Flanke an IN → Q genau PT lang true (nicht nachtriggerbar während des Impulses). */
class TP {
public:
  bool IN = false, Q = false;
  uint32_t PT = 0, ET = 0;
  bool operator()(bool in, uint32_t pt) {
    IN = in;
    PT = pt;
    return update();
  }
  bool operator()(bool in) { return (*this)(in, PT); }
  bool update() {
    uint32_t now = SY_PLC_MILLIS();
    if (Q) {
      ET = now - start_;
      if (ET >= PT) {
        ET = PT;
        Q = false;
      }
    } else if (IN && !last_ && ET == 0) {
      Q = PT > 0;
      start_ = now;
    }
    if (!Q && !IN) ET = 0;  // nach dem Impuls bleibt ET = PT, bis IN wieder false ist
    last_ = IN;
    return Q;
  }

private:
  bool last_ = false;
  uint32_t start_ = 0;
};

/** Steigende Flanke: Q ist genau einen Aufruf lang true, wenn CLK von false auf true wechselt. */
class R_TRIG {
public:
  bool CLK = false, Q = false;
  bool operator()(bool clk) {
    Q = clk && !CLK;
    CLK = clk;
    return Q;
  }
};

/** Fallende Flanke: Q ist genau einen Aufruf lang true, wenn CLK von true auf false wechselt. */
class F_TRIG {
public:
  bool CLK = false, Q = false;
  bool operator()(bool clk) {
    Q = !clk && CLK;
    CLK = clk;
    return Q;
  }
};

/** Speicher, Setzen dominant: S1 und R gleichzeitig → Q1 = true. */
class SR {
public:
  bool Q1 = false;
  bool operator()(bool s1, bool r) { return Q1 = s1 || (Q1 && !r); }
};

/** Speicher, Rücksetzen dominant: S und R1 gleichzeitig → Q1 = false. */
class RS {
public:
  bool Q1 = false;
  bool operator()(bool s, bool r1) { return Q1 = !r1 && (s || Q1); }
};

// ---------- Zähler (IEC: zählen auf die steigende Flanke, CV bleibt an den Grenzen von int32_t stehen) ----------
// CV überlebt Neustart/OTA/Stromausfall mit SyKeep (Sketchyard.h, ESP32/ESP8266/RP2040):
//   plc::CTU stueck;  SyKeep stueckKeep(stueck.CV, "stueck");

/** Vorwärtszähler: jede steigende Flanke an CU zählt CV um 1 hoch. R setzt CV = 0. Q = (CV >= PV). */
class CTU {
public:
  bool CU = false, R = false, Q = false;
  int32_t PV = 0, CV = 0;
  bool operator()(bool cu, bool r, int32_t pv) {
    CU = cu;
    R = r;
    PV = pv;
    return update();
  }
  bool operator()(bool cu, bool r = false) { return (*this)(cu, r, PV); }
  bool update() {
    if (R) CV = 0;
    else if (CU && !last_ && CV < CV_MAX) ++CV;
    last_ = CU;
    return Q = CV >= PV;
  }

private:
  bool last_ = false;
};

/** Rückwärtszähler: jede steigende Flanke an CD zählt CV um 1 herunter. LD lädt CV = PV. Q = (CV <= 0). */
class CTD {
public:
  bool CD = false, LD = false, Q = false;
  int32_t PV = 0, CV = 0;
  bool operator()(bool cd, bool ld, int32_t pv) {
    CD = cd;
    LD = ld;
    PV = pv;
    return update();
  }
  bool operator()(bool cd, bool ld = false) { return (*this)(cd, ld, PV); }
  bool update() {
    if (LD) CV = PV;
    else if (CD && !last_ && CV > CV_MIN) --CV;
    last_ = CD;
    return Q = CV <= 0;
  }

private:
  bool last_ = false;
};

/** Auf-/Abwärtszähler. R (dominant) setzt CV = 0, LD lädt CV = PV. QU = (CV >= PV), QD = (CV <= 0).
 *  Flanken an CU und CD im selben Aufruf heben sich auf. Rückgabe: QU. */
class CTUD {
public:
  bool CU = false, CD = false, R = false, LD = false, QU = false, QD = false;
  int32_t PV = 0, CV = 0;
  bool operator()(bool cu, bool cd, bool r, bool ld, int32_t pv) {
    CU = cu;
    CD = cd;
    R = r;
    LD = ld;
    PV = pv;
    return update();
  }
  bool operator()(bool cu, bool cd) { return (*this)(cu, cd, false, false, PV); }
  bool update() {
    bool up = CU && !lastU_, down = CD && !lastD_;
    if (R) CV = 0;
    else if (LD) CV = PV;
    else if (up && !down) {
      if (CV < CV_MAX) ++CV;
    } else if (down && !up) {
      if (CV > CV_MIN) --CV;
    }
    lastU_ = CU;
    lastD_ = CD;
    QD = CV <= 0;
    return QU = CV >= PV;
  }

private:
  bool lastU_ = false, lastD_ = false;
};

// ---------- Hilfen ohne IEC-Vorbild ----------

/** Zweipunktregler mit Hysterese: Q wird true bei X >= ON und false bei X <= OFF (ON > OFF, z. B. Lüfter).
 *  Ist ON < OFF, ist es umgekehrt (z. B. Heizung: ein bei X <= ON, aus bei X >= OFF).
 *  Dazwischen bleibt Q, wie es war. */
class HYST {
public:
  bool Q = false;
  float X = 0, ON = 0, OFF = 0;
  bool operator()(float x, float on, float off) {
    X = x;
    ON = on;
    OFF = off;
    return update();
  }
  bool operator()(float x) { return (*this)(x, ON, OFF); }
  bool update() {
    if (ON >= OFF) {
      if (X >= ON) Q = true;
      else if (X <= OFF) Q = false;
    } else {
      if (X <= ON) Q = true;
      else if (X >= OFF) Q = false;
    }
    return Q;
  }
};

/** Entprellen: Q übernimmt IN erst, wenn IN PT lang ununterbrochen den neuen Wert hatte (in beide Richtungen).
 *  Q startet mit false; wer mit dem Pegel beim Start beginnen will, setzt Q vorher. */
class DEBOUNCE {
public:
  bool IN = false, Q = false;
  uint32_t PT = 0;
  bool operator()(bool in, uint32_t pt) {
    IN = in;
    PT = pt;
    return update();
  }
  bool operator()(bool in) { return (*this)(in, PT); }
  bool update() {
    if (IN == Q) {
      run_ = false;
      return Q;
    }
    uint32_t now = SY_PLC_MILLIS();
    if (!run_) {
      run_ = true;
      start_ = now;
    }
    if (now - start_ >= PT) {
      Q = IN;
      run_ = false;
    }
    return Q;
  }

private:
  bool run_ = false;
  uint32_t start_ = 0;
};

/** Blinker: solange EN true ist, Q = PULSE ms true, dann PAUSE ms false, beginnend mit true.
 *  EN false → Q sofort false. PULSE = 0 → immer aus, PAUSE = 0 → dauernd an. Ohne Drift im Takt. */
class BLINK {
public:
  bool EN = false, Q = false;
  uint32_t PULSE = 0, PAUSE = 0;
  bool operator()(bool en, uint32_t pulse, uint32_t pause) {
    EN = en;
    PULSE = pulse;
    PAUSE = pause;
    return update();
  }
  bool operator()(bool en) { return (*this)(en, PULSE, PAUSE); }
  bool update() {
    uint32_t now = SY_PLC_MILLIS();
    if (!EN || PULSE == 0) {
      run_ = Q = false;
      return Q;
    }
    if (PAUSE == 0) return Q = true;
    if (!run_) {
      run_ = Q = true;
      start_ = now;
      return Q;
    }
    uint32_t len = Q ? PULSE : PAUSE;
    if (now - start_ >= len) {
      start_ += len;  // im Takt bleiben, auch wenn loop() einmal länger braucht
      Q = !Q;
      if (now - start_ >= (Q ? PULSE : PAUSE)) start_ = now;  // lange Lücke: neu ansetzen statt aufholen
    }
    return Q;
  }

private:
  bool run_ = false;
  uint32_t start_ = 0;
};

}  // namespace plc
