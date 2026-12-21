// Watch and change values live (SY_WATCH, library 0.21):
//   The pump waters every PAUSE_MIN minutes for RUN_S seconds. Workspace → Log → "Watch" shows the
//   variables below live; RUN_S, PAUSE_MIN and enabled can be changed there after "Enable control".
// SY_WATCH(var, "Name")              read only
// SY_WATCH_RW(var, "Name", min, max) writable from the app, the device refuses values outside min..max
// Only global or static variables. Never passwords or keys: the values go over MQTT in plain text.
// Changes from the app are not saved – after a restart the values below apply again.
#include "sketchyard_config.h"
#include <Sketchyard.h>

Sketchyard node;

// ---- settings, writable from the app ----
uint16_t runSeconds = 30;  // pump on per run
uint16_t pauseMinutes = 60;  // pause between runs
bool enabled = true;  // false = only the push button starts a run
SY_WATCH_RW(runSeconds, "RUN_S", 5, 300);
SY_WATCH_RW(pauseMinutes, "PAUSE_MIN", 1, 1440);
SY_WATCH_RW(enabled, "enabled", 0, 1);

// ---- state, read only ----
uint32_t runs = 0;  // runs since start
float minutesToNext = 0;  // time until the next run
bool pumpOn = false;
char state[24] = "start";
SY_WATCH(runs, "runs");
SY_WATCH(minutesToNext, "next in (min)");
SY_WATCH(pumpOn, "pump");
SY_WATCH(state, "state");

uint32_t phaseStart = 0;  // millis() when the current run or pause started

void setup() {
  node.begin();
}

void startRun(const char* why) {
  io.PUMP.on();
  phaseStart = millis();
  runs++;
  strncpy(state, why, sizeof(state) - 1);
  node.log(SyLevel::Info, "Pump on (%s), %u s", why, (unsigned)runSeconds);
}

void loop() {
  node.loop();
  uint32_t now = millis();
  uint32_t since = now - phaseStart;

  if (io.BUTTON.clicked() && !io.PUMP.isOn()) startRun("button");

  if (io.PUMP.isOn()) {
    if (since >= runSeconds * 1000UL) {
      io.PUMP.off();
      phaseStart = now;
      strncpy(state, "pause", sizeof(state) - 1);
    }
  } else if (enabled && since >= pauseMinutes * 60000UL) {
    startRun("interval");
  } else if (!enabled) {
    strncpy(state, "off (button only)", sizeof(state) - 1);
  }

  pumpOn = io.PUMP.isOn();
  uint32_t pauseMs = pauseMinutes * 60000UL;
  minutesToNext = (!enabled || pumpOn || since >= pauseMs) ? 0 : (pauseMs - since) / 60000.0f;
}