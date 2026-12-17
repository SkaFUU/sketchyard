// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
// Host-Test SHA-256/HMAC-SHA256 (sy/sha256.h): NIST-Vektoren (FIPS 180-4), RFC 4231 (Fälle 1, 2, 6) und alle
// A31-Vektoren aus kdf_vectors.json (dieselbe Datei prüft die App mit Node crypto): devId, KDF, Entsperr-MAC.
//   g++ -std=gnu++17 -Wall -Wextra -I../src sha256_test.cpp -o /tmp/sha256_test && /tmp/sha256_test
#include <stdio.h>
#include <string>
#include "sy/lorawire.h"
#include "sy/sha256.h"

static int fails = 0, checks = 0;
#define CHECK(c)                                            \
  do {                                                      \
    checks++;                                               \
    if (!(c)) {                                             \
      fails++;                                              \
      printf("FEHLER %s:%d: %s\n", __FILE__, __LINE__, #c); \
    }                                                       \
  } while (0)

static std::string hex(const uint8_t* p, size_t n) {
  std::string s;
  char b[3];
  for (size_t i = 0; i < n; i++) snprintf(b, sizeof b, "%02x", p[i]), s += b;
  return s;
}
static size_t unhex(const std::string& s, uint8_t* out) {
  for (size_t i = 0; i + 1 < s.size(); i += 2) out[i / 2] = (uint8_t)strtoul(s.substr(i, 2).c_str(), nullptr, 16);
  return s.size() / 2;
}
static std::string sha(const std::string& m) {
  sy::Sha256 s;
  s.update((const uint8_t*)m.data(), m.size());
  uint8_t o[32];
  s.final(o);
  return hex(o, 32);
}
static std::string hmac(const std::string& k, const std::string& m) {
  sy::HmacSha256 h;
  h.begin((const uint8_t*)k.data(), k.size());
  h.update((const uint8_t*)m.data(), m.size());
  uint8_t o[32];
  h.final(o);
  return hex(o, 32);
}
/** Wert eines Schlüssels im Objekt ab pos (schlichter Leser für kdf_vectors.json). */
static std::string field(const std::string& j, size_t pos, size_t end, const char* key) {
  std::string k = std::string("\"") + key + "\": \"";
  size_t p = j.find(k, pos);
  if (p == std::string::npos || p > end) return "";
  p += k.size();
  return j.substr(p, j.find('"', p) - p);
}

int main() {
  // FIPS 180-4 / NIST
  CHECK(sha("") == "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  CHECK(sha("abc") == "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  CHECK(sha("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq") == "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1");
  {
    sy::Sha256 s;  // 1 Mio. 'a' in ungeraden Stücken (Blockgrenzen)
    std::string a(997, 'a');
    size_t left = 1000000;
    while (left) {
      size_t k = left < a.size() ? left : a.size();
      s.update((const uint8_t*)a.data(), k);
      left -= k;
    }
    uint8_t o[32];
    s.final(o);
    CHECK(hex(o, 32) == "cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0");
  }
  // RFC 4231
  CHECK(hmac(std::string(20, '\x0b'), "Hi There") == "b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7");
  CHECK(hmac("Jefe", "what do ya want for nothing?") == "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843");
  CHECK(hmac(std::string(131, '\xaa'), "Test Using Larger Than Block-Size Key - Hash Key First") == "60e431591ee0b67f0d8a26aacbf5b77f8e0bc6213728c5140546040f0ee37f54");
  // Vergleich in konstanter Zeit
  const uint8_t x[4] = {1, 2, 3, 4}, y[4] = {1, 2, 3, 5};
  CHECK(sy::ctEqual(x, x, 4) && !sy::ctEqual(x, y, 4) && sy::ctEqual(x, y, 3));

  // A31-Vektoren
  FILE* f = fopen("kdf_vectors.json", "rb");
  CHECK(f);
  if (!f) return 1;
  std::string j;
  char buf[4096];
  size_t n;
  while ((n = fread(buf, 1, sizeof buf, f)) > 0) j.append(buf, n);
  fclose(f);
  size_t ub = j.find("\"unblock\"");
  int nk = 0, nu = 0;
  for (size_t p = j.find("\"master_hex\""); p != std::string::npos; p = j.find("\"master_hex\"", p + 1)) {
    size_t start = j.rfind('{', p), end = j.find('}', p);
    uint8_t m[16], nonce[16], out[32];
    CHECK(unhex(field(j, start, end, "master_hex"), m) == 16);
    std::string id = field(j, start, end, "id"), dev = field(j, start, end, "dev_id");
    uint32_t d = sy::lora::devId(id.c_str());
    char dh[9];
    snprintf(dh, sizeof dh, "%08x", (unsigned)d);
    CHECK(dev == dh);
    if (p < ub) {
      sy::lora::kdf(m, d, out);
      CHECK(hex(out, 16) == field(j, start, end, "key_hex"));
      uint8_t le[4];
      sy::lora::put32(le, d);
      CHECK(hex(le, 4) == field(j, start, end, "dev_id_le_hex"));
      nk++;
    } else {
      CHECK(unhex(field(j, start, end, "nonce_hex"), nonce) == 16);
      sy::lora::unblockMac(m, d, nonce, out);
      CHECK(hex(out, 32) == field(j, start, end, "mac_hex"));
      CHECK(dev + field(j, start, end, "nonce_hex") + hex(out, 32) == field(j, start, end, "payload"));
      nu++;
    }
  }
  CHECK(nk == 12 && nu == 8);

  // A33-Vektoren (Protokoll Version 2): fnv16, netId (auch Regel 0 → 1), devId2, KDF v2 mit devId2
  f = fopen("lora_v2_vectors.json", "rb");
  CHECK(f);
  if (!f) return 1;
  j.clear();
  while ((n = fread(buf, 1, sizeof buf, f)) > 0) j.append(buf, n);
  fclose(f);
  int n2 = 0;
  for (size_t p = j.find("\"master_hex\""); p != std::string::npos; p = j.find("\"master_hex\"", p + 1)) {
    size_t start = j.rfind('{', p), end = j.find('}', p);
    uint8_t m[16], out[16], le[4];
    char h[9];
    CHECK(unhex(field(j, start, end, "master_hex"), m) == 16);
    std::string id = field(j, start, end, "id");
    snprintf(h, sizeof h, "%08x", (unsigned)sy::lora::devId(id.c_str()));
    CHECK(field(j, start, end, "fnv32") == h);
    snprintf(h, sizeof h, "%04x", (unsigned)sy::lora::fnv16(id.c_str()));
    CHECK(field(j, start, end, "fnv16") == h);
    uint16_t net = sy::lora::netId(m);
    snprintf(h, sizeof h, "%04x", (unsigned)net);
    CHECK(field(j, start, end, "net_id") == h);
    uint32_t d2 = sy::lora::devId2(net, id.c_str());
    snprintf(h, sizeof h, "%08x", (unsigned)d2);
    CHECK(field(j, start, end, "dev_id2") == h);
    CHECK(sy::lora::netOf(d2) == net);
    sy::lora::put32(le, d2);
    CHECK(hex(le, 4) == field(j, start, end, "dev_id2_le_hex"));
    sy::lora::kdf2(m, d2, out);
    CHECK(hex(out, 16) == field(j, start, end, "key_hex"));
    sy::lora::kdf(m, d2, out);  // v1-Label über dieselbe Zahl: anderer Schlüssel
    CHECK(hex(out, 16) != field(j, start, end, "key_hex"));
    n2++;
  }
  CHECK(n2 == 16);
  printf("sha256_test: %d Prüfungen, %d Fehler (%d KDF-, %d Entsperr-, %d v2-Vektoren)\n", checks, fails, nk, nu, n2);
  return fails ? 1 : 0;
}
