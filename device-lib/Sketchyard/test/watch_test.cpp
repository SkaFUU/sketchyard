// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
// Host-Test SY_WATCH (sy/watch.h): Anmelden, Liste, nur Geänderte, 2×/s, Ablauf, Schreiben mit Grenzen.
//   g++ -std=gnu++17 -Wall -Wextra -I../src watch_test.cpp -o /tmp/watch_test && /tmp/watch_test
#include <stdio.h>
#include <string>
#include <vector>
#include "sy/watch.h"

static int fails = 0, checks = 0;
#define CHECK(c)                                            \
  do {                                                      \
    checks++;                                               \
    if (!(c)) {                                             \
      fails++;                                              \
      printf("FEHLER %s:%d: %s\n", __FILE__, __LINE__, #c); \
    }                                                       \
  } while (0)

#define SY_WATCH_CAT2_(a, b) a##b
#define SY_WATCH_CAT_(a, b) SY_WATCH_CAT2_(a, b)
#define SY_WATCH(var, name) static sy::watch::Reg SY_WATCH_CAT_(syWatch_, __COUNTER__)(var, name)
#define SY_WATCH_RW(var, name, mn, mx) static sy::watch::Reg SY_WATCH_CAT_(syWatch_, __COUNTER__)(var, name, (float)(mn), (float)(mx))

float pegel = 12.5f;
SY_WATCH(pegel, "Pegel");
int sollwert = 50;
SY_WATCH_RW(sollwert, "Sollwert", 0, 100);
volatile bool pumpe = false;
SY_WATCH_RW(pumpe, "Pumpe", 0, 1);
uint8_t stufe = 3;
SY_WATCH_RW(stufe, "Stufe", 0, 300);  // Grenze über dem Typ: Typ gewinnt
char text[12] = "a\"b";
SY_WATCH(text, "Text");
double fein = 0.25;
SY_WATCH_RW(fein, "Fein", -1, 1);
int64_t gross = -5000000000LL;
SY_WATCH(gross, "Gross");
uint32_t zaehler = 7;
SY_WATCH(zaehler, "Zähler");
int lang = 1;  // Name zu lang: nicht angemeldet, Warnung über list().longName
SY_WATCH(lang, "0123456789012345678901234567890123456789");
char langText[60] = "0123456789012345678901234567890123456789";  // angezeigt: 32 Zeichen
SY_WATCH(langText, "LangText");

struct Out {
  std::string sub, msg;
};
static std::vector<Out> out;
static bool linkUp = true;
static auto pub = [](const char* s, const char* m) {
  if (!linkUp) return false;
  out.push_back({s, m});
  return true;
};
static size_t count(const char* sub) {
  size_t n = 0;
  for (auto& o : out) n += o.sub == sub;
  return n;
}
static std::string last(const char* sub) {
  for (size_t i = out.size(); i--;)
    if (out[i].sub == sub) return out[i].msg;
  return "";
}

int main() {
  using namespace sy::watch;
  CHECK(count() == 9);
  CHECK(list().longName && !strncmp(list().longName, "0123", 4));
  {
    Item* t = first();
    while (t && strcmp(t->name, "LangText")) t = t->next;
    char b[80];
    CHECK(t && strLen(*t) == WATCH_TEXT_MAX && value(b, sizeof b, *t) == 34);
  }
  {  // Steuerzeichen im Namen/Absender → '?' (keine eingeschleusten Logzeilen)
    char u[40];
    CHECK(fieldStr("{\"u\":\"x)\\nI|1\"}", "u", u, sizeof u) && !strcmp(u, "x)?I|1"));
    CHECK(fieldStr("{\"u\":\"a\\u000Ab\"}", "u", u, sizeof u) && !strcmp(u, "a?b"));
    CHECK(fieldStr("{\"u\":\"a\rb\"}", "u", u, sizeof u) && !strcmp(u, "a?b"));
  }
  CHECK(first()->type == Type::F32);
  CHECK(first()->next->type == (sizeof(int) == 4 ? Type::I32 : Type::I16));
  CHECK(!duplicate());

  // JSON-Leser
  double d;
  char s[16];
  CHECK(fieldNum("{\"on\":60}", "on", d) && d == 60);
  CHECK(fieldNum("{ \"x\" : \"on\", \"on\" : 5 }", "on", d) && d == 5);  // Wert "on" ist kein Schlüssel
  CHECK(!fieldNum("{\"a\":{\"on\":1}}", "on", d));                         // nur flach
  CHECK(fieldStr("{\"n\":\"a\\\"b\",\"v\":1}", "n", s, sizeof s) && !strcmp(s, "a\"b"));
  CHECK(!fieldStr("{\"n\":\"0123456789abcdefgh\"}", "n", s, sizeof s));  // zu lang
  CHECK(fieldNum("{\"v\":true}", "v", d) && d == 1);
  CHECK(!fieldNum("{\"v\":\"x\"}", "v", d));
  CHECK(!fieldNum("{\"v\":nan}", "v", d));

  Watch w;
  uint32_t t = 1000;
  w.loop(t, pub);
  CHECK(out.empty());  // aus: nichts
  w.set("{\"on\":60}", t);
  CHECK(w.active());
  w.loop(t, pub);
  CHECK(count("watch/meta") == 2);  // 8 Einträge passen nicht in 256 Bytes
  std::string m;
  for (auto& o : out)
    if (o.sub == "watch/meta") m += o.msg;
  CHECK(out[0].msg.find("\"total\":9,\"from\":0,") != std::string::npos);
  CHECK(out[1].msg.find("\"total\":9,\"from\":") != std::string::npos && out[1].sub == "watch/meta");
  CHECK(out[1].msg.back() == '}');
  CHECK(m.find("{\"n\":\"Sollwert\",\"t\":\"i32\",\"rw\":true,\"min\":0,\"max\":100}") != std::string::npos || sizeof(int) != 4);
  CHECK(m.find("{\"n\":\"Text\",\"t\":\"str\",\"rw\":false}") != std::string::npos);
  CHECK(m.find("\"t\":\"f64\"") != std::string::npos);
  CHECK(count("watch") == 1);
  std::string v = last("watch");
  CHECK(v.find("\"Pegel\":12.5") != std::string::npos);
  CHECK(v.find("\"Pumpe\":false") != std::string::npos);
  CHECK(v.find("\"Text\":\"a\\\"b\"") != std::string::npos);
  CHECK(v.find("\"Gross\":-5000000000") != std::string::npos);
  CHECK(v.find("\"Zähler\":7") != std::string::npos);
  CHECK(v.front() == '{' && v.back() == '}');

  // unverändert: nichts; geändert, aber vor 500 ms: wartet
  out.clear();
  w.loop(t + 600, pub);
  CHECK(out.empty());
  pegel = 13;
  w.loop(t + 700, pub);  // 700 ms nach der letzten Sendung: senden
  CHECK(count("watch") == 1 && last("watch") == "{\"Pegel\":13}");
  out.clear();
  pegel = 14;
  w.loop(t + 1000, pub);  // erst 300 ms: warten
  CHECK(out.empty());
  w.loop(t + 1200, pub);
  CHECK(count("watch") == 1 && last("watch") == "{\"Pegel\":14}");

  // Schreiben
  auto r = w.write("{\"n\":\"Sollwert\",\"v\":42,\"u\":\"admin\"}");
  CHECK(r.err == Err::Ok && sollwert == 42 && !strcmp(r.old_, "50") && !strcmp(r.new_, "42") && !strcmp(r.who, "admin"));
  char a[128];
  Watch::ack(a, sizeof a, r);
  CHECK(!strcmp(a, "{\"n\":\"Sollwert\",\"ok\":true,\"v\":42}"));
  CHECK(w.write("{\"n\":\"Sollwert\",\"v\":101}").err == Err::Range && sollwert == 42);
  CHECK(w.write("{\"n\":\"Sollwert\",\"v\":-1}").err == Err::Range);
  CHECK(w.write("{\"n\":\"Sollwert\",\"v\":4.5}").err == Err::Type);
  CHECK(w.write("{\"n\":\"Sollwert\",\"v\":\"7\"}").err == Err::Type);
  CHECK(w.write("{\"n\":\"Pegel\",\"v\":1}").err == Err::ReadOnly && pegel == 14);
  CHECK(w.write("{\"n\":\"Text\",\"v\":1}").err == Err::ReadOnly);
  CHECK(w.write("{\"n\":\"Nix\",\"v\":1}").err == Err::Unknown);
  CHECK(w.write("kaputt").err == Err::Bad);
  CHECK(w.write("{\"n\":\"Pumpe\",\"v\":true}").err == Err::Ok && pumpe);
  CHECK(w.write("{\"n\":\"Pumpe\",\"v\":2}").err == Err::Range);
  CHECK(w.write("{\"n\":\"Stufe\",\"v\":256}").err == Err::Range && stufe == 3);
  CHECK(w.write("{\"n\":\"Stufe\",\"v\":255}").err == Err::Ok && stufe == 255);
  CHECK(w.write("{\"n\":\"Fein\",\"v\":-0.5}").err == Err::Ok && fein == -0.5);
  CHECK(w.write("{\"n\":\"Fein\",\"v\":1.5}").err == Err::Range);
  r = w.write("{\"n\":\"Pegel\",\"v\":1}");
  Watch::ack(a, sizeof a, r);
  CHECK(!strcmp(a, "{\"n\":\"Pegel\",\"ok\":false,\"err\":\"read_only\"}"));
  CHECK(!strcmp(w.write("{\"n\":\"Sollwert\",\"v\":1}").who, "?"));

  // geschriebene Werte kommen mit der nächsten Sendung
  out.clear();
  w.loop(t + 3000, pub);
  v = last("watch");
  CHECK(v.find("\"Sollwert\":1") != std::string::npos && v.find("\"Pumpe\":true") != std::string::npos && v.find("\"Pegel\"") == std::string::npos);

  // Verbindung weg: beim nächsten Mal alles neu
  linkUp = false;
  zaehler = 8;
  w.loop(t + 4000, pub);
  linkUp = true;
  out.clear();
  w.loop(t + 4100, pub);
  CHECK(last("watch").find("\"Pegel\":14") != std::string::npos && last("watch").find("\"Zähler\":8") != std::string::npos);

  // full: Liste und alles neu; Verlängern ohne full: nichts doppelt
  out.clear();
  w.set("{\"on\":60}", t + 5000);
  w.loop(t + 5000, pub);
  CHECK(out.empty());
  w.set("{\"on\":60,\"full\":1}", t + 5000);
  w.loop(t + 5000, pub);
  CHECK(count("watch/meta") == 2 && count("watch") == 1);

  // Ablauf: 60 s nach dem letzten set aus, Schreiben dann abgelehnt
  w.loop(t + 5000 + 60000, pub);
  CHECK(!w.active());
  CHECK(w.write("{\"n\":\"Sollwert\",\"v\":2}").err == Err::Off && sollwert == 1);
  // höchstens 120 s
  w.set("{\"on\":9999}", 100000);
  w.loop(100000 + 119000, pub);
  CHECK(w.active());
  w.loop(100000 + 120000, pub);
  CHECK(!w.active());
  // aus per on:0
  w.set("{\"on\":10}", 300000);
  w.set("{\"on\":0}", 300001);
  CHECK(!w.active());
  // Zeitüberlauf von millis()
  w.set("{\"on\":10}", 0xFFFFF000u);
  w.loop(0xFFFFF000u + 5000, pub);
  CHECK(w.active());
  w.loop(0xFFFFF000u + 10000, pub);
  CHECK(!w.active());

  // Wertformat
  Item it{};
  float nanv = NAN;
  it.p = &nanv;
  it.type = Type::F32;
  char b[32];
  CHECK(value(b, sizeof b, it) == 4 && !strcmp(b, "null"));
  char ctl[4] = {'x', 1, 0, 0};
  it.p = ctl;
  it.type = Type::Str;
  it.len = 4;
  CHECK(value(b, sizeof b, it) > 0 && !strcmp(b, "\"x\\u0001\""));
  char full[4] = {'a', 'b', 'c', 'd'};  // ohne Endnull: nicht über den Puffer hinaus lesen
  it.p = full;
  CHECK(value(b, sizeof b, it) > 0 && !strcmp(b, "\"abcd\""));

  printf("watch_test: %d Prüfungen, %d Fehler\n", checks, fails);
  return fails ? 1 : 0;
}
