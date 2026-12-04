// Timer switch with sun times (block time):
//   shutter        up at sunrise, on weekdays not before 6:30, Sat/Sun not before 8:00
//                  down 15 min after sunset
//   outdoor light  on at sunset, off at 23:00
// Safe: without a valid time (no network, not synchronised yet) nothing switches by time.
// HA switches, the push button and "automatic off" always work. SHUTTER_UP/SHUTTER_DOWN are
// interlocked in the pin table (never both on, pause when changing over) and run 60 s at most.
#include "sketchyard_config.h"
#include <Sketchyard.h>
#include "src/config.h"
#include "src/switchtime.h"

Sketchyard node;
HaSwitch automatic("automatic");
HaSensor sunToday("sun_today");

SwitchTime shutterUp, shutterDown, lightOn, lightOff;
plc::TON runUp, runDown;  // motor run time: off again after RUN_TIME_MS (even if HA switched it on)
bool lastUp = false;

void setup() {
  node.begin();
  automatic.setName("Automatic");
  automatic.setIcon("mdi:clock-outline");
  automatic.setRestore(true);  // state from HA after a restart
  automatic.setCurrentState(true);
  sunToday.setName("Sun times today");
  sunToday.setIcon("mdi:weather-sunset");
}

/** sun times today, otherwise the fallback times from config.h. */
void sun(int& rise, int& set) {
  sy::SunTimes s = node.sun();
  rise = s.rise >= 0 ? s.rise : FALLBACK_SUNRISE;
  set = s.set >= 0 ? s.set : FALLBACK_SUNSET;
}

void loop() {
  node.loop();
  SyTime t = node.time();

  // ---- automatic (only with a valid time – SwitchTime::due checks that) ----
  int sunrise, sunset;
  sun(sunrise, sunset);
  bool weekend = t.weekday >= 6;
  int up = max(sunrise, weekend ? UP_EARLIEST_WEEKEND : UP_EARLIEST_WEEKDAY);
  int down = sunset + DOWN_AFTER_SUNSET;
  bool startUp = false, startDown = false;
  if (automatic.getCurrentState()) {
    startUp = shutterUp.due(t, up);
    startDown = shutterDown.due(t, down);
    if (lightOn.due(t, sunset)) io.LIGHT.on();
    if (lightOff.due(t, LIGHT_OFF)) io.LIGHT.off();
  }

  // ---- push button: short = opposite direction of the last run ----
  if (io.BUTTON.clicked()) (lastUp ? startDown : startUp) = true;

  // ---- motor: interlock and change-over pause are done by the pin table (DOWN on → UP off at once) ----
  if (startUp) {
    io.SHUTTER_UP.on();
    lastUp = true;
  }
  if (startDown) {
    io.SHUTTER_DOWN.on();
    lastUp = false;
  }
  if (runUp(io.SHUTTER_UP.isOn(), RUN_TIME_MS)) io.SHUTTER_UP.off();
  if (runDown(io.SHUTTER_DOWN.isOn(), RUN_TIME_MS)) io.SHUTTER_DOWN.off();

  // ---- display in HA, once a minute ----
  static uint16_t reported = 0xFFFF;
  if (t.valid && t.dayMinute != reported) {
    reported = t.dayMinute;
    char txt[48];
    snprintf(txt, sizeof(txt), "up %02d:%02d, down %02d:%02d", up / 60, up % 60, down / 60, down % 60);
    sunToday.setValue(txt);
  } else if (!t.valid && reported != 0xFFFE) {
    reported = 0xFFFE;
    sunToday.setValue("time not valid yet");
  }
}
