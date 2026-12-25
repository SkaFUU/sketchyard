// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
// Host-Test Migrationshilfen: Ha::setLegacyRestore – alte ArduinoHA-Werte (<base>/<key>/[bri_|rgb_|…]
// stat_t|cmd_t) beim ersten Wiederherstellen übernehmen, nur mit setRestore, neues Topic gewinnt (in
// jeder Reihenfolge), stat_t gewinnt gegen cmd_t, Licht bekommt alle Attribute (F_SET-Fix), Abo danach weg.
//   g++ -std=gnu++17 -Wall -Wextra -Ifakeha -I../src halegacy_test.cpp -o /tmp/hlg && /tmp/hlg
#include <stdio.h>
#include <string>
#include "sy/ha.h"

static int fails = 0, checks = 0;
#define CHECK(c)                                            \
  do {                                                      \
    checks++;                                               \
    if (!(c)) {                                             \
      fails++;                                              \
      printf("FEHLER %s:%d: %s\n", __FILE__, __LINE__, #c); \
    }                                                       \
  } while (0)

static FakeClient net;
static sy::Mqtt mq;
static std::string tx() {
  std::string r(reinterpret_cast<const char*>(net.tx), net.txLen);
  net.txLen = 0;
  return r;
}
static void onMsg(const char* t, const char* p, void*) { sy::Ha::get().message(t, p); }
static void pump(uint32_t ms) {
  for (uint32_t k = 0; k < ms; k += 5) {
    fakeNow += 5;
    mq.loop();
    sy::Ha::get().loop();
  }
}
static void msg(const char* t, const char* p) { sy::Ha::get().message(t, p); }

static HaSwitch sw("sw");        // nur altes Topic → übernehmen
static HaSwitch swNew("swn");    // neues + altes → neu gewinnt (alt kommt zuerst)
static HaSwitch swNew2("swn2");  // neues + altes → neu gewinnt (alt kommt danach)
static HaSwitch noRest("nr");    // ohne setRestore → ignoriert
static HaSwitch statCmd("sc");   // stat_t gewinnt gegen cmd_t
static HaNumber num("num");
static HaLight light("lt", HaLight::Brightness | HaLight::Rgb);
static HaLight lightNew("ln", HaLight::Brightness);  // neue Topics: st + bri (F_SET-Fix)
static HaSwitch late("late");    // altes Topic nach dem Fenster → ignoriert

int main() {
  mq.setClient(net);
  mq.onMessage(&onMsg, nullptr);
  sy::Ha& ha = sy::Ha::get();
  ha.begin(mq, "t", "sketchyard/t/dev/avail", "T", "1.0");
  ha.setLegacyRestore("aha/T");
  for (HaEntity* e : {(HaEntity*)&sw, (HaEntity*)&swNew, (HaEntity*)&swNew2, (HaEntity*)&statCmd,
                      (HaEntity*)&num, (HaEntity*)&light, (HaEntity*)&lightNew, (HaEntity*)&late})
    static_cast<HaCommandEntity*>(e)->setRestore(true);

  const uint8_t ack[] = {0x20, 2, 0, 0};
  net.feed(ack, 4);
  CHECK(mq.connect("b", 1883, "sy-t", nullptr, nullptr, nullptr, nullptr));
  ha.connected();
  std::string s = tx();
  CHECK(s.find("aha/T/+/+") != std::string::npos);  // altes Abo

  msg("aha/T/sw/stat_t", "ON");
  msg("aha/T/swn/cmd_t", "ON");
  msg("sketchyard/t/ha/swn/s/st", "OFF");
  msg("sketchyard/t/ha/swn2/s/st", "OFF");
  msg("aha/T/swn2/stat_t", "ON");
  msg("aha/T/nr/cmd_t", "ON");
  msg("aha/T/sc/stat_t", "ON");
  msg("aha/T/sc/cmd_t", "OFF");
  msg("aha/T/num/cmd_t", "42.5");
  msg("aha/T/lt/stat_t", "ON");
  msg("aha/T/lt/bri_stat_t", "77");
  msg("aha/T/lt/rgb_stat_t", "1,2,3");
  msg("aha/T/lt/attr_t", "{}");  // unbekannte Endung
  msg("sketchyard/t/ha/ln/s/st", "ON");
  msg("sketchyard/t/ha/ln/s/bri", "99");
  msg("aha/T/ln/bri_stat_t", "5");
  CHECK(!sw.getCurrentState());  // erst am Ende des Fensters
  pump(3000);
  s = tx();
  CHECK(s.find("aha/T/+/+") != std::string::npos);  // abbestellt (UNSUBSCRIBE)

  CHECK(sw.getCurrentState());
  CHECK(!swNew.getCurrentState());
  CHECK(!swNew2.getCurrentState());
  CHECK(!noRest.getCurrentState());
  CHECK(statCmd.getCurrentState());
  CHECK(num.getCurrentState() > 42.4f && num.getCurrentState() < 42.6f);
  CHECK(light.getCurrentState());
  CHECK(light.getCurrentBrightness() == 77);
  CHECK(light.getCurrentRGBColor().r == 1 && light.getCurrentRGBColor().g == 2 && light.getCurrentRGBColor().b == 3);
  CHECK(lightNew.getCurrentState());
  CHECK(lightNew.getCurrentBrightness() == 99);  // vorher: nur st, bri verworfen

  msg("aha/T/late/cmd_t", "ON");
  pump(100);
  CHECK(!late.getCurrentState());

  // Zustände werden unter dem neuen Topic gemeldet
  CHECK(s.find("sketchyard/t/ha/sw/s/stON") != std::string::npos);
  CHECK(s.find("sketchyard/t/ha/lt/s/bri77") != std::string::npos);

  printf("%d/%d Prüfungen OK\n", checks - fails, checks);
  return fails ? 1 : 0;
}
