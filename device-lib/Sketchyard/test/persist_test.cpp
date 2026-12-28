// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
// Host-Test dauerhafte Variablen (sy/persist.h): Laden, gebündeltes Sichern, Version/CRC, Text, Dauertest.
//   g++ -std=gnu++17 -Wall -Wextra -I../src persist_test.cpp -o /tmp/persist_test && /tmp/persist_test
#include <stdio.h>
#include <map>
#include <string>
#include <vector>
#include "sy/persist.h"

static int fails = 0, checks = 0;
#define CHECK(c)                                            \
  do {                                                      \
    checks++;                                               \
    if (!(c)) {                                             \
      fails++;                                              \
      printf("FEHLER %s:%d: %s\n", __FILE__, __LINE__, #c); \
    }                                                       \
  } while (0)

// Flash-Ersatz: Datensätze je Schlüssel, Schreibzähler, abschaltbar
static std::map<uint32_t, std::vector<uint8_t>> flash;
static int flashWrites = 0;
static bool flashBroken = false;
static int fRead(uint32_t tag, uint8_t* buf, size_t cap) {
  auto it = flash.find(tag);
  if (it == flash.end()) return -1;
  if (it->second.size() > cap) return 0;
  memcpy(buf, it->second.data(), it->second.size());
  return (int)it->second.size();
}
static bool fWrite(uint32_t tag, const uint8_t* buf, size_t n) {
  if (flashBroken) return false;
  flash[tag].assign(buf, buf + n);
  flashWrites++;
  return true;
}

// String-Ersatz für PText
struct Str {
  std::string s;
  Str(const char* c = "") : s(c) {}
  Str& operator=(const char* c) {
    s = c;
    return *this;
  }
  Str& operator+=(const char* c) {
    s += c;
    return *this;
  }
  size_t length() const { return s.size(); }
  const char* c_str() const { return s.c_str(); }
};

using sy::PItem;
template <class T>
static sy::PVar<T>& var(const char* k, T init, uint8_t ver = 1) {
  return *new sy::PVar<T>(k, init, ver);  // bleibt angemeldet (wie globale Variablen)
}

/** Neustart nachbilden: bisherige Variablen sind im neuen Lauf nicht angelegt (sonst doppelter Schlüssel). */
struct Reboot {
  PItem* old = PItem::first();
  Reboot() { PItem::first() = nullptr; }
  ~Reboot() { PItem::first() = old; }
};

struct Cfg {
  int16_t a;
  bool b;
  float f;
};

int main() {
  sy::pStore() = {&fRead, &fWrite};

  // 1) neu: Startwert, ohne Änderung nie schreiben
  auto& z = var<uint32_t>("zaehler", 7);
  CHECK(z.get() == 7 && z.from() == PItem::From::New);
  for (uint32_t t = 0; t < 600000; t += 1000) z.tick(t);
  CHECK(flashWrites == 0 && z.writes() == 0);

  // 2) Änderung: erst nach dem Intervall (60 s), viele Änderungen → ein Schreibvorgang
  z.tick(1000000);
  z = 8;
  z.tick(1000100);
  ++z;
  z += 5;
  z.tick(1030000);
  CHECK(flashWrites == 0);
  z.tick(1060099);
  CHECK(flashWrites == 0);
  z.tick(1060100);
  CHECK(flashWrites == 1 && z.writes() == 1 && z.get() == 14);
  z.tick(1200000);
  CHECK(flashWrites == 1);  // unverändert

  // 3) „Neustart“: neue Variable mit gleichem Schlüssel liest 14
  {
    Reboot r;
    sy::PVar<uint32_t> z2("zaehler", 0);
    CHECK(z2.get() == 14 && z2.from() == PItem::From::Flash);
  }

  // 4) zurück auf den gespeicherten Wert vor Ablauf → kein Schreiben
  z = 99;
  z.tick(2000000);
  z = 14;
  z.tick(2070000);
  CHECK(flashWrites == 1);

  // 5) save(): sofort (vor Neustart/OTA), nur wenn geändert
  z = 15;
  CHECK(z.save() && flashWrites == 2);
  CHECK(z.save() && flashWrites == 2);

  // 6) Version erhöht → alter Datensatz gilt nicht, Startwert
  {
    Reboot r;
    sy::PVar<uint32_t> z3("zaehler", 3, 2);
    CHECK(z3.get() == 3 && z3.from() == PItem::From::Reset);
  }
  // anderer Typ (andere Länge) → Startwert
  {
    Reboot r;
    sy::PVar<uint16_t> z4("zaehler", 4);
    CHECK(z4.get() == 4 && z4.from() == PItem::From::Reset);
  }
  // 7) kaputter Datensatz (CRC) → Startwert
  flash[sy::pHash("zaehler")].back() ^= 0x01;
  {
    Reboot r;
    sy::PVar<uint32_t> z5("zaehler", 5);
    CHECK(z5.get() == 5 && z5.from() == PItem::From::Reset);
  }
  flash[sy::pHash("zaehler")].resize(3);  // abgeschnitten
  {
    Reboot r;
    sy::PVar<uint32_t> z6("zaehler", 6);
    CHECK(z6.get() == 6 && z6.from() == PItem::From::Reset);
  }

  // 8) Struktur: Feldänderung über -> wird erkannt
  auto& c = var<Cfg>("cfg", Cfg{1, false, 2.5f});
  c.tick(0);
  c->a = 42;
  c->b = true;
  c.tick(1000);
  c.tick(61000);
  {
    Reboot r;
    sy::PVar<Cfg> c2("cfg", Cfg{0, false, 0});
    CHECK(c2.get().a == 42 && c2.get().b && c2.get().f == 2.5f);
  }

  // 9) float, bool, eigenes Intervall
  auto& f = var<float>("soll", 21.5f);
  f.setInterval(10);
  f = 22.0f;
  f.tick(0);
  f.tick(9999);
  int w = flashWrites;
  CHECK(f.writes() == 0);
  f.tick(10000);
  CHECK(f.writes() == 1 && flashWrites == w + 1);
  auto& b = var<bool>("an", false);
  b = true;
  CHECK(b.save());
  {
    Reboot r;
    sy::PVar<bool> b2("an", false);
    CHECK(b2.get() == true);
  }

  // 10) Text: speichern, laden, leerer Text, zu lang → failed, kein Schreiben
  auto& s = *new sy::PText<Str>("name", "Pumpe");
  CHECK(std::string(s.c_str()) == "Pumpe" && s.from() == PItem::From::New);
  s = "Brunnen";
  s += " 2";
  CHECK(s.save());
  {
    Reboot r;
    sy::PText<Str> s2("name", "x");
    CHECK(std::string(s2.c_str()) == "Brunnen 2" && s2.from() == PItem::From::Flash);
  }
  s = "";
  CHECK(s.save());
  {
    Reboot r;
    sy::PText<Str> s3("name", "x");
    CHECK(std::string(s3.c_str()) == "" && s3.from() == PItem::From::Flash);
  }
  w = flashWrites;
  s = std::string(600, 'a').c_str();
  CHECK(!s.save() && s.failed() && flashWrites == w);

  // 11) Speicher defekt → failed, nach dem Intervall erneut versuchen
  flashBroken = true;
  auto& r = var<int>("retry", 0);
  r = 1;
  r.tick(0);
  r.tick(60000);
  CHECK(r.failed() && r.writes() == 0);
  flashBroken = false;
  r.tick(100000);
  CHECK(r.writes() == 0);  // noch innerhalb des neuen Intervalls
  r.tick(120000);
  CHECK(!r.failed() && r.writes() == 1);

  // 12) ohne Speicher (Board ohne Dateisystem): Startwert, failed beim Sichern, kein Absturz
  sy::pStore() = {nullptr, nullptr};
  {
    sy::PVar<int> n("ohne", 9);
    CHECK(n.get() == 9 && n.from() == PItem::From::New);
    n = 10;
    CHECK(!n.save() && n.failed());
  }
  sy::pStore() = {&fRead, &fWrite};

  // 13) Dauertest 24 h: Wert ändert sich jede Sekunde → höchstens 1 Schreibvorgang je Minute
  auto& d = var<uint32_t>("dauer", 0);
  uint32_t before = d.writes();
  for (uint32_t t = 0; t < 86400u * 1000u; t += 100) {
    if (t % 1000 == 0) ++d;
    d.tick(t);
  }
  uint32_t n24 = d.writes() - before;
  CHECK(n24 >= 1400 && n24 <= 1441);  // Fenster beginnt mit der ersten Änderung nach dem Schreiben → 61-s-Takt
  printf("Dauertest 24 h, Änderung jede Sekunde: %u Schreibvorgänge\n", (unsigned)n24);

  // 14) anderer Typ bei gleicher Länge → Startwert mit Reset, nie umgedeuteter Wert (Abnahme M1)
  struct TwoI16 {
    int16_t a, b;
  };
  struct OneF {
    float f;
  };
  enum class EA : uint8_t { X = 1, Y = 2 };
  enum class EB : uint8_t { P = 1, Q = 2 };
  struct Arr4 {
    uint8_t v[4];
  };
  auto typeCase = [](auto oldInit, auto newInit, const char* key) {
    using O = decltype(oldInit);
    using N = decltype(newInit);
    {
      sy::PVar<O> o(key, O{});
      o = oldInit;
      CHECK(o.save());
    }
    sy::PVar<N> n(key, newInit);
    bool ok = n.from() == PItem::From::Reset && memcmp(&n.get(), &newInit, sizeof(N)) == 0;
    if (!ok) printf("  Typwechsel %s: from=%d\n", key, (int)n.from());
    return ok;
  };
  CHECK(typeCase(int32_t(1000), 21.5f, "t_i32_f"));
  CHECK(typeCase(uint32_t(4000000000u), int32_t(7), "t_u32_i32"));
  CHECK(typeCase(TwoI16{1, 2}, OneF{3.5f}, "t_struct"));
  CHECK(typeCase(true, uint8_t(9), "t_bool_u8"));
  CHECK(typeCase(uint8_t(9), true, "t_u8_bool"));
  CHECK(typeCase(EA::Y, EB::Q, "t_enum"));
  CHECK(typeCase(EA::Y, uint8_t(5), "t_enum_u8"));
  CHECK(typeCase(uint32_t(5), Arr4{{1, 2, 3, 4}}, "t_u32_arr"));
  CHECK(typeCase(int64_t(5), 2.5, "t_i64_dbl"));
  // Text ↔ Zahl (gleiche Länge 4)
  {
    sy::PText<Str> t("t_txt_u32", "");
    t = "abcd";
    CHECK(t.save());
  }
  {
    sy::PVar<uint32_t> u("t_txt_u32", 77);
    CHECK(u.get() == 77 && u.from() == PItem::From::Reset);
    u = 0x41424344u;
    CHECK(u.save());
  }
  {
    sy::PText<Str> t("t_txt_u32", "start");
    CHECK(std::string(t.c_str()) == "start" && t.from() == PItem::From::Reset);
  }
  // gleicher Typ bleibt gültig (auch Struktur, enum, Feld)
  {
    sy::PVar<TwoI16> a("t_same", TwoI16{0, 0});
    a = TwoI16{5, 6};
    CHECK(a.save());
  }
  {
    sy::PVar<TwoI16> a("t_same", TwoI16{0, 0});
    CHECK(a.get().a == 5 && a.get().b == 6 && a.from() == PItem::From::Flash);
  }
  {
    sy::PVar<EA> e("t_same_e", EA::X);
    e = EA::Y;
    CHECK(e.save());
  }
  {
    sy::PVar<EA> e("t_same_e", EA::X);
    CHECK(e.get() == EA::Y && e.from() == PItem::From::Flash);
  }
  // Datensatz im alten Format (A16-Testgeräte, Magic 0xA7, 8-Byte-Kopf) → Startwert
  flash[sy::pHash("t_old")] = {0xA7, 1, 4, 0, 0, 0, 0, 0, 1, 2, 3, 4};
  {
    sy::PVar<uint32_t> o("t_old", 3);
    CHECK(o.get() == 3 && o.from() == PItem::From::Reset);
  }

  // 15) doppelter Schlüssel wird gemeldet; 1.0: die später angelegte bleibt beim Startwert und schreibt nie
  CHECK(sy::persistDuplicate() == nullptr);
  {
    auto& first = var<int>("t_dup", 7);
    first = 8;
    CHECK(first.save());
    auto before = flash[sy::pHash("t_dup")];
    auto& second = var<int>("t_dup", 0);
    CHECK(sy::persistDuplicate() != nullptr);
    sy::persistBeginAll();  // wie node.begin()
    CHECK(second.duplicate() && !first.duplicate());
    CHECK(second.get() == 0);       // nicht den Wert der ersten geladen
    second = 99;
    CHECK(!second.save() && second.failed());
    CHECK(flash[sy::pHash("t_dup")] == before);  // Datensatz der ersten unberührt
    CHECK(first.get() == 8);
  }

  // 15b) 1.1: auch ohne persistBeginAll (Variable entsteht erst nach node.begin())
  {
    auto& first = var<int>("t_dup_late", 7);
    first = 8;
    CHECK(first.save());
    sy::persistBeginAll();
    auto before = flash[sy::pHash("t_dup_late")];
    PItem::lateDuplicate() = nullptr;
    auto& late = var<int>("t_dup_late", 0);
    late = 99;
    CHECK(!late.save() && late.duplicate() && late.failed());
    CHECK(PItem::lateDuplicate() && !strcmp(PItem::lateDuplicate(), "t_dup_late"));
    CHECK(flash[sy::pHash("t_dup_late")] == before);
    first = 9;
    CHECK(first.save() && !first.duplicate());  // die erste sichert weiter
  }

  // 16) 1.0: Speicherformat eingefroren – Schlüssel-Hash und Datensatz-Kopf dürfen sich nie ändern
  //     (sonst verlieren bestehende Geräte nach einem Lib-Update ihre Werte)
  CHECK(sy::pHash("betrieb_min") == 0x073c1941u);  // Werte aus 0.26.2 (unverändert seit A16)
  {
    auto& g = var<uint32_t>("t_golden", 0);
    g = 0x01020304;
    CHECK(g.save());
    const auto& r = flash[sy::pHash("t_golden")];
    CHECK(r.size() == sy::P_HEAD + 4 && r[0] == 0xA8 && r[1] == 1 && r[2] == 4 && r[3] == 0);
    CHECK(r[12] == 4 && r[13] == 3 && r[14] == 2 && r[15] == 1);
    uint32_t crc = r[4] | r[5] << 8 | r[6] << 16 | (uint32_t)r[7] << 24;
    CHECK(crc == 0x7c78894bu);
  }

  printf("%d Prüfungen, %d Fehler\n", checks, fails);
  return fails ? 1 : 0;
}
