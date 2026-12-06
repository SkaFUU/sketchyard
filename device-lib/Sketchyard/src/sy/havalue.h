// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// Baustein ha_values: Werte aus Home Assistant auf dem Gerät (die App liest HA und schickt sie retained
// über MQTT an sketchyard/<Gerät>/in/<Name>).
//
//   HaValue aussen("aussen");                 // derselbe Name wie im Baustein
//   if (aussen.valid() && aussen.toFloat() < 3.0) …
//   aussen.onChange([](HaValue* v) { … });
//
// - Text so, wie HA ihn zeigt ("21.5", "on", "home"); Puffer SY_HA_VALUE_LEN Byte (Standard 64, bis 255).
//   Längerer Text wird nie abgeschnitten: tooLong() = true, Text leer, valid() = false.
// - valid() = false, solange nichts kam, nach dem Löschen (leere Nachricht) und bei unavailable/unknown.
// - Jeder Wert wird übernommen, auch wenn er spät kommt (z. B. nach der Abgleich-Marke beim Aufwachen).
// - age(): ms seit dem letzten Wert. Ein retained Wert, der nach dem Neuverbinden unverändert wieder
//   kommt, setzt age() nicht zurück (er ist nicht neu).
// Kern ohne Netz-Abhängigkeit (Host-Test test/havalue_test.cpp), nur millis().
#include <Arduino.h>
#include <math.h>
#include <stdlib.h>
#include <string.h>

#ifndef SY_HA_VALUE_LEN
#define SY_HA_VALUE_LEN 64
#endif
#if SY_HA_VALUE_LEN < 1 || SY_HA_VALUE_LEN > 255
#error "Sketchyard ha_values: SY_HA_VALUE_LEN must be 1 to 255 (the app sends at most 255 bytes)"
#endif

class HaValue {
public:
  typedef void (*Callback)(HaValue* sender);

  explicit HaValue(const char* name) : name_(name) {
    buf_[0] = 0;
    next_ = head();
    head() = this;
  }
  ~HaValue() {
    for (HaValue** p = &head(); *p; p = &(*p)->next_)
      if (*p == this) {
        *p = next_;
        break;
      }
  }
  HaValue(const HaValue&) = delete;
  HaValue& operator=(const HaValue&) = delete;

  const char* name() const { return name_; }
  /** Text wie in HA; "" ohne Wert, nach dem Löschen und wenn zu lang. */
  const char* c_str() const { return buf_; }
  /** Ein brauchbarer Wert liegt vor (nicht unavailable/unknown, nicht zu lang). */
  bool valid() const { return has_ && !tooLong_ && strcmp(buf_, "unavailable") && strcmp(buf_, "unknown"); }
  /** Der letzte Text war länger als SY_HA_VALUE_LEN (größer stellen) – er wurde verworfen, nicht gekürzt. */
  bool tooLong() const { return tooLong_; }
  /** Zahl; NAN ohne gültigen Wert oder wenn der Text keine Zahl ist. */
  float toFloat() const {
    if (!valid()) return NAN;
    char* end;
    double d = strtod(buf_, &end);
    while (*end == ' ') end++;
    return end == buf_ || *end ? NAN : (float)d;
  }
  /** Ganzzahl (gerundet); def ohne gültigen Wert oder wenn der Text keine Zahl ist. */
  long toInt(long def = 0) const {
    float f = toFloat();
    return isnan(f) ? def : lroundf(f);
  }
  /** Ein-Zustand: on, true, 1, yes, home, open (Groß/klein egal). */
  bool isOn() const {
    if (!valid()) return false;
    static const char* const ON[] = {"on", "true", "1", "yes", "home", "open"};
    for (const char* s : ON)
      if (same(buf_, s)) return true;
    return false;
  }
  /** Text gleich s (Groß/klein egal), z. B. is("heat"). */
  bool is(const char* s) const { return valid() && same(buf_, s); }
  /** ms seit dem letzten Wert; 0xFFFFFFFF, solange nichts kam. */
  uint32_t age() const { return has_ ? millis() - at_ : 0xFFFFFFFFUL; }
  /** Aufruf bei jeder Änderung (Text, gelöscht, zu lang) – auch beim ersten Wert; aus node.loop(),
   *  nie mitten im Empfang. Mehrere Änderungen zwischen zwei Durchläufen = ein Aufruf mit dem neuesten. */
  void onChange(Callback cb) { cb_ = cb; }

