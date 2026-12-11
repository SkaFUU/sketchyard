// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
// Host-Test sy/core1.h (A32): SyQueue (Reihenfolge, voll, Überlauf der Indizes, zwei Threads),
// SyShared (keine zerrissenen Werte, update ohne verlorene Schritte), bits() ohne verlorene
// Schreibzugriffe, Merker „deferred“ und Lebenszeichen von loop1.
//   g++ -std=gnu++17 -Wall -Wextra -O2 -Ifake -I../src core1_test.cpp -o /tmp/core1_test && /tmp/core1_test
#include <stdio.h>
#include <thread>
#include "sy/core1.h"

static int fails = 0, checks = 0;
#define CHECK(c)                                            \
  do {                                                      \
    checks++;                                               \
    if (!(c)) {                                             \
      fails++;                                              \
      printf("FEHLER %s:%d: %s\n", __FILE__, __LINE__, #c); \
    }                                                       \
  } while (0)

static void queueSingle() {
  SyQueue<int, 4> q;
  int v = 0;
  CHECK(q.empty() && q.size() == 0 && !q.pop(v));
  for (int i = 1; i <= 4; i++) CHECK(q.push(i));
  CHECK(q.size() == 4 && !q.empty());
  CHECK(!q.push(5));  // voll
  CHECK(q.dropped() == 1);
  for (int i = 1; i <= 4; i++) CHECK(q.pop(v) && v == i);
  CHECK(!q.pop(v) && q.empty());
  // viele Runden: Indizes laufen um, Größe stimmt immer
  int next = 0, want = 0;
  for (int r = 0; r < 1000; r++) {
    int n = 1 + r % 4;
    for (int k = 0; k < n; k++) CHECK(q.push(next++));
    CHECK(q.size() == n);
    for (int k = 0; k < n; k++) CHECK(q.pop(v) && v == want++);
  }
  CHECK(q.empty() && q.dropped() == 1);
  SyQueue<char, 1> one;  // kleinster Ring
  char c;
  CHECK(one.push('a') && !one.push('b') && one.pop(c) && c == 'a' && one.push('c') && one.pop(c) && c == 'c');
}

struct Pair {
  uint32_t a, b;  // der Schreiber hält a == b
};

static void queueThreads() {
  static SyQueue<Pair, 8> q;  // klein: der Schreiber läuft oft auf „voll“
  const uint32_t N = 300000;
  uint32_t bad = 0, got = 0;
  std::thread prod([&] {
    sy::core1::hostInLoop1 = true;
    for (uint32_t i = 1; i <= N; i++)
      while (!q.push(Pair{i, i})) std::this_thread::yield();
  });
  Pair p;
  uint32_t want = 1;
  while (want <= N) {
    if (!q.pop(p)) continue;
    if (p.a != want || p.b != want) bad++;
    want++, got++;
  }
  prod.join();
  CHECK(bad == 0);
  CHECK(got == N);
  CHECK(q.empty());
  printf("SyQueue zwei Threads: %u Einträge, %u voll, %u falsch\n", (unsigned)got, (unsigned)q.dropped(), (unsigned)bad);
}

static void sharedThreads() {
  static SyShared<Pair> s(Pair{0, 0});
  static SyShared<long> n;
  const uint32_t N = 200000;
  uint32_t torn = 0;
  std::thread w([&] {
    sy::core1::hostInLoop1 = true;
    for (uint32_t i = 1; i <= N; i++) {
      s.set(Pair{i, i});
      n.update([](long& x) { x++; });
    }
  });
  for (uint32_t i = 0; i < N; i++) {
    Pair p = s.get();
    if (p.a != p.b) torn++;
    n.update([](long& x) { x++; });
  }
  w.join();
  CHECK(torn == 0);
  CHECK(n.get() == 2L * N);
  CHECK(s.get().a == N);
  printf("SyShared: %u zerrissen, Zähler %ld (soll %ld)\n", (unsigned)torn, n.get(), 2L * N);
}

static void bitsThreads() {
  static uint16_t flags = 0;
  const uint32_t N = 200000;
  uint32_t lostA = 0, lostB = 0;
  std::thread b([&] {
    sy::core1::hostInLoop1 = true;
    for (uint32_t i = 0; i < N; i++) {
      sy::core1::bits<uint16_t>(flags, 256, true);
      if (!(__atomic_load_n(&flags, __ATOMIC_ACQUIRE) & 256)) lostB++;  // nur dieser Thread ändert Bit 8
      sy::core1::bits<uint16_t>(flags, 256, false);
    }
    sy::core1::bits<uint16_t>(flags, 256, true);
  });
  for (uint32_t i = 0; i < N; i++) {
    sy::core1::bits<uint16_t>(flags, 1, true);
    if (!(__atomic_load_n(&flags, __ATOMIC_ACQUIRE) & 1)) lostA++;
    sy::core1::bits<uint16_t>(flags, 1, false);
  }
  sy::core1::bits<uint16_t>(flags, 1, true);
  b.join();
  CHECK(lostA == 0 && lostB == 0);
  CHECK(flags == 257);
  printf("bits(): verloren %u/%u, Ende 0x%03x\n", (unsigned)lostA, (unsigned)lostB, flags);
}

static void deferAndBeat() {
  CHECK(!sy::core1::inLoop1());
  CHECK(!sy::core1::deferredPending() && !sy::core1::takeDeferred());
  sy::core1::defer();
  sy::core1::defer();
  CHECK(sy::core1::deferredPending());
  CHECK(sy::core1::takeDeferred());
  CHECK(!sy::core1::takeDeferred() && !sy::core1::deferredPending());
  bool seen = false;
  std::thread t([&] { seen = sy::core1::inLoop1(); });
  t.join();
  CHECK(!seen);  // nur der Thread, der hostInLoop1 setzt, gilt als loop1
  fakeNow = 1000;
  CHECK(sy::core1::sinceBeat(fakeNow) == 0);  // noch kein Lebenszeichen → Kopplung aus
  sy::core1::beat();
  fakeNow = 31000;
  CHECK(sy::core1::sinceBeat(fakeNow) == 30000);
  fakeNow = 0;  // millis() == 0 zählt trotzdem als Lebenszeichen
  sy::core1::beat();
  fakeNow = 5;
  CHECK(sy::core1::sinceBeat(fakeNow) == 4);
  CHECK(!sy::core1::used());  // Host: kein setup1/loop1
}

int main() {
  queueSingle();
  queueThreads();
  sharedThreads();
  bitsThreads();
  deferAndBeat();
  printf("core1: %d Prüfungen, %d Fehler\n", checks, fails);
  return fails ? 1 : 0;
}
