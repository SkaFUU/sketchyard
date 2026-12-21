// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// SY_WATCH: Live-Wertetabelle in der App (wie „Beobachten“ in TIA). Variablen im Sketch anmelden:
//   float pegel;      SY_WATCH(pegel, "Pegel");                    // nur lesen
//   int sollwert = 50; SY_WATCH_RW(sollwert, "Sollwert", 0, 100);  // aus der App schreibbar (Grenzen am Gerät)
// Nur globale oder static Variablen (die Adresse muss gültig bleiben). Keine Passwörter/Schlüssel:
// die Werte gehen im Klartext über MQTT.
//
// Ablauf (Topics unter sketchyard/<gerät>/dev/):
//   watch/set  ← {"on":60}  (s, 0 = aus, max. 120; „full“:1 = Liste und alle Werte neu senden)
//   watch/meta → {"total":N,"from":i,"items":[{"n":"Pegel","t":"f32","rw":false}, …]}  (in Stücken)
//   watch      → {"Pegel":12.5,"Sollwert":42}  nur Geänderte, höchstens 2×/s, nicht retained
//   watch/w    ← {"n":"Sollwert","v":42,"u":"admin"}   nur RW-Variablen, Grenzen prüft das Gerät
//   watch/ack  → {"n":"Sollwert","ok":true} bzw. {"n":…,"ok":false,"err":"range"}
// Plattformunabhängig (Host-Tests): Zeit und Senden kommen von außen.
#include <ctype.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <math.h>
#include <type_traits>

#ifndef SY_WATCH_MAX
#define SY_WATCH_MAX 32
#endif