  /** Nachricht für <Name> (ohne Präfix) an alle HaValue dieses Namens. */
  static void deliver(const char* name, const char* payload, bool retained) {
    for (HaValue* v = head(); v; v = v->next_)
      if (!strcmp(v->name_, name)) v->take(payload, retained);
  }
  /** onChange-Aufrufe für alles, was sich seit dem letzten Mal geändert hat (aus node.loop(), erst
   *  nach setup(): ein Wert, der schon während begin() kam, löst onChange danach noch aus). */
  static void poll() {
    for (HaValue* v = head(); v; v = v->next_)
      if (v->pending_) {
        v->pending_ = false;
        if (v->cb_) v->cb_(v);
      }
  }

private:
  const char* name_;
  HaValue* next_ = nullptr;
  Callback cb_ = nullptr;
  uint32_t at_ = 0;  // millis() des letzten Werts (gilt nur mit has_)
  bool has_ = false, tooLong_ = false, pending_ = false;
  char buf_[SY_HA_VALUE_LEN + 1];

  static HaValue*& head() {
    static HaValue* h = nullptr;
    return h;
  }
  static bool same(const char* a, const char* b) {
    for (; *a && *b; a++, b++)
      if (lower(*a) != lower(*b)) return false;
    return *a == *b;
  }
  static char lower(char c) { return c >= 'A' && c <= 'Z' ? c + 32 : c; }

  void take(const char* p, bool retained) {
    size_t n = strlen(p);
    bool has = n > 0, tl = n > SY_HA_VALUE_LEN;
    const char* text = tl ? "" : p;
    bool changed = has != has_ || tl != tooLong_ || strcmp(text, buf_);
    if (has && (changed || !retained)) at_ = millis();  // gelöscht: age() wie nie gekommen
    if (!changed) return;
    has_ = has;
    tooLong_ = tl;
    memcpy(buf_, text, strlen(text) + 1);
    pending_ = true;
  }
};

namespace sy {

/** Weiche für den Baustein: Präfix sketchyard/<id>/in/ erkennen, Abo-Topic bauen. */
class HaValues {
public:
  /** id = SKETCHYARD_ID. Passt sketchyard/<id>/in/# nicht in den Puffer, bleibt der Baustein aus. */
  void begin(const char* id) {
    int n = snprintf(pre_, sizeof(pre_), "sketchyard/%s/in/", id);
    len_ = n > 0 && (size_t)n + 2 <= sizeof(pre_) ? (size_t)n : 0;
    if (!len_) pre_[0] = 0;
  }
  /** Abo: sketchyard/<id>/in/# (nullptr, wenn begin() fehlschlug). */
  const char* subTopic() {
    if (!len_) return nullptr;
    memcpy(sub_, pre_, len_);
    sub_[len_] = '#';
    sub_[len_ + 1] = 0;
    return sub_;
  }
  /** true = Nachricht gehörte zum Baustein (verteilt oder verworfen). */
  bool message(const char* topic, const char* payload, bool retained) {
    if (!len_ || strncmp(topic, pre_, len_)) return false;
    HaValue::deliver(topic + len_, payload, retained);  // unbekannte Namen/Unterebenen: keiner passt
    return true;
  }

private:
  char pre_[72] = "", sub_[72] = "";
  size_t len_ = 0;
};

}  // namespace sy
