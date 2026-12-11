// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// HLK-LD2410C (24-GHz-Präsenzradar, UART 256000) – eigenes Protokoll (sy/ld2410.h), keine Bibliothek,
// wartet nie auf Antworten.
//
//   SyUart radarUart{SyUart::HW, 1, 16, 17};     // RX 16 (← TX des Radars), TX 17 (→ RX des Radars)
//   SyLd2410 radar{radarUart, 18};               // OUT an GPIO18 (optional)
//   radar.present();  radar.moving();  radar.still();  radar.movingCm();  radar.setHold(10);
//
// 256000 Baud schafft nur ein Hardware-UART (ESP32/S3/C3, RP2040/RP2350) – nicht der ESP8266 (SoftwareSerial).
// Anwesend: mit OUT-Pin dessen Pegel (HIGH = jemand da, reagiert ohne UART), sonst der Zustand im Datenrahmen.
// Max. Entfernung (Tor 2–8, je 0,75 m) und Haltezeit (s) speichert das Radar selbst; die Klasse liest sie nach
// dem Start und schreibt sie bei Änderung (Konfig-Modus: währenddessen kommen kurz keine Daten). Der Befehl 0060
// setzt Tor bewegt = ruhend: abweichende Werte aus der HLK-App werden dabei angeglichen.
// Verdrahtung: VCC 5 V (4,5–5,5 V, ca. 80 mA), GND, Radar-TX → Board-RX, Radar-RX ← Board-TX, OUT → GPIO (3,3 V,
// interner Pull-down, wo der Chip einen hat: ESP32-Familie, RP2040/RP2350).
#include "SketchyardIO.h"
#include "sy/ld2410.h"
#include "sy/uart.h"
#include <stdio.h>

class SyLd2410 : public sy::IoItem {
public:
  static constexpr uint8_t NO_PIN = 255;
  static constexpr uint32_t BAUD = 256000;

  /** uart: RX = TX des Radars, TX = RX des Radars; out: OUT-Pin oder NO_PIN;
   *  intervalMs: Entfernungen höchstens so oft an HA; name: Zeilenname (Log). */
  SyLd2410(SyUart& uart, uint8_t out = NO_PIN, uint32_t intervalMs = 1000, const char* name = "LD2410")
      : IoItem(uart.rx()), uart_(uart), out_(out), every_(intervalMs), name_(name) {
    next_ = first();
    first() = this;
  }

  /** Jemand da (bewegt oder ruhend; mit OUT-Pin dessen Pegel). */
  bool present() const {
    if (out_ != NO_PIN) return digitalRead(out_) == HIGH;
    return alive() && core_.target().state != sy::ld::NONE;
  }
  /** Bewegtes Ziel erkannt. */
  bool moving() const { return alive() && (core_.target().state & sy::ld::MOVING); }
  /** Ruhendes Ziel erkannt (sitzt, liegt, atmet). */
  bool still() const { return alive() && (core_.target().state & sy::ld::STILL); }
  /** Entfernung bewegt / ruhend / erkannt in cm (0 ohne Ziel). */
  uint16_t movingCm() const { return moving() ? core_.target().movingCm : 0; }
  uint16_t stillCm() const { return still() ? core_.target().stillCm : 0; }
  uint16_t detectCm() const { return alive() ? core_.target().detectCm : 0; }
  /** Energie (Signalstärke) 0–100 bewegt / ruhend. */
  uint8_t movingEnergy() const { return moving() ? core_.target().movingEnergy : 0; }
  uint8_t stillEnergy() const { return still() ? core_.target().stillEnergy : 0; }
  /** Radar liefert Daten (oder ist gerade im Konfig-Modus). */
  bool ok() const { return alive(); }
  /** OUT-Pin angeschlossen: present() geht dann auch ohne UART-Daten. */
  bool hasOut() const { return out_ != NO_PIN; }
  /** Max. Tor 2–8 (× 0,75 m) und Haltezeit in s, wie im Radar gespeichert (nach dem Lesen). */
  uint8_t maxGate() const { return core_.gate(); }
  uint16_t hold() const { return core_.hold(); }
  /** Haltezeit (s): so lange bleibt „anwesend“ nach dem letzten Erkennen. Wird im Radar gespeichert. */
  void setHold(uint16_t s) { core_.setHold(s); }
  /** Max. Entfernung als Tor 2–8 (je 0,75 m: 2 = 1,5 m … 8 = 6 m). Wird im Radar gespeichert. */
  void setMaxGate(uint8_t g) { core_.setGate(g); }

#if SY_HA
  void attachPresence(HaBinarySensor& b) {
    haP_ = &b;
    b.setDeviceClass("occupancy");
    if (out_ == NO_PIN) b.setAvailability(false);  // mit OUT-Pin geht Anwesenheit auch ohne UART
  }
  void attachMoving(HaBinarySensor& b) {
    haM_ = &b;
    b.setDeviceClass("motion");
    b.setAvailability(false);
  }
  void attachStill(HaBinarySensor& b) {
    haS_ = &b;
    b.setDeviceClass("occupancy");
    b.setIcon("mdi:account-clock");
    b.setAvailability(false);
  }
  // Ohne Datenrahmen (Radar fehlt, hängt, TX lose) zeigt HA die Werte als „nicht verfügbar“.
  void attachMovingCm(HaSensor& s) { dist(haMd_ = &s, "mdi:signal-distance-variant"); }
  void attachStillCm(HaSensor& s) { dist(haSd_ = &s, "mdi:signal-distance-variant"); }
  void attachHold(HaNumber& n) {
    haHold_ = &n;
    n.setMin(0);
    n.setMax(HA_HOLD_MAX);
    n.setStep(1);
    n.setUnit("s");
    n.setMode(HaNumber::Box);
    n.setIcon("mdi:timer-sand");
    n.setRestore(false);  // das Radar speichert selbst – nicht beim Start zurückschreiben
    n.onCommand(&SyLd2410::holdCmd);
  }
  void attachGate(HaNumber& n) {
    haGate_ = &n;
    n.setMin(sy::ld::GATE_MIN);
    n.setMax(sy::ld::GATE_MAX);
    n.setStep(1);
    n.setMode(HaNumber::Slider);
    n.setIcon("mdi:radar");
    n.setRestore(false);
    n.onCommand(&SyLd2410::gateCmd);
  }
#endif

