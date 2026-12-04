// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
// SPS-Bausteine wie in IEC 61131-3 – nicht blockierend, für jedes Board (auch ohne die übrigen Bausteine).
//   #include <SketchyardPLC.h>          // in Sketchyard.h schon enthalten
//   plc::TON ein;                       // Einschaltverzögerung
//   void loop() { if (ein(digitalRead(PIN) == LOW, 2000)) ...; }   // Q nach 2 s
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

}  // namespace plc
