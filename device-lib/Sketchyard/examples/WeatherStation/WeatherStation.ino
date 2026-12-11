// Weather station: BME280 and a text LCD (16x2 or 20x4) on the same I2C bus.
// Pins and settings are in the pin table (device → I/O):
//   WEATHER  BME280, SDA + SCL, address 0x76 (temperature, humidity, pressure → Home Assistant)
//   LCD      Text LCD (I2C), same SDA + SCL, address 0x27, size 16x2 (20x4: just change the size)
// On ESP/Pico: LCD backpack at 5 V, SDA/SCL through a level shifter (BSS138), BME280 on the 3.3 V side.
//
// Display 16x2:  line 1 temperature and humidity, line 2 pressure and its change over 3 hours.
// Display 20x4:  in addition line 3 dew point, line 4 min/max since midnight (with block time and a
//                valid clock) or the uptime.
// In Home Assistant: the BME280 values (from the pin table), plus "Dew point" and "Pressure trend 3 h".
#include "sketchyard_config.h"
#include <Sketchyard.h>
#include "src/weather.h"

Sketchyard node;
HaSensor dew("dew_point");
HaSensor trendHa("pressure_trend");
PressureTrend trend;

uint32_t lastShow = 0, lastSample = 0, lastHa = 0;
bool sampled = false;
float tMin = NAN, tMax = NAN;
uint8_t minMaxDay = 0;

void setup() {
  node.begin();

  dew.setName("Dew point");
  dew.setUnit("°C");
  dew.setDeviceClass("temperature");
  dew.setStateClass("measurement");
  dew.setPrecision(1);
  dew.setExpireAfter(300);  // no new value for 5 min (sensor missing) → HA shows "unavailable"
  dew.setAvailability(true);

  trendHa.setName("Pressure trend 3 h");
  trendHa.setUnit("hPa");
  trendHa.setDeviceClass("pressure");
  trendHa.setStateClass("measurement");
  trendHa.setPrecision(1);
  trendHa.setIcon("mdi:trending-up");
  trendHa.setExpireAfter(900);
  trendHa.setAvailability(false);  // "unavailable" until 3 hours of samples are there
}

// To Home Assistant: a value, or "unavailable" right away when there is none (sensor missing, trend
// started again) – without waiting for "expire after"
void haSend(HaSensor& s, float v) {
  s.setAvailability(!isnan(v));
  if (!isnan(v)) s.setValue(v, true);
}

// Min/max temperature since midnight – only with a valid clock (block time), otherwise NAN.
bool minMax(float t) {
#if SY_TIME
  if (!node.timeValid()) return false;
  SyTime now = node.time();
  if (now.day != minMaxDay) {  // new day (or first valid time): start again
    minMaxDay = now.day;
    tMin = tMax = t;
  }
  if (t < tMin) tMin = t;
  if (t > tMax) tMax = t;
  return true;
#else
  (void)t;
  return false;
#endif
}

void showUptime(uint8_t row) {
  uint32_t s = millis() / 1000;
  io.LCD.print(row, "Up %lud %02lu:%02lu", (unsigned long)(s / 86400), (unsigned long)(s / 3600 % 24), (unsigned long)(s / 60 % 60));
}

void loop() {
  node.loop();

  // pressure sample every 5 minutes (the first one right away); a missing sensor starts the trend again
  if (!sampled || millis() - lastSample >= 5UL * 60 * 1000) {
    sampled = true;
    lastSample = millis();
    if (io.WEATHER.ok()) trend.add(io.WEATHER.pressure());
    else trend.clear();
  }

  if (millis() - lastShow < 1000) return;  // once per second; only changed characters go to the display
  lastShow = millis();
  bool four = io.LCD.rows() >= 4;

  if (!io.WEATHER.ok()) {  // never show old numbers
    trend.clear();  // the trend starts again with the sensor
    haSend(dew, NAN);
    haSend(trendHa, NAN);
    lastHa = 0;  // when the sensor is back, its values go out at once
    io.LCD.print(0, "Sensor missing");
    io.LCD.print(1, "check wiring");
    if (four) {
      io.LCD.print(2, "%s", "");  // empty line
      showUptime(3);
    }
    return;
  }

  float t = io.WEATHER.temperature(), h = io.WEATHER.humidity(), p = io.WEATHER.pressure();
  float d = dewPoint(t, h);
  float tr = trend.trend();
  bool mm = minMax(t);

  io.LCD.print(0, "%.1f°C  %.0f%%", t, h);
  if (isnan(tr)) io.LCD.print(1, "%.1f hPa", p);  // trend after 3 hours
  else io.LCD.print(1, "%.1fhPa %+.1f", p, tr);
  if (four) {
    io.LCD.print(2, "Dew point %.1f°C", d);
    if (mm) io.LCD.print(3, "Min %.1f Max %.1f", tMin, tMax);
    else showUptime(3);
  }

  // Home Assistant: every 60 s, also unchanged values (keeps "expire after" from running out)
  if (millis() - lastHa >= 60000UL || lastHa == 0) {
    lastHa = millis();
    haSend(dew, d);
    haSend(trendHa, tr);
  }
}