  void begin() override {
    // Pull-down, wo der Chip ihn hat: ein abgefallener OUT-Draht liest dann „niemand da“ statt zu flattern
    if (out_ != NO_PIN) sy::inputWithPull(out_, 2);
    uart_.begin(BAUD, SyUart::C8N1, 256);
    core_.start(millis());
    started_ = true;
    noDataSaid_ = stallSaid_ = slowSaid_ = false;
    shown_ = 0;
  }
  void update(uint32_t now) override {
    if (!started_) return;
    // nur hier lesen (loop), höchstens 256 Byte je Zyklus (256000 Bd ≈ 25 Byte/ms, Rahmen 23 Byte, 10×/s)
    int n = uart_.available();
    if (n > 256) n = 256;
    while (n-- > 0) {
      auto got = parser_.feed((uint8_t)uart_.read());
      if (got == sy::LdParser::DATA) core_.onData(parser_.target(), now);
      else if (got == sy::LdParser::ACK) core_.onAck(parser_.ackCmd(), parser_.ackStatus(), parser_.ackData(), parser_.ackLen(), now);
    }
    core_.tick(now, [this](const uint8_t* f, size_t len) { uart_.write(f, len); });
    report(now);
#if SY_HA
    // ohne Daten „nicht verfügbar“ (Anwesenheit mit OUT-Pin bleibt verfügbar)
    const bool av = alive();
    if (out_ == NO_PIN) avail(haP_, av);
    avail(haM_, av);
    avail(haS_, av);
    avail(haMd_, av);
    avail(haSd_, av);
    // An/aus sofort (nur bei Wechsel), Entfernungen höchstens alle intervalMs
    if (haP_) haP_->setState(present());
    if (haM_) haM_->setState(moving());
    if (haS_) haS_->setState(still());
    if (now - distAt_ >= every_) {
      distAt_ = now;
      if (haMd_) haMd_->setValue((long)movingCm());
      if (haSd_) haSd_->setValue((long)stillCm());
    }
    // gelesene/gesetzte Einstellungen in HA zeigen
    uint32_t v = core_.readOk() + core_.setOk();
    if (core_.known() && v != shown_) {
      shown_ = v;
      // HA-Feld geht bis 3600 s; die HLK-App erlaubt mehr → anzeigen als 3600 und einmal loggen
      uint16_t h = core_.hold();
      if (h > HA_HOLD_MAX) {
        if (!holdSaid_) note("hold time from the HLK app above 3600 s - Home Assistant shows 3600");
        holdSaid_ = true;
        h = HA_HOLD_MAX;
      }
      if (haHold_) haHold_->setState(h);
      if (haGate_) haGate_->setState(core_.gate());
    }
#endif
  }
  /** OTA/Safe-Mode/Schlaf: UART freigeben; begin() startet neu. */
  void idle() override {
    if (started_) uart_.end();
    started_ = false;
#if SY_HA
    if (haP_) haP_->setState(false);
    if (haM_) haM_->setState(false);
    if (haS_) haS_->setState(false);
#endif
  }

private:
  SyUart& uart_;
  uint8_t out_;
  uint32_t every_;
  const char* name_;
  sy::LdParser parser_;
  sy::LdCore core_;
  bool started_ = false, noDataSaid_ = false, stallSaid_ = false, slowSaid_ = false, holdSaid_ = false;
  uint32_t shown_ = 0, failSaid_ = 0, timeoutSaid_ = 0, droppedSaid_ = 0, distAt_ = 0;
  SyLd2410* next_;
  static constexpr uint16_t HA_HOLD_MAX = 3600;
#if SY_HA
  HaBinarySensor *haP_ = nullptr, *haM_ = nullptr, *haS_ = nullptr;
  HaSensor *haMd_ = nullptr, *haSd_ = nullptr;
  HaNumber *haHold_ = nullptr, *haGate_ = nullptr;
#endif