namespace sy {
namespace watch {

enum class Type : uint8_t { Bool, I8, U8, I16, U16, I32, U32, I64, U64, F32, F64, Str };

inline const char* typeName(Type t) {
  static const char* const N[] = {"bool", "i8", "u8", "i16", "u16", "i32", "u32", "i64", "u64", "f32", "f64", "str"};
  return N[(uint8_t)t];
}

struct Item {
  const char* name;
  void* p;
  Item* next;
  float mn, mx;    // nur rw
  uint32_t last;   // zuletzt gesendet (Bitmuster bzw. Prüfsumme)
  Type type;
  uint8_t len;     // Str: Puffergröße (max. 255)
  bool rw, sent;
};

struct List {
  Item* head = nullptr;
  Item* tail = nullptr;
  uint8_t n = 0;
  uint16_t dropped = 0;  // mehr als SY_WATCH_MAX
  const char* longName = nullptr;  // erster zu langer Name (nicht angemeldet)
};
/** Längster Name (Zeichen); längere werden nicht angemeldet (Warnung im Log). */
constexpr size_t WATCH_NAME_MAX = 39;
/** Text-Variablen: angezeigt werden höchstens so viele Zeichen (Rest abgeschnitten). */
constexpr size_t WATCH_TEXT_MAX = 32;
inline List& list() {
  static List l;
  return l;
}
inline uint8_t count() { return list().n; }
inline Item* first() { return list().head; }

inline void add(Item& it) {
  List& l = list();
  if (!it.name || !*it.name || strlen(it.name) > WATCH_NAME_MAX) {
    if (!l.longName) l.longName = it.name ? it.name : "";
    return;
  }
  if (l.n >= SY_WATCH_MAX) {
    if (l.dropped < 0xFFFF) l.dropped++;
    return;
  }
  it.next = nullptr;
  if (l.tail) l.tail->next = &it;
  else l.head = &it;
  l.tail = &it;
  l.n++;
}

/** Doppelter Name (erster gefundener) oder nullptr. */
inline const char* duplicate() {
  for (Item* a = first(); a; a = a->next)
    for (Item* b = a->next; b; b = b->next)
      if (!strcmp(a->name, b->name)) return a->name;
  return nullptr;
}

template <class T>
struct DepFalse {
  static constexpr bool v = false;
};

template <class T>
constexpr Type typeOf() {
  using U = typename std::remove_cv<T>::type;
  static_assert(std::is_same<U, bool>::value || std::is_integral<U>::value || std::is_floating_point<U>::value,
                "SY_WATCH: only bool, integer, float/double variables or char arrays");
  return std::is_same<U, bool>::value          ? Type::Bool
         : std::is_floating_point<U>::value    ? (sizeof(U) == 4 ? Type::F32 : Type::F64)
         : sizeof(U) == 1                      ? (std::is_signed<U>::value ? Type::I8 : Type::U8)
         : sizeof(U) == 2                      ? (std::is_signed<U>::value ? Type::I16 : Type::U16)
         : sizeof(U) == 4                      ? (std::is_signed<U>::value ? Type::I32 : Type::U32)
                                               : (std::is_signed<U>::value ? Type::I64 : Type::U64);
}

/** Anmeldung (über SY_WATCH / SY_WATCH_RW). */
struct Reg {
  Item it;
  template <class T>
  Reg(T& v, const char* name) {
    init((void*)&v, name, typeOf<T>(), 0, false, 0, 0);
  }
  template <size_t N>
  Reg(char (&v)[N], const char* name) {
    static_assert(N >= 1, "SY_WATCH: empty char array");
    init((void*)v, name, Type::Str, N > 255 ? 255 : (uint8_t)N, false, 0, 0);
  }
  template <class T>
  Reg(T& v, const char* name, float mn, float mx) {
    init((void*)&v, name, typeOf<T>(), 0, true, mn, mx);
  }
  template <size_t N>
  Reg(char (&)[N], const char*, float, float) {
    static_assert(DepFalse<char[N]>::v, "SY_WATCH_RW: text (char arrays) can only be watched, not written - use SY_WATCH");
  }

private:
  void init(void* p, const char* name, Type t, uint8_t len, bool rw, float mn, float mx) {
    it.name = name;
    it.p = p;
    it.next = nullptr;
    it.mn = mn;
    it.mx = mx;
    it.last = 0;
    it.type = t;
    it.len = len;
    it.rw = rw;
    it.sent = false;
    add(it);
  }
};

// ---------- Werte lesen/schreiben ----------
inline double num(const Item& it) {
  switch (it.type) {
    case Type::Bool: return *(volatile bool*)it.p ? 1 : 0;
    case Type::I8: return *(volatile int8_t*)it.p;
    case Type::U8: return *(volatile uint8_t*)it.p;
    case Type::I16: return *(volatile int16_t*)it.p;
    case Type::U16: return *(volatile uint16_t*)it.p;
    case Type::I32: return *(volatile int32_t*)it.p;
    case Type::U32: return *(volatile uint32_t*)it.p;
    case Type::I64: return (double)*(volatile int64_t*)it.p;
    case Type::U64: return (double)*(volatile uint64_t*)it.p;
    case Type::F32: return *(volatile float*)it.p;
    case Type::F64: return *(volatile double*)it.p;
    default: return 0;
  }
}

/** Länge des Textes im Puffer (ohne Endnull über die Puffergröße hinaus zu lesen), höchstens WATCH_TEXT_MAX. */
inline size_t strLen(const Item& it) {
  const char* s = (const char*)it.p;
  size_t n = 0;
  while (n < it.len && n < WATCH_TEXT_MAX && s[n]) n++;
  return n;
}

/** Fingerabdruck des aktuellen Werts (Änderungserkennung). */
inline uint32_t stamp(const Item& it) {
  switch (it.type) {
    case Type::Str: {
      uint32_t h = 2166136261u;
      const uint8_t* s = (const uint8_t*)it.p;
      for (size_t i = 0, n = strLen(it); i < n; i++) h = (h ^ s[i]) * 16777619u;
      return h;
    }
    case Type::F32: {
      float f = *(volatile float*)it.p;
      uint32_t b;
      memcpy(&b, &f, 4);
      return b;
    }
    case Type::F64: {
      double d = *(volatile double*)it.p;
      uint64_t b;
      memcpy(&b, &d, 8);
      return (uint32_t)b ^ (uint32_t)(b >> 32);
    }
    case Type::I64:
    case Type::U64: {
      uint64_t b = *(volatile uint64_t*)it.p;
      return (uint32_t)b ^ (uint32_t)(b >> 32) * 31u;
    }
    default: {
      double v = num(it);
      return (uint32_t)(int64_t)v;
    }
  }
}

/** JSON-Text (ohne Anführungszeichen) anhängen; Steuerzeichen als \u00XX. -1 = passt nicht. */
inline int esc(char* out, size_t cap, const char* s, size_t len) {
  size_t n = 0;
  for (size_t i = 0; i < len; i++) {
    uint8_t c = (uint8_t)s[i];
    if (c == '"' || c == '\\') {
      if (n + 2 >= cap) return -1;
      out[n++] = '\\';
      out[n++] = (char)c;
    } else if (c < 0x20) {
      if (n + 6 >= cap) return -1;
      n += (size_t)snprintf(out + n, cap - n, "\\u%04x", c);
    } else {
      if (n + 1 >= cap) return -1;
      out[n++] = (char)c;
    }
  }
  if (n >= cap) return -1;
  out[n] = 0;
  return (int)n;
}

/** Wert als JSON (Zahl, true/false, "Text"; NaN/∞ → null). -1 = passt nicht. */
inline int value(char* out, size_t cap, const Item& it) {
  int n;
  switch (it.type) {
    case Type::Bool: n = snprintf(out, cap, "%s", *(volatile bool*)it.p ? "true" : "false"); break;
    case Type::F32:
    case Type::F64: {
      double d = num(it);
      n = isfinite(d) ? snprintf(out, cap, it.type == Type::F32 ? "%.7g" : "%.15g", d) : snprintf(out, cap, "null");
      break;
    }
    case Type::I64: n = snprintf(out, cap, "%lld", (long long)*(volatile int64_t*)it.p); break;
    case Type::U64: n = snprintf(out, cap, "%llu", (unsigned long long)*(volatile uint64_t*)it.p); break;
    case Type::U8:
    case Type::U16:
    case Type::U32: n = snprintf(out, cap, "%lu", (unsigned long)num(it)); break;
    case Type::Str: {
      if (cap < 3) return -1;
      out[0] = '"';
      int e = esc(out + 1, cap - 2, (const char*)it.p, strLen(it));
      if (e < 0 || (size_t)e + 2 >= cap) return -1;
      out[e + 1] = '"';
      out[e + 2] = 0;
      return e + 2;
    }
    default: n = snprintf(out, cap, "%ld", (long)num(it)); break;
  }
  return (n < 0 || (size_t)n >= cap) ? -1 : n;
}

// ---------- kleine JSON-Leser für die eingehenden Befehle ----------
/** Zeiger auf den Wert zum Schlüssel key (nur oberste Ebene, flache Objekte) oder nullptr. */
inline const char* ws(const char* p) {
  while (*p == ' ' || *p == '\t' || *p == '\r' || *p == '\n') p++;
  return p;
}
/** Hinter das Ende eines JSON-Texts ("…"), p zeigt auf das öffnende ". nullptr = unvollständig. */
inline const char* skipStr(const char* p) {
  for (p++; *p && *p != '"'; p += (*p == '\\' && p[1]) ? 2 : 1) {
  }
  return *p ? p + 1 : nullptr;
}
inline const char* field(const char* js, const char* key) {
  size_t kl = strlen(key);
  const char* p = ws(js);
  if (*p != '{') return nullptr;
  for (p = ws(p + 1); *p == '"';) {
    const char* k = p + 1;
    const char* e = skipStr(p);
    if (!e) return nullptr;
    p = ws(e);
    if (*p != ':') return nullptr;
    p = ws(p + 1);
    if ((size_t)(e - 1 - k) == kl && !strncmp(k, key, kl)) return p;
    if (*p == '"') {
      p = skipStr(p);
      if (!p) return nullptr;
    } else {
      if (*p == '{' || *p == '[') return nullptr;  // nur flache Objekte
      while (*p && *p != ',' && *p != '}') p++;
    }
    p = ws(p);
    if (*p != ',') return nullptr;
    p = ws(p + 1);
  }
  return nullptr;
}

/** Text-Wert lesen (\" und \\ aufgelöst). false = fehlt/zu lang. Steuerzeichen werden zu '?'
 *  (der Text landet im Log: keine eingeschleusten Zeilen). */
inline bool fieldStr(const char* js, const char* key, char* out, size_t cap) {
  const char* v = field(js, key);
  if (!v || *v != '"') return false;
  size_t n = 0;
  for (v++; *v && *v != '"'; v++) {
    char c = *v;
    if (c == '\\') {
      v++;
      if (!*v) return false;
      c = *v;
      if (c == 'u')  // \uXXXX: nicht aufgelöst, ein '?'
        for (int k = 0; k < 4 && isxdigit((unsigned char)v[1]); k++) v++;
      if (c == 'n' || c == 'r' || c == 't' || c == 'b' || c == 'f' || c == 'u') c = '?';
    }
    if ((unsigned char)c < 0x20 || c == 0x7f) c = '?';
    if (n + 1 >= cap) return false;
    out[n++] = c;
  }
  if (*v != '"') return false;
  out[n] = 0;
  return true;
}

/** Zahl oder true/false lesen. */
inline bool fieldNum(const char* js, const char* key, double& out) {
  const char* v = field(js, key);
  if (!v) return false;
  if (!strncmp(v, "true", 4)) {
    out = 1;
    return true;
  }
  if (!strncmp(v, "false", 5)) {
    out = 0;
    return true;
  }
  char* e;
  out = strtod(v, &e);
  return e != v && isfinite(out);
}

// ---------- Ablauf ----------
enum class Err : uint8_t { Ok, Off, Bad, Unknown, ReadOnly, Type, Range };
inline const char* errName(Err e) {
  static const char* const N[] = {"", "off", "bad", "unknown", "read_only", "type", "range"};
  return N[(uint8_t)e];
}

class Watch {
public:
  static constexpr uint32_t MIN_GAP_MS = 500;  // höchstens 2× pro Sekunde
  static constexpr uint32_t MAX_ON_S = 120;
  static constexpr size_t CHUNK = 256;  // eine Nachricht (ohne Topic)

