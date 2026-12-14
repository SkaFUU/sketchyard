// Presence switch with an HLK-LD2410C radar: a relay (light, fan) is on while someone is there - also
// sitting still - and goes off after the run-on time.
// Pins and settings are in the pin table (device → I/O):
//   RADAR  LD2410C, RX ← radar TX, TX → radar RX, OUT (recommended), VCC 5 V
//   LIGHT  relay module (or LED), on while someone is there plus the run-on time
// In Home Assistant: "Run-on time" (5-1800 s) and "Mode" (Auto / On / Off) - both are kept across
// restarts; until HA has sent them the start values from src/config.h apply. "Light" shows the relay.
// After a restart Auto waits for the stored mode (at most 10 s), so the relay does not switch on with
// the start value when the mode is Off. Without network or broker the start values apply after 10 s.
// From the pin table: presence, Moving, Still, both distances, Hold time and Max. gate of the radar.
//
// If the radar's serial data stop but OUT is connected, Auto keeps switching via OUT. Without any
// presence data the relay goes off after the run-on time. Both cases are logged once.
// Presence is smoothed: "there" counts at once, "gone" only after 1 s (no flickering log or light state).
#include "sketchyard_config.h"
#include <Sketchyard.h>
#include "src/config.h"
#include "src/runon.h"

Sketchyard node;
RunOn runOn;

HaNumber runOnHa("run_on");
HaSelect modeHa("mode");
HaBinarySensor lightHa("light");

enum Source : uint8_t { DATA, OUT_ONLY, NONE };
Source source = DATA;
uint32_t sourceSince = 0;
Presence presence;
bool lastOn = false;
bool modeKnown = false;  // HA has sent the mode (restore or change)

const uint32_t MODE_WAIT_MS = 10000;  // at most this long after the start

void setup() {
  node.begin();
  runOn.runOnS = START_RUN_ON_S;
  runOn.setMode((RunOn::Mode)START_MODE);

  runOnHa.setName("Run-on time");
  runOnHa.setUnit("s");
  runOnHa.setMin(5);
  runOnHa.setMax(1800);
  runOnHa.setStep(5);
  runOnHa.setMode(HaNumber::Box);
  runOnHa.setIcon("mdi:timer-outline");
  runOnHa.setEntityCategory(HaEntity::Config);
  runOnHa.setRestore(true);                 // fetch from the broker after a restart
  runOnHa.setCurrentState(START_RUN_ON_S);  // only the start value, if nothing is stored there
  runOnHa.onCommand([](float v, HaNumber*) {
    if (!(v >= 5 && v <= 1800)) return;  // also rejects NaN
    uint32_t s = (uint32_t)(v + 0.5f);
    static bool said = false;  // the first value from HA always, later only changes
    if (!said || s != runOn.runOnS) node.log(SyLevel::Info, "run-on %lu s", (unsigned long)s);
    said = true;
    runOn.runOnS = s;
  });

  modeHa.setName("Mode");
  modeHa.setOptions("Auto;On;Off");  // index 0, 1, 2 = RunOn::Mode
  modeHa.setIcon("mdi:motion-sensor");
  modeHa.setRestore(true);
  modeHa.setCurrentState(START_MODE);
  modeHa.onCommand([](int8_t i, HaSelect*) {
    if (i >= 0 && i <= 2) {
      runOn.setMode((RunOn::Mode)i);
      modeKnown = true;
    }
  });

  lightHa.setName("Light");
  lightHa.setDeviceClass("light");
  lightHa.setState(false);

  // run-on and mode come from HA right after this (restore) - no fixed value in the start line
  node.log(SyLevel::Info, "PresenceSwitch %s started", FW_VERSION);
}

// Where presence comes from: serial data, only the OUT pin, or nothing. Changes are logged once,
// after the radar's start (the first data come about 1-3 s after power-on).
void watchSource(uint32_t now) {
  Source s = io.RADAR.ok() ? DATA : io.RADAR.hasOut() ? OUT_ONLY : NONE;
  if (s == source) {
    sourceSince = now;
    return;
  }
  if (now < 5000 && s != DATA) return;    // radar still starting
  if (now - sourceSince < 2000) return;   // only a lasting change
  source = s;
  sourceSince = now;
  if (s == DATA) node.log(SyLevel::Info, "radar data back - Auto switches with full data again");
  else if (s == OUT_ONLY) node.log(SyLevel::Warn, "radar serial data missing - Auto keeps switching via OUT");
  else node.log(SyLevel::Warn, "no presence data (no serial data, no OUT pin) - light goes off after the run-on time");
}

void loop() {
  node.loop();
  uint32_t now = millis();
  watchSource(now);

  // present() reads OUT when it is connected (works without serial data), otherwise the data frames;
  // without data and OUT it is false - Auto then switches off after the run-on time
  // smoothed: "there" at once, "gone" only after 1 s without presence (the radar flickers at its edge)
  bool someone = presence.update(io.RADAR.present(), now);
  // after the start Auto stays off until the stored mode is there (at most MODE_WAIT_MS)
  bool waiting = !modeKnown && now < MODE_WAIT_MS;
  bool on = runOn.update(someone, now, waiting);
  io.LIGHT.set(on);
  if (on != lastOn) {
    lastOn = on;
    lightHa.setState(on);
    node.log(SyLevel::Info, "light %s", on ? "on" : "off");
  }
  if (presence.changed()) {  // log arrivals and departures
    unsigned cm = io.RADAR.detectCm();  // 0 without serial data (OUT pin only) - then no distance
    if (someone && cm) node.log(SyLevel::Info, "someone there, %u cm", cm);
    else if (someone) node.log(SyLevel::Info, "someone there");
    else if (runOn.mode() == RunOn::AUTO && on) node.log(SyLevel::Info, "nobody there - off in %lu s", (unsigned long)runOn.leftS(now));
    else node.log(SyLevel::Info, "nobody there");
  }
}
