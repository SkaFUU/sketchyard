// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// Gemeinsame Basis der Sensoren in der Pin-Tabelle (DS18B20, DHT22, BME280, BMP280, SHT3x).
// Messen ohne Blockieren: update() startet alle intervalMs eine Messung und fragt sie in den
// folgenden Zyklen ab. Werte: t() °C, h() %, p() hPa – NAN ohne Messwert.
// Nach 3 Fehlmessungen hintereinander: ok() = false, Werte NAN, HA-Entitäten „nicht verfügbar“.
#include "../SketchyardIO.h"
#include <math.h>

class SySensor : public sy::IoItem {
public:
  SySensor(uint8_t pin, uint32_t intervalMs) : IoItem(pin), every_(intervalMs) {}

  /** Temperatur °C, Feuchte %, Luftdruck hPa (wie die Sensor-Module) */
  float t() const { return t_; }
  float h() const { return h_; }
  float p() const { return p_; }
  // veraltet (bis 0.22): bleiben für bestehende Sketche, neu bitte t()/h()/p()
  float temperature() const { return t_; }
  float humidity() const { return h_; }
  float pressure() const { return p_; }
  /** Hauptwert = Temperatur */
  float value() const { return t_; }
  operator float() const { return t_; }
  /** Letzte Messung gültig? */
  bool ok() const { return ok_; }
  /** Fehlmessungen hintereinander */
  uint8_t errors() const { return fails_; }
  /** Korrektur der Temperatur (°C, wird addiert). */
  void setOffset(float dT) { off_ = dT; }
  void setInterval(uint32_t ms) { every_ = ms; }
  void setPrecision(int8_t p) { prec_ = p; }

#if SY_HA
  void attachT(HaSensor& s) { haT_ = &prep(s, "temperature", "\xC2\xB0" "C", prec_ >= 0 ? prec_ : 1); }
  void attachH(HaSensor& s) { haH_ = &prep(s, "humidity", "%", 0); }
  void attachP(HaSensor& s) { haP_ = &prep(s, "atmospheric_pressure", "hPa", 1); }
#endif

  void update(uint32_t now) override {
    if (!run_) {
      uint32_t wait = fails_ && every_ > RETRY_MS ? RETRY_MS : every_;
      if (started_ && now - at_ < wait) return;
      started_ = run_ = first_ = true;
      at_ = now;
    }
    int8_t r = measure(now, first_);
    first_ = false;
    if (r == 0) return;  // läuft noch
    run_ = false;
    if (r > 0) {
      fails_ = 0;
      ok_ = true;
#if SY_HA
      report(haT_, t_);
      report(haH_, h_);
      report(haP_, p_);
#endif
      return;
    }
    if (fails_ < 255) fails_++;
    if (fails_ == FAIL_LIMIT) {
      ok_ = false;
      t_ = h_ = p_ = NAN;
#if SY_HA
      HaSensor* const all[] = {haT_, haH_, haP_};
      for (HaSensor* s : all)
        if (s) s->setAvailability(false);
#endif
    }
  }

protected:
  static constexpr uint8_t FAIL_LIMIT = 3;
  static constexpr uint32_t RETRY_MS = 2500;
  float t_ = NAN, h_ = NAN, p_ = NAN, off_ = 0;
  int8_t prec_ = -1;
  /** Messung: first=true beim Start. Rückgabe 0 = läuft, 1 = Werte da (got()), -1 = Fehler. */
  virtual int8_t measure(uint32_t now, bool first) = 0;
  /** Neue Werte übernehmen (NAN = gibt es bei diesem Sensor nicht). */
  int8_t got(float t, float h = NAN, float p = NAN) {
    if (isnan(t) || t < -55 || t > 125) return -1;
    if (!isnan(h) && (h < 0 || h > 100)) return -1;
    if (!isnan(p) && (p < 300 || p > 1100)) return -1;
    t_ = t + off_;
    h_ = h;
    p_ = p;
    return 1;
  }

private:
  uint32_t every_, at_ = 0;
  uint8_t fails_ = 0;
  bool ok_ = false, run_ = false, first_ = false, started_ = false;
#if SY_HA
  HaSensor *haT_ = nullptr, *haH_ = nullptr, *haP_ = nullptr;
  static HaSensor& prep(HaSensor& s, const char* cls, const char* unit, int8_t prec) {
    s.setDeviceClass(cls);
    s.setUnit(unit);
    s.setStateClass("measurement");
    s.setPrecision(prec);
    // Eigene Verfügbarkeit schon in der Discovery – sonst kennt HA sie nicht und zeigt bei einem
    // fehlenden Fühler den letzten Wert statt „nicht verfügbar“
    s.setAvailability(true);
    return s;
  }
  void report(HaSensor* s, float v) {
    if (!s || isnan(v)) return;
    if (!s->isAvailable()) s->setAvailability(true);
    s->setValue(v);
  }
#endif
};