  bool active() const { return on_; }

  /** watch/set: {"on":60} – ein/aus, Ablauf in s ab jetzt. "full":1 = alles neu senden. */
  void set(const char* payload, uint32_t now) {
    double s = 0, full = 0;
    if (!fieldNum(payload, "on", s)) return;
    fieldNum(payload, "full", full);
    if (s <= 0) {
      on_ = false;
      return;
    }
    if (s > MAX_ON_S) s = MAX_ON_S;
    until_ = now + (uint32_t)(s * 1000);
    if (!on_ || full) restart();
    on_ = true;
  }

  /** In jedem Durchlauf: Ablauf prüfen, Liste und geänderte Werte senden. pub(sub, payload) → bool. */
  template <class Pub>
  void loop(uint32_t now, Pub pub) {
    if (!on_) return;
    if ((int32_t)(now - until_) >= 0) {
      on_ = false;
      return;
    }
    if (sentAny_ && now - lastSend_ < MIN_GAP_MS) return;
    bool did = false;
    if (meta_) {
      if (!sendMeta(pub)) return;  // Verbindung weg: beim nächsten Mal erneut
      meta_ = false;
      did = true;
    }
    if (!sendValues(pub)) return;
    did = did || valuesSent_;
    if (did) {
      lastSend_ = now;
      sentAny_ = true;
    }
  }

