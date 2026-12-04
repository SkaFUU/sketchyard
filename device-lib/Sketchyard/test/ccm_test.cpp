// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
// Host-Test AES-128 und AES-CCM (sy/ccm.h) mit den Testvektoren aus FIPS-197 und RFC 3610.
//   g++ -std=gnu++17 -Wall -Wextra -I../src ccm_test.cpp -o /tmp/ccm_test && /tmp/ccm_test
#include <stdio.h>
#include "sy/ccm.h"

static int fails = 0, checks = 0;
#define CHECK(c)                                            \
  do {                                                      \
    checks++;                                               \
    if (!(c)) {                                             \
      fails++;                                              \
      printf("FEHLER %s:%d: %s\n", __FILE__, __LINE__, #c); \
    }                                                       \
  } while (0)

int main() {
  // FIPS-197 Anhang C.1
  {
    uint8_t k[16], p[16], c[16];
    for (int i = 0; i < 16; i++) k[i] = (uint8_t)i, p[i] = (uint8_t)(i * 0x11);
    sy::Aes128(k).encrypt(p, c);
    const uint8_t want[16] = {0x69, 0xc4, 0xe0, 0xd8, 0x6a, 0x7b, 0x04, 0x30, 0xd8, 0xcd, 0xb7, 0x80, 0x70, 0xb4, 0xc5, 0x5a};
    CHECK(memcmp(c, want, 16) == 0);
  }
  // FIPS-197 Anhang B
  {
    const uint8_t k[16] = {0x2b, 0x7e, 0x15, 0x16, 0x28, 0xae, 0xd2, 0xa6, 0xab, 0xf7, 0x15, 0x88, 0x09, 0xcf, 0x4f, 0x3c};
    const uint8_t p[16] = {0x32, 0x43, 0xf6, 0xa8, 0x88, 0x5a, 0x30, 0x8d, 0x31, 0x31, 0x98, 0xa2, 0xe0, 0x37, 0x07, 0x34};
    const uint8_t want[16] = {0x39, 0x25, 0x84, 0x1d, 0x02, 0xdc, 0x09, 0xfb, 0xdc, 0x11, 0x85, 0x97, 0x19, 0x6a, 0x0b, 0x32};
    uint8_t c[16];
    sy::Aes128(k).encrypt(p, c);
    CHECK(memcmp(c, want, 16) == 0);
  }
  // RFC 3610 Packet Vector #1 (M = 8, L = 2, 8 Byte AAD, 23 Byte Klartext)
  uint8_t key[16];
  for (int i = 0; i < 16; i++) key[i] = (uint8_t)(0xC0 + i);
  const uint8_t nonce[13] = {0x00, 0x00, 0x00, 0x03, 0x02, 0x01, 0x00, 0xA0, 0xA1, 0xA2, 0xA3, 0xA4, 0xA5};
  uint8_t aad[8], pt[23];
  for (int i = 0; i < 8; i++) aad[i] = (uint8_t)i;
  for (int i = 0; i < 23; i++) pt[i] = (uint8_t)(8 + i);
  const uint8_t want[31] = {0x58, 0x8C, 0x97, 0x9A, 0x61, 0xC6, 0x63, 0xD2, 0xF0, 0x66, 0xD0, 0xC2, 0xC0, 0xF9, 0x89, 0x80,
                            0x6D, 0x5F, 0x6B, 0x61, 0xDA, 0xC3, 0x84, 0x17, 0xE8, 0xD1, 0x2C, 0xFD, 0xF9, 0x26, 0xE0};
  sy::Ccm ccm(key, 8);
  uint8_t ct[31], back[23];
  ccm.seal(nonce, aad, 8, pt, 23, ct);
  CHECK(memcmp(ct, want, 31) == 0);
  CHECK(ccm.open(nonce, aad, 8, ct, 23, back) && memcmp(back, pt, 23) == 0);
  // jedes gekippte Bit (Chiffretext, Tag, AAD, Nonce) → verworfen, Klartext bleibt leer
  bool allBad = true;
  for (int i = 0; i < 31 * 8; i++) {
    uint8_t t[31];
    memcpy(t, ct, 31);
    t[i / 8] ^= (uint8_t)(1 << (i % 8));
    memset(back, 0xAA, 23);
    bool ok = ccm.open(nonce, aad, 8, t, 23, back);
    bool zero = true;
    for (int k = 0; k < 23; k++) zero = zero && back[k] == 0;
    allBad = allBad && !ok && zero;
  }
  CHECK(allBad);
  {
    uint8_t a2[8];
    memcpy(a2, aad, 8);
    a2[3] ^= 1;
    CHECK(!ccm.open(nonce, a2, 8, ct, 23, back));
    uint8_t n2[13];
    memcpy(n2, nonce, 13);
    n2[12] ^= 0x80;
    CHECK(!ccm.open(n2, aad, 8, ct, 23, back));
    uint8_t k2[16];
    memcpy(k2, key, 16);
    k2[0] ^= 1;
    CHECK(!sy::Ccm(k2, 8).open(nonce, aad, 8, ct, 23, back));
  }
  // Längen 0 … 240 hin und zurück, ohne AAD und mit langer AAD (über mehrere Blöcke)
  bool rt = true;
  uint8_t big[240], enc[256], dec[240], longAad[40];
  for (int i = 0; i < 240; i++) big[i] = (uint8_t)(i * 7 + 3);
  for (int i = 0; i < 40; i++) longAad[i] = (uint8_t)(255 - i);
  for (size_t n = 0; n <= 240; n++) {
    ccm.seal(nonce, nullptr, 0, big, n, enc);
    rt = rt && ccm.open(nonce, nullptr, 0, enc, n, dec) && memcmp(dec, big, n) == 0;
    ccm.seal(nonce, longAad, 40, big, n, enc);
    rt = rt && ccm.open(nonce, longAad, 40, enc, n, dec) && memcmp(dec, big, n) == 0;
  }
  CHECK(rt);
  printf("%d Prüfungen, %d Fehler\n", checks, fails);
  return fails ? 1 : 0;
}
