// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
// Host-Test LoRa + Tiefschlaf + HA zusammen (1.1.3): echte Klassen Ha, LoraLink und Gateway, nur Funkchip und Flash sind
// nachgebaut (fakelora). Der Sketch setzt in jedem Aufwachen neue Werte, Wachzeit und Sendezeit sind knapp. Die Discovery
// muss trotzdem in jedem Fall fertig werden: alle Einträge, zu jedem ein Zustand, und die Liste (dev/ents). Das Gateway
// (offline nach 30 min ohne Uplink, läuft auch im Schlaf des Geräts) darf ein gesundes Gerät dabei und danach nie offline melden.
//   g++ -std=gnu++17 -Wall -Wextra -DESP32 -Ifakelora -Ifakeha -I../src lorawake_test.cpp -o /tmp/lorawake && /tmp/lorawake
#include <stdio.h>
#include <map>
#include <new>
#include <string>
#include <vector>
static unsigned long hz = 869525000UL;
static int sf = 7, rxMs = 1500;
#define SY_LORA 1
#define SY_LORA_FREQ_HZ hz
#define SY_LORA_SF sf
#define SY_LORA_RX_MS rxMs
#define SY_LORA_NET_ID 0x1234
#define SY_LORA_KEY "000102030405060708090a0b0c0d0e0f"
#include "sy/ha.h"
#include "sy/loragw.h"