  struct Result {
    Err err;
    const Item* it;
    char name[40];
    char old_[48];
    char new_[48];
    char who[25];
  };

  /** watch/w: {"n":"Sollwert","v":42,"u":"admin"} – setzt nur RW-Variablen innerhalb der Grenzen. */
  Result write(const char* payload) const {
    Result r{};
    r.err = Err::Bad;
    if (!fieldStr(payload, "n", r.name, sizeof r.name)) return r;
    if (!fieldStr(payload, "u", r.who, sizeof r.who)) strcpy(r.who, "?");
    if (!on_) {
      r.err = Err::Off;
      return r;
    }
    Item* it = nullptr;
    for (Item* i = first(); i; i = i->next)
      if (!strcmp(i->name, r.name)) {
        it = i;
        break;
      }
    r.it = it;
    if (!it) {
      r.err = Err::Unknown;
      return r;
    }
    if (!it->rw) {
      r.err = Err::ReadOnly;
      return r;
    }
    double v;
    if (!fieldNum(payload, "v", v)) {
      r.err = Err::Type;
      return r;
    }
    if (!fits(*it, v)) {
      r.err = v != floor(v) && it->type != Type::F32 && it->type != Type::F64 ? Err::Type : Err::Range;
      return r;
    }
    value(r.old_, sizeof r.old_, *it);
    store(*it, v);
    value(r.new_, sizeof r.new_, *it);
    r.err = Err::Ok;
    return r;
  }

  /** Antwort für watch/ack. */
  static int ack(char* out, size_t cap, const Result& r) {
    char n[48];
    if (esc(n, sizeof n, r.name, strlen(r.name)) < 0) n[0] = 0;
    if (r.err == Err::Ok) return snprintf(out, cap, "{\"n\":\"%s\",\"ok\":true,\"v\":%s}", n, r.new_);
    return snprintf(out, cap, "{\"n\":\"%s\",\"ok\":false,\"err\":\"%s\"}", n, errName(r.err));
  }

  /** Grenzen und Typ (ganzzahlig, Wertebereich) – ohne zu schreiben. */
  static bool fits(const Item& it, double v) {
    if (!isfinite(v)) return false;
    if (it.type == Type::Bool) return v == 0 || v == 1;
    if (v < it.mn || v > it.mx) return false;
    if (it.type == Type::F32 || it.type == Type::F64) return true;
    if (v != floor(v)) return false;
    switch (it.type) {
      case Type::I8: return v >= -128 && v <= 127;
      case Type::U8: return v >= 0 && v <= 255;
      case Type::I16: return v >= -32768 && v <= 32767;
      case Type::U16: return v >= 0 && v <= 65535;
      case Type::I32: return v >= -2147483648.0 && v <= 2147483647.0;
      case Type::U32: return v >= 0 && v <= 4294967295.0;
      case Type::I64: return v >= -9.2e18 && v <= 9.2e18;
      case Type::U64: return v >= 0 && v <= 1.8e19;
      default: return false;
    }
  }

private:
  bool on_ = false, meta_ = false, sentAny_ = false, valuesSent_ = false;
  uint32_t until_ = 0, lastSend_ = 0;