  /** Daten zählen nur, solange sie frisch sind; im Konfig-Modus gilt der letzte Stand weiter. */
  bool alive() const { return core_.alive(millis()) || (core_.busy() && core_.target().state != sy::ld::NONE); }

  static SyLd2410*& first() {
    static SyLd2410* f = nullptr;
    return f;
  }
  /** Fehlende Daten und abgelehnte Einstellungen einmal ins Log. */
  void report(uint32_t now) {
    if (core_.noData(now) && !noDataSaid_) {
      noDataSaid_ = true;
      note("no data - wiring (TX/RX crossed?), 5 V, 256000 baud?");
    }
    // Daten kamen, bleiben aber aus: der Kern schickt „Konfig aus“ (Radar hängt im Konfig-Modus?) – einmal je Ausfall
    if (core_.stalled(now)) {
      if (!stallSaid_) note("data stopped - sending config mode off (radar stuck in config mode?)");
      stallSaid_ = true;
    } else stallSaid_ = false;
    if (core_.rescueSlow()) {
      if (!slowSaid_) note("still no data - trying config mode off every 60 s");
      slowSaid_ = true;
    } else slowSaid_ = false;
    if (core_.timeouts() != timeoutSaid_) {
      timeoutSaid_ = core_.timeouts();
      note("setting not accepted (no answer)");
    }
    if (core_.failed() != failSaid_) {
      failSaid_ = core_.failed();
      note("setting rejected by the radar (status not 0)");
    }
    if (core_.dropped() != droppedSaid_) {
      droppedSaid_ = core_.dropped();
      note("setting dropped - could not read the radar's current values first");
    }
  }
  void note(const char* what) {
    char m[96];
    snprintf(m, sizeof(m), "LD2410 %s: %s", name_, what);
    sy::ioNoteSend(m);
  }
#if SY_HA
  void dist(HaSensor* s, const char* icon) {
    s->setDeviceClass("distance");
    s->setUnit("cm");
    s->setStateClass("measurement");
    s->setPrecision(0);
    s->setIcon(icon);
    s->setAvailability(false);
  }
  static void avail(HaEntity* e, bool on) {
    if (e && e->isAvailable() != on) e->setAvailability(on);
  }
  static SyLd2410* find(const void* e) {
    for (SyLd2410* d = first(); d; d = d->next_)
      if (d->haHold_ == e || d->haGate_ == e) return d;
    return nullptr;
  }
  static void holdCmd(float v, HaNumber* n) {
    SyLd2410* d = find(n);
    if (!d || !(v >= 0 && v <= HA_HOLD_MAX)) return;  // auch NaN
    d->setHold((uint16_t)(v + 0.5f));
    n->setState(d->hold());
  }
  static void gateCmd(float v, HaNumber* n) {
    SyLd2410* d = find(n);
    if (!d || !(v >= sy::ld::GATE_MIN && v <= sy::ld::GATE_MAX)) return;  // auch NaN
    d->setMaxGate((uint8_t)(v + 0.5f));
    n->setState(d->maxGate());
  }
#endif
};
