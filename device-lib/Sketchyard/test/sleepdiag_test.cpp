// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
// Host-Test Messhilfe sy/sleepdiag.h OHNE SY_SLEEP_DIAG (Normalfall, jedes Release): SY_DIAG(…) ist leer
// und wird nicht übersetzt; jede Diagnose-Stelle in der Bibliothek steht in SY_DIAG(…) oder in
// #if SY_SLEEP_DIAG; außerhalb der Geräte-Bibliothek (App, Werkzeuge) setzt nichts SY_SLEEP_DIAG.
//   g++ -std=gnu++17 -Wall -Wextra -I../src sleepdiag_test.cpp -o /tmp/sdg && /tmp/sdg
#include <stdio.h>
#include <fstream>
#include <string>
#include <vector>
#include "sy/sleepdiag.h"

static int fails = 0, checks = 0;
#define CHECK(c)                                            \
  do {                                                      \
    checks++;                                               \
    if (!(c)) {                                             \
      fails++;                                              \
      printf("FEHLER %s:%d: %s\n", __FILE__, __LINE__, #c); \
    }                                                       \
  } while (0)

#if SY_SLEEP_DIAG
#error "SY_SLEEP_DIAG must default to 0"
#endif

/** Zeilen mit Diagnose-Bezug, die weder in SY_DIAG(…) noch in einem #if SY_SLEEP_DIAG-Zweig stehen. */
static std::vector<std::string> ungated(const char* path, bool& found) {
  std::vector<std::string> bad;
  std::ifstream f(path);
  found = f.good();
  std::vector<bool> st;  // je #if: Zweig gehört zu SY_SLEEP_DIAG
  std::string l;
  int n = 0;
  while (std::getline(f, l)) {
    n++;
    size_t a = l.find_first_not_of(" \t");
    std::string t = a == std::string::npos ? "" : l.substr(a);
    if (!t.compare(0, 3, "#if")) {
      bool d = t.find("SY_SLEEP_DIAG") != std::string::npos && t.find("!SY_SLEEP_DIAG") == std::string::npos &&
               t.find("!defined(SY_SLEEP_DIAG)") == std::string::npos && t.compare(0, 7, "#ifndef");
      st.push_back(d);
      continue;
    }
    if (!t.compare(0, 5, "#else") || !t.compare(0, 5, "#elif")) {
      if (!st.empty()) st.back() = false;
      continue;
    }
    if (!t.compare(0, 6, "#endif")) {
      if (!st.empty()) st.pop_back();
      continue;
    }
    bool uses = l.find("sy::diag") != std::string::npos || l.find("diagPubs") != std::string::npos || l.find("diagDump") != std::string::npos;
    if (!uses) continue;
    bool gated = l.find("SY_DIAG(") != std::string::npos;
    for (bool d : st) gated = gated || d;
    if (!gated) bad.push_back(std::string(path) + ":" + std::to_string(n) + ": " + t);
  }
  return bad;
}

int main() {
  // 1) ohne Define wird der Ausdruck nicht übersetzt – diese Funktion gibt es nirgends
  SY_DIAG(this_function_does_not_exist(42); undefined_variable++);
  CHECK(true);

  // 2) jede Diagnose-Stelle ist abgesichert
  for (const char* p : {"../src/Sketchyard.h", "../src/sy/mqtt.h"}) {
    bool found = false;
    auto bad = ungated(p, found);
    CHECK(found);
    for (auto& b : bad) printf("FEHLER ungesichert: %s\n", b.c_str());
    CHECK(bad.empty());
  }
  // der Scan erkennt eine ungesicherte Stelle (Selbsttest)
  {
    const char* tmp = "/tmp/sleepdiag_selftest.h";
    std::ofstream o(tmp);
    o << "#if SY_SLEEP_DIAG\n  sy::diag::rec();\n#else\n  sy::diag::rec();\n#endif\n  SY_DIAG(sy::diag::rec());\n  x = sy::diag::NEVER;\n";
    o.close();
    bool found = false;
    auto bad = ungated(tmp, found);
    CHECK(found && bad.size() == 2);
    remove(tmp);
  }

  // 3) App, Server, Werkzeuge setzen SY_SLEEP_DIAG nie (nur die Bibliothek selbst kennt es)
  FILE* g = popen(
      "grep -rIl --exclude-dir=node_modules --exclude-dir=.git --exclude-dir=site SY_SLEEP_DIAG ../../.. 2>/dev/null | grep -v '/device-lib/Sketchyard/src/' | grep -v "
      "'/device-lib/Sketchyard/test/' | grep -vE 'CHANGELOG\\.md$|/README\\.md$|/tools/docs/pages/|/docs/team/|/tools/test/lib-matrix\\.mjs$'",  // Doku nennt es nur, die Baumatrix baut es
      "r");
  CHECK(g != nullptr);
  if (g) {
    char b[512];
    int hits = 0;
    while (fgets(b, sizeof b, g)) {
      printf("FEHLER SY_SLEEP_DIAG außerhalb der Bibliothek: %s", b);
      hits++;
    }
    pclose(g);
    CHECK(hits == 0);
  }

  printf("%d Prüfungen, %d Fehler\n", checks, fails);
  return fails ? 1 : 0;
}
