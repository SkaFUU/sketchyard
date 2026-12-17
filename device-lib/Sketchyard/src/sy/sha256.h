// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// SHA-256 (FIPS 180-4) und HMAC-SHA256 (RFC 2104) ohne Arduino und ohne mbedTLS – derselbe Code auf dem
// Gerät und im Host-Test (test/sha256_test.cpp: NIST-, RFC-4231- und A31-Vektoren aus kdf_vectors.json).
// A31: abgeleitete LoRa-Geräteschlüssel (kdf) und die Entsperr-Prüfung des Gateways (unblockMac).
// Schlüssel und Zwischenwerte werden nach Gebrauch gelöscht; nichts davon geht in ein Log.
#include <stddef.h>
#include <stdint.h>
#include <string.h>

namespace sy {

/** Speicher sicher löschen (der Compiler darf es nicht wegoptimieren). */
inline void wipe(void* p, size_t n) {
  volatile uint8_t* v = (volatile uint8_t*)p;
  while (n--) *v++ = 0;
}

/** Vergleich in konstanter Zeit (Laufzeit hängt nur von n ab, nicht vom Inhalt). */
inline bool ctEqual(const uint8_t* a, const uint8_t* b, size_t n) {
  uint8_t d = 0;
  for (size_t i = 0; i < n; i++) d |= (uint8_t)(a[i] ^ b[i]);
  return d == 0;
}

class Sha256 {
public:
  static constexpr size_t LEN = 32, BLOCK = 64;
  Sha256() { reset(); }
  ~Sha256() { wipe(this, sizeof *this); }
  void reset() {
    static const uint32_t iv[8] = {0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19};
    memcpy(h_, iv, sizeof h_);
    n_ = 0, bits_ = 0;
  }
  void update(const uint8_t* d, size_t l) {
    bits_ += (uint64_t)l * 8;
    while (l) {
      size_t k = BLOCK - n_ < l ? BLOCK - n_ : l;
      memcpy(buf_ + n_, d, k);
      n_ += k, d += k, l -= k;
      if (n_ == BLOCK) {
        block(buf_);
        n_ = 0;
      }
    }
  }
  void final(uint8_t out[LEN]) {
    uint64_t bits = bits_;
    uint8_t pad = 0x80;
    update(&pad, 1);
    pad = 0;
    while (n_ != 56) update(&pad, 1);
    uint8_t len[8];
    for (int i = 0; i < 8; i++) len[i] = (uint8_t)(bits >> (56 - 8 * i));
    update(len, 8);
    for (int i = 0; i < 8; i++) out[4 * i] = (uint8_t)(h_[i] >> 24), out[4 * i + 1] = (uint8_t)(h_[i] >> 16), out[4 * i + 2] = (uint8_t)(h_[i] >> 8), out[4 * i + 3] = (uint8_t)h_[i];
    wipe(buf_, sizeof buf_);
  }

private:
  uint32_t h_[8];
  uint8_t buf_[BLOCK];
  size_t n_;
  uint64_t bits_;
  static uint32_t ror(uint32_t x, int n) { return (x >> n) | (x << (32 - n)); }
  void block(const uint8_t* p) {
    static const uint32_t K[64] = {
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74,
        0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d,
        0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e,
        0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5,
        0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2};
    uint32_t w[64];
    for (int i = 0; i < 16; i++) w[i] = ((uint32_t)p[4 * i] << 24) | ((uint32_t)p[4 * i + 1] << 16) | ((uint32_t)p[4 * i + 2] << 8) | p[4 * i + 3];
    for (int i = 16; i < 64; i++) {
      uint32_t s0 = ror(w[i - 15], 7) ^ ror(w[i - 15], 18) ^ (w[i - 15] >> 3);
      uint32_t s1 = ror(w[i - 2], 17) ^ ror(w[i - 2], 19) ^ (w[i - 2] >> 10);
      w[i] = w[i - 16] + s0 + w[i - 7] + s1;
    }
    uint32_t a = h_[0], b = h_[1], c = h_[2], d = h_[3], e = h_[4], f = h_[5], g = h_[6], h = h_[7];
    for (int i = 0; i < 64; i++) {
      uint32_t t1 = h + (ror(e, 6) ^ ror(e, 11) ^ ror(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i];
      uint32_t t2 = (ror(a, 2) ^ ror(a, 13) ^ ror(a, 22)) + ((a & b) ^ (a & c) ^ (b & c));
      h = g, g = f, f = e, e = d + t1, d = c, c = b, b = a, a = t1 + t2;
    }
    h_[0] += a, h_[1] += b, h_[2] += c, h_[3] += d, h_[4] += e, h_[5] += f, h_[6] += g, h_[7] += h;
    wipe(w, sizeof w);
  }
};

/** HMAC-SHA256: begin(key) → update(…) → final(mac). */
class HmacSha256 {
public:
  static constexpr size_t LEN = Sha256::LEN;
  ~HmacSha256() { wipe(k_, sizeof k_); }
  void begin(const uint8_t* key, size_t kl) {
    memset(k_, 0, sizeof k_);
    if (kl > Sha256::BLOCK) {
      Sha256 s;
      s.update(key, kl);
      s.final(k_);
    } else
      memcpy(k_, key, kl);
    uint8_t ip[Sha256::BLOCK];
    for (size_t i = 0; i < sizeof ip; i++) ip[i] = k_[i] ^ 0x36;
    in_.reset();
    in_.update(ip, sizeof ip);
    wipe(ip, sizeof ip);
  }
  void update(const uint8_t* d, size_t l) { in_.update(d, l); }
  void final(uint8_t mac[LEN]) {
    uint8_t ih[LEN], op[Sha256::BLOCK];
    in_.final(ih);
    for (size_t i = 0; i < sizeof op; i++) op[i] = k_[i] ^ 0x5c;
    Sha256 o;
    o.update(op, sizeof op);
    o.update(ih, sizeof ih);
    o.final(mac);
    wipe(ih, sizeof ih);
    wipe(op, sizeof op);
    wipe(k_, sizeof k_);
  }

private:
  uint8_t k_[Sha256::BLOCK];
  Sha256 in_;
};

namespace lora {

/** A31-KDF: K_dev = HMAC-SHA256(master, "sy-lora-kdf-v1" ‖ devId LE)[0..15]. */
inline void kdf(const uint8_t master[16], uint32_t devId, uint8_t key[16], const char* L = "sy-lora-kdf-v1") {
  uint8_t id[4] = {(uint8_t)devId, (uint8_t)(devId >> 8), (uint8_t)(devId >> 16), (uint8_t)(devId >> 24)};
  uint8_t mac[HmacSha256::LEN];
  HmacSha256 h;
  h.begin(master, 16);
  h.update((const uint8_t*)L, strlen(L));
  h.update(id, 4);
  h.final(mac);
  memcpy(key, mac, 16);
  wipe(mac, sizeof mac);
}
/** A33-KDF Version 2: eigenes Label, damit eine v1-devId nie denselben Schlüssel wie eine gleiche v2-devId2 ergibt. */
inline void kdf2(const uint8_t master[16], uint32_t devId2, uint8_t key[16]) { kdf(master, devId2, key, "sy-lora-kdf-v2"); }

/** A33: Netz-ID = HMAC-SHA256(master, "sy-lora-netid-v1") Byte 0..1 LE, 0 → 1 (0 = Listengerät ohne Gateway). */
inline uint16_t netId(const uint8_t master[16]) {
  static const char L[] = "sy-lora-netid-v1";
  uint8_t mac[HmacSha256::LEN];
  HmacSha256 h;
  h.begin(master, 16);
  h.update((const uint8_t*)L, sizeof L - 1);
  h.final(mac);
  uint16_t n = (uint16_t)(mac[0] | (mac[1] << 8));
  wipe(mac, sizeof mac);
  return n ? n : 1;
}

/** A31-Entsperren: HMAC-SHA256(master, "sy-lora-unblock-v1" ‖ devId LE ‖ nonce16), alle 32 Byte. */
inline void unblockMac(const uint8_t master[16], uint32_t devId, const uint8_t nonce[16], uint8_t mac[32]) {
  static const char L[] = "sy-lora-unblock-v1";
  uint8_t id[4] = {(uint8_t)devId, (uint8_t)(devId >> 8), (uint8_t)(devId >> 16), (uint8_t)(devId >> 24)};
  HmacSha256 h;
  h.begin(master, 16);
  h.update((const uint8_t*)L, sizeof L - 1);
  h.update(id, 4);
  h.update(nonce, 16);
  h.final(mac);
}

}  // namespace lora
}  // namespace sy