static int fails = 0, checks = 0;
#define CHECK(c)                                            \
  do {                                                      \
    checks++;                                               \
    if (!(c)) {                                             \
      fails++;                                              \
      printf("FEHLER %s:%d: %s\n", __FILE__, __LINE__, #c); \
    }                                                       \
  } while (0)

namespace sy {
volatile bool loraIrq = false;
void loraIsr() { loraIrq = true; }
DutySnap loraDuty;
}  // namespace sy
namespace L = sy::lora;

// ---------- Gateway und Broker ----------
struct Io : L::GwIo {
  std::vector<std::string> pubs;  // Topic=Payload in der Reihenfolge der Ankunft
  uint32_t rng = 0x2468ACE1u;
  uint32_t random32() override { return rng ^= rng << 13, rng ^= rng >> 17, rng ^= rng << 5, rng; }
  bool publish(const char* t, const uint8_t* p, size_t l, bool) override { return pubs.push_back(std::string(t) + "=" + std::string((const char*)p, l)), true; }
  bool subscribe(const char*) override { return true; }
  bool saveGuard(uint32_t, const L::UpGuard::State&) override { return true; }
  bool saveCounter(uint32_t, uint32_t, uint32_t, uint32_t) override { return true; }
  bool saveSubs(uint32_t, const char*, size_t) override { return true; }
  bool saveMiss(uint32_t, uint8_t) override { return true; }
};
using Gw = L::Gateway<1>;
static Io* io;
static Gw* gw;
static const L::GwDevice DEVS[] = {{"t", SY_LORA_KEY, "sketchyard_t", "T"}};
static int lossPct = 0;
static bool lostNow() { return lossPct && (int)(io->random32() % 100) < lossPct; }
static size_t air(const uint8_t* f, size_t n, uint8_t* out) {
  if (lostNow()) return 0;
  gw->receive(f, n, -80, 7.0f, fakeNow);
  if (!gw->stageReply()) return 0;
  size_t l = gw->sealReply(out);
  bool fits = SX1262::active()->getTimeOnAir(l) / 1000 + 200 < (uint32_t)rxMs;  // wie loragw_radio.h: sonst sendet es nicht
  gw->replyDone(fits);
  return !fits || lostNow() ? 0 : l;
}

// ---------- Gerät: Ablauf wie Sketchyard.h ----------
static const uint32_t FW = 0x77770000u;
static L::SleepBlock rtc;
static uint32_t discTag, discDone;
static uint16_t discSafe;
static bool discAll;
alignas(sy::LoraLink) static uint8_t linkMem[sizeof(sy::LoraLink)];
alignas(HaSensor) static uint8_t entMem[32][sizeof(HaSensor)];
static char keys[32][16], names[32][32];
static sy::LoraLink& link() { return *reinterpret_cast<sy::LoraLink*>(linkMem); }
static HaSensor& ent(int i) { return *reinterpret_cast<HaSensor*>(entMem[i]); }
static void onMsg(const char* t, const char* p, void*) {
  sy::Ha& ha = sy::Ha::get();
  if (strcmp(t, "sketchyard/t/dev/cmd"))
    ha.message(t, p);
  else if (!strcmp(p, "discovery"))
    ha.setSkipDiscovery(false), sy::discRestart(discTag, discDone, discSafe), discAll = false, ha.connected();
}
static const uint32_t OFFLINE_MS = 1800000;  // wie SY_LORA_GW_OFFLINE_S
/** Ein Aufwachen (RAM neu) bis zum Schlaf. Der Sketch setzt nent neue Werte und will gleich wieder schlafen.
 *  onS: Gerät ohne Tiefschlaf – so lange an, jede Minute neue Werte. pinS: so früh weckt danach der Weckpin (0: nicht). */
static void wake(sy::Wake why, int nent, int no, uint32_t awakeS, uint32_t sleepS, uint32_t onS = 0, uint32_t pinS = 0) {
  static L::SleepBlock lw;
  sy::haFirst() = nullptr;
  sy::Ha& ha = *new (&sy::Ha::get()) sy::Ha();
  new (linkMem) sy::LoraLink();
  for (int i = nent - 1; i >= 0; i--) {
    snprintf(keys[i], sizeof keys[i], "wert_%d", i), snprintf(names[i], sizeof names[i], "Messwert Nummer %d", i);
    HaSensor& s = *new (entMem[i]) HaSensor(keys[i]);
    s.setName(names[i]), s.setUnit("°C"), s.setDeviceClass("temperature"), s.setIcon("mdi:thermometer");
  }
  uint32_t t0 = fakeNow;
  bool ok = L::sleepTake(rtc, why != sy::Wake::Start, FW, lw);
  CHECK(!link().begin("t", "homeassistant", ok ? &lw : nullptr));
  CHECK(link().resumed() == (why != sy::Wake::Start));
  link().onMessage(onMsg, nullptr);
  ha.begin(link(), "t", "sketchyard/t/dev/avail", "T", "1.0");
  ha.setSleepMode(sy::autoExpire(sleepS), false);
  ha.setSkipDiscovery(!sy::needDiscovery(why, discTag, FW));
  if (why == sy::Wake::Start) sy::discRestart(discTag, discDone, discSafe);
  if (discTag != FW && discDone) ha.setDiscoveryResume((uint16_t)discDone, !link().resumed() || lw.core.stateOpen);
  discSafe = (uint16_t)discDone, discAll = !sy::needDiscovery(why, discTag, FW);
  for (int i = 0; i < nent; i++) ent(i).setValue(no + i * 0.5f);
  link().connect("", 0, "", nullptr, nullptr, nullptr, nullptr);
  if (link().resumed()) ha.wakeQuiet(lw.ha, lw.haLen);
  ha.connected();
  link().subscribe("sketchyard/t/dev/cmd");
  auto track = [&] { link().discProgress(ha.configsSentCount(), ha.configsSent() && !ha.entsDue(), discSafe, discAll); };
  const uint32_t capMs = onS ? onS * 1000 : sy::awakeCapS(why, true, !discAll, 300, awakeS) * 1000;
  if (!onS) link().setSleepGap(sleepS, awakeS);
  uint32_t set = fakeNow;
  while (fakeNow - t0 < capMs) {
    fakeNow += 5;
    SX1262::active()->tick();
    link().loop(), ha.loop();
    if (discTag != FW) track();
    gw->loop(fakeNow, OFFLINE_MS);
    if (onS && fakeNow - set >= 60000) {
      set = fakeNow, no++;
      for (int i = 0; i < nent; i++) ent(i).setValue(no + i * 0.5f);
    }
    if (!onS && discAll && !ha.busy() && link().idle() && link().sent()) break;
  }
  for (uint32_t f0 = fakeNow; link().finishStep(fakeNow - f0 < 3000);) fakeNow += 1, SX1262::active()->tick();
  if (discTag != FW) track();
  sy::discCommit(discTag, discDone, true, discAll, discSafe, FW);
  link().disconnect();
  link().toSleep(rtc);
  rtc.haLen = 0;
  rtc.seal(FW);
  for (uint32_t s = 0; s < (pinS ? pinS : sleepS); s++) fakeNow += 1000, gw->loop(fakeNow, OFFLINE_MS);
}

struct Case {
  int sf;
  unsigned long hz;
  uint32_t awakeS;
  int nent, loss;
  int maxWakes;    // spätestens nach so vielen Aufwachen fertig
  int rx = 1500;  // Empfangsfenster (ms); mit 1500 passt bei SF11 kein Befehl hinein, bei SF12 gar keine Antwort
};
static const unsigned long P10 = 869525000UL, P1 = 868100000UL;

static size_t count(const std::string& t) {
  size_t n = 0;
  for (auto& p : io->pubs) n += !p.compare(0, t.size(), t);
  return n;
}
static std::string cfg(int i) { return "homeassistant/sensor/sketchyard_t/wert_" + std::to_string(i) + "/config="; }
static std::string st(int i) { return "sketchyard/t/ha/wert_" + std::to_string(i) + "/s/st="; }
static size_t offline() { return count("sketchyard/t/dev/avail=offline"); }
static void fresh(Io& broker, Gw* g) {
  fakeNvs.clear(), rtc.clear(), sy::loraDuty = sy::DutySnap();
  io = &broker, gw = g;
  gw->begin(DEVS, 1, "gateway", "sketchyard_gateway", "homeassistant", io, false, nullptr, SY_LORA_NET_ID);
  fakeNow += 7200000;
  discTag = discDone = 0;
}
static void check(const Case& c) {
  size_t miss = 0, twice = 0, noState = 0;
  for (int i = 0; i < c.nent; i++) {
    size_t n = count(cfg(i));
    miss += !n, twice += n > 1;
    bool seen = false, state = false;  // Zustand nach dem Eintrag
    for (auto& p : io->pubs) {
      seen |= !p.compare(0, cfg(i).size(), cfg(i));
      state |= seen && !p.compare(0, st(i).size(), st(i));
    }
    noState += !state;
  }
  bool list = count("sketchyard/t/dev/ents={\"n\":" + std::to_string(c.nent) + ",") >= 1;
  if (!c.loss) CHECK(!miss && !twice && !noState && list);
  if (miss || twice || noState || !list) printf("   fehlend %zu, doppelt %zu, ohne Zustand %zu, Liste %d\n", miss, twice, noState, list);
}

int main() {
  fakeAir = air;
  const Case cases[] = {
      // SF, Band, wach, Einträge, Verlust, höchstens so viele Aufwachen
      {7, P10, 30, 8, 0, 10},    {7, P10, 30, 25, 0, 20},   {9, P10, 30, 15, 0, 30},   {11, P10, 30, 25, 0, 60},
      {12, P10, 30, 15, 0, 40},  {7, P10, 5, 15, 0, 60},    {7, P10, 10, 25, 0, 60},   {12, P10, 10, 5, 0, 40},
      {11, P1, 30, 15, 0, 300},  {12, P1, 30, 5, 0, 300},   {12, P1, 5, 5, 0, 300},    {7, P1, 5, 15, 0, 100},
      {7, P10, 30, 15, 20, 40},  {11, P1, 30, 15, 20, 600}, {7, P10, 5, 15, 20, 90},
      {11, P10, 30, 25, 0, 60, 4000}, {11, P1, 30, 15, 0, 300, 4000}, {11, P1, 30, 15, 20, 600, 4000},
      {12, P10, 30, 15, 0, 40, 4000}, {12, P10, 10, 5, 0, 40, 4000}, {12, P1, 30, 5, 0, 300, 4000}, {12, P1, 5, 5, 0, 300, 4000}, {12, P10, 30, 15, 20, 80, 4000},
  };
  for (const Case& c : cases)
    for (int mode = 0; mode < 2; mode++) {  // 0: nach dem Einschalten; 1: Befehl „discovery“ erst in einem Aufwachen
      if (mode && c.sf > 10 && c.rx < 4000) continue;
      sf = c.sf, hz = c.hz, rxMs = c.rx, lossPct = 0;
      Io broker;
      Gw* g = new Gw();
      fresh(broker, g);
      int no = 1, n = 0;
      if (!mode) lossPct = c.loss;
      wake(sy::Wake::Start, c.nent, no++, c.awakeS, 300);
      if (mode) {
        while (discTag != FW && n++ < c.maxWakes * 2) wake(sy::Wake::Timer, c.nent, no++, c.awakeS, 300);
        CHECK(discTag == FW);
        fakeNow += 7200000, gw->loop(fakeNow, OFFLINE_MS);  // so lange aus: zu Recht offline
        broker.pubs.clear();
        CHECK(gw->message("sketchyard/t/dev/cmd", "discovery"));
        for (n = 0; discTag == FW && n < 9; n++) wake(sy::Wake::Timer, c.nent, no++, c.awakeS, 300);
        lossPct = c.loss;
      }
      while (discTag != FW && n < c.maxWakes) n++, wake(sy::Wake::Timer, c.nent, no++, c.awakeS, 300);
      printf("SF%-2d %s wach %2u s, %2d Einträge, Verlust %2d %%, %s: %d Aufwachen%s\n", c.sf, c.hz == P1 ? " 1 %" : "10 %", c.awakeS, c.nent, c.loss,
             mode ? "Befehl" : "Start ", n, discTag == FW ? "" : "  NICHT FERTIG");
      CHECK(discTag == FW);
      check(c);
      if (!c.loss) CHECK(!offline());
      delete g;
    }

  // Danach: Werte füllen das Budget ständig, das Gerät bleibt trotzdem online (Abnahme 1.1.3: SF12 und 1 %)
  struct Run {
    int sf;
    unsigned long hz;
    int nent;
    uint32_t sleepS, awakeS;
  };
  const Run runs[] = {
      {12, P1, 2, 300, 30},  {12, P1, 5, 300, 30},   {12, P1, 15, 300, 30},  {12, P1, 15, 60, 30},   {12, P1, 15, 600, 30}, {12, P1, 15, 850, 30},
      {12, P1, 15, 900, 30}, {12, P1, 15, 1200, 30}, {12, P1, 15, 1650, 30}, {12, P1, 15, 300, 120}, {12, P10, 15, 300, 30}, {11, P1, 15, 300, 30},
      {10, P1, 15, 300, 30}, {7, P1, 15, 60, 30},    {12, P1, 15, 0, 0},     {11, P1, 15, 0, 0},
  };
  for (const Run& r : runs) {
    sf = r.sf, hz = r.hz, rxMs = 1500, lossPct = 0;
    Io broker;
    Gw* g = new Gw();
    fresh(broker, g);
    int no = 1, n = 0;
    size_t off0 = 0;
    if (!r.sleepS) {
      wake(sy::Wake::Start, r.nent, no, 30, 0, 86400);
    } else {
      wake(sy::Wake::Start, r.nent, no++, r.awakeS, r.sleepS);
      // Nach dem Einschalten bis 300 s wach: mit 1650 s Schlaf liegt schon das über 30 min, zählt hier nicht
      off0 = offline();
      while (discTag != FW && n++ < 3000) wake(sy::Wake::Timer, r.nent, no++, r.awakeS, r.sleepS);
      CHECK(discTag == FW);
      for (int k = 0; k < 200; k++) wake(sy::Wake::Timer, r.nent, no++, r.awakeS, r.sleepS);
    }
    printf("SF%-2d %s %2d Werte, Schlaf %4u s: %zu-mal offline, %zu Werte angekommen\n", r.sf, r.hz == P1 ? " 1 %" : "10 %", r.nent, r.sleepS, offline() - off0,
           count("sketchyard/t/ha/"));
    CHECK(offline() == off0 && (off0 == 0 || r.sleepS + 300 > 1800));
    delete g;
  }

  // Dasselbe, aber der Weckpin weckt unregelmäßig dazwischen: der nächste Schlaf dauert danach wieder voll
  uint32_t rng = 12345;
  auto rnd = [&](uint32_t m) { return rng ^= rng << 13, rng ^= rng >> 17, rng ^= rng << 5, rng % m; };
  const Run pins[] = {
      {12, P1, 15, 300, 30},  {12, P1, 15, 900, 30}, {12, P1, 15, 1200, 30}, {12, P1, 15, 1500, 30}, {12, P1, 5, 1200, 30},
      {12, P1, 15, 1200, 120}, {11, P1, 15, 1200, 30}, {11, P1, 15, 1500, 30}, {10, P1, 15, 1200, 30}, {12, P10, 15, 1500, 30}, {7, P1, 15, 1500, 30},
  };
  for (const Run& r : pins)
    for (uint32_t pct : {10u, 33u, 70u, 100u}) {
      sf = r.sf, hz = r.hz, rxMs = 1500, lossPct = 0;
      Io broker;
      Gw* g = new Gw();
      fresh(broker, g);
      int no = 1, n = 0;
      wake(sy::Wake::Start, r.nent, no++, r.awakeS, r.sleepS);
      size_t off0 = offline();
      while (discTag != FW && n++ < 3000) wake(sy::Wake::Timer, r.nent, no++, r.awakeS, r.sleepS);
      CHECK(discTag == FW);
      for (int k = 0; k < 400; k++) wake(sy::Wake::Timer, r.nent, no++, r.awakeS, r.sleepS, 0, rnd(100) < pct ? 1 + rnd(r.sleepS) : 0);
      printf("SF%-2d %s %2d Werte, Schlaf %4u s, wach %3u s, Weckpin %3u %%: %zu-mal offline\n", r.sf, r.hz == P1 ? " 1 %" : "10 %", r.nent, r.sleepS, r.awakeS, pct,
             offline() - off0);
      CHECK(offline() == off0);
      delete g;
    }

  printf("%d Prüfungen, %d Fehler\n", checks, fails);
  return fails ? 1 : 0;
}
