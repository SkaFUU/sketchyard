#pragma once
// One greenhouse: window open above setpoint + hysteresis/2, closed below setpoint − hysteresis/2.
// It only switches when a threshold is crossed – so a manual command from HA stays until the
// temperature crosses a threshold the next time.
#include <Sketchyard.h>
#include "config.h"

struct House {
  const char* name;
  SyDS18B20& temp;
  SyRelay& window;
  float setpoint;
  int8_t last = -1;  // last decision of the automatic: -1 none, 0 closed, 1 open

  void check(Sketchyard& node) {
    if (!temp.ok()) {
      // without a reading rather closed (rain, cold) – once, then leave it alone
      if (last != 0) {
        window.off();
        last = 0;
        node.log(SyLevel::Warn, "%s: no reading – window closed", name);
      }
      return;
    }
    float t = temp.temperature();
    int8_t next = last;
    if (t >= setpoint + HYSTERESIS / 2) next = 1;
    else if (t <= setpoint - HYSTERESIS / 2) next = 0;
    if (next != last && next >= 0) {
      last = next;
      window.set(next == 1);  // reports the state to HA itself
      node.log(SyLevel::Info, "%s: %.1f °C → window %s", name, t, next ? "open" : "closed");
    }
  }
};