  void restart() {
    meta_ = true;
    sentAny_ = false;
    for (Item* i = first(); i; i = i->next) i->sent = false;
  }

  static void store(Item& it, double v) {
    switch (it.type) {
      case Type::Bool: *(volatile bool*)it.p = v != 0; break;
      case Type::I8: *(volatile int8_t*)it.p = (int8_t)v; break;
      case Type::U8: *(volatile uint8_t*)it.p = (uint8_t)v; break;
      case Type::I16: *(volatile int16_t*)it.p = (int16_t)v; break;
      case Type::U16: *(volatile uint16_t*)it.p = (uint16_t)v; break;
      case Type::I32: *(volatile int32_t*)it.p = (int32_t)v; break;
      case Type::U32: *(volatile uint32_t*)it.p = (uint32_t)v; break;
      case Type::I64: *(volatile int64_t*)it.p = (int64_t)v; break;
      case Type::U64: *(volatile uint64_t*)it.p = (uint64_t)v; break;
      case Type::F32: *(volatile float*)it.p = (float)v; break;
      case Type::F64: *(volatile double*)it.p = v; break;
      default: break;
    }
  }

  template <class Pub>
  bool sendMeta(Pub& pub) {
    char b[CHUNK];
    uint8_t idx = 0;
    Item* i = first();
    do {
      int n = snprintf(b, sizeof b, "{\"total\":%u,\"from\":%u,\"items\":[", (unsigned)count(), (unsigned)idx);
      bool any = false;
      while (i) {
        char e[160], nm[80];
        if (esc(nm, sizeof nm, i->name, strlen(i->name)) < 0) strcpy(nm, "?");
        int m;
        if (i->rw)
          m = snprintf(e, sizeof e, "%s{\"n\":\"%s\",\"t\":\"%s\",\"rw\":true,\"min\":%.7g,\"max\":%.7g}", any ? "," : "", nm, typeName(i->type), (double)i->mn, (double)i->mx);
        else
          m = snprintf(e, sizeof e, "%s{\"n\":\"%s\",\"t\":\"%s\",\"rw\":false}", any ? "," : "", nm, typeName(i->type));
        if (m < 0 || (size_t)m >= sizeof e) m = 0;
        if ((size_t)(n + m + 3) > sizeof b) {
          if (!any) {  // einzelner Eintrag zu groß: auslassen
            i = i->next;
            idx++;
            continue;
          }
          break;
        }
        memcpy(b + n, e, (size_t)m);
        n += m;
        any = true;
        i = i->next;
        idx++;
      }
      b[n++] = ']';
      b[n++] = '}';
      b[n] = 0;
      if (!pub("watch/meta", b)) return false;
    } while (i);
    return true;
  }

  template <class Pub>
  bool flush(Pub& pub, char* b, int& n) {
    b[n++] = '}';
    b[n] = 0;
    n = 0;
    if (!pub("watch", b)) {
      for (Item* i = first(); i; i = i->next) i->sent = false;  // Verbindung weg: beim nächsten Mal alles
      return false;
    }
    valuesSent_ = true;
    return true;
  }

  template <class Pub>
  bool sendValues(Pub& pub) {
    valuesSent_ = false;
    char b[CHUNK];
    int n = 0;
    for (Item* i = first(); i; i = i->next) {
      uint32_t s = stamp(*i);
      if (i->sent && s == i->last) continue;
      i->sent = true;
      i->last = s;
      char nm[80], v[CHUNK - 90];
      if (esc(nm, sizeof nm, i->name, strlen(i->name)) < 0 || value(v, sizeof v, *i) < 0) continue;  // passt nicht: auslassen
      char e[CHUNK];
      int m = snprintf(e, sizeof e, "\"%s\":%s", nm, v);
      if (m < 0 || (size_t)m + 3 >= sizeof b) continue;
      if (n && (size_t)(n + m + 2) >= sizeof b && !flush(pub, b, n)) return false;  // voll: abschicken
      b[n] = n ? ',' : '{';
      n++;
      memcpy(b + n, e, (size_t)m);
      n += m;
    }
    return !n || flush(pub, b, n);
  }
};

}  // namespace watch
}  // namespace sy
