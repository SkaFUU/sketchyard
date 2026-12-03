// Impulszähler S0 → Home Assistant Energie-Dashboard.
// Zählt die Impulse eines Strom-Zwischenzählers und meldet Energie (kWh) und Leistung (W).
// Der Zähler S0 steht in der Pin-Tabelle (Gerät → E/A) als „Impuls“ mit „Zählerstand behalten“:
// Der Stand übersteht Neustart, OTA-Update und Stromausfall (Sicherung alle 10 min im Flash).
#include "sketchyard_config.h"
#include <Sketchyard.h>
#include "src/config.h"

Sketchyard node;
float impProKWh = IMPULSE_PRO_KWH;

HaSensor energie("energie");
HaSensor leistung("leistung");
HaNumber impulse("imp_pro_kwh");

void setup() {
  node.begin();

  energie.setName("Energie");
  energie.setDeviceClass("energy");
  energie.setStateClass("total_increasing");  // so nimmt es das Energie-Dashboard
  energie.setUnit("kWh");
  energie.setPrecision(3);

  leistung.setName("Leistung");
  leistung.setDeviceClass("power");
  leistung.setStateClass("measurement");
  leistung.setUnit("W");
  leistung.setPrecision(0);

  impulse.setName("Impulse pro kWh");
  impulse.setMin(1);
  impulse.setMax(10000);
  impulse.setStep(1);
  impulse.setMode(HaNumber::Box);
  impulse.setEntityCategory(HaEntity::Config);
  impulse.setRestore(true);
  impulse.setCurrentState(IMPULSE_PRO_KWH);
  impulse.onCommand([](float v, HaNumber*) {
    if (v >= 1) impProKWh = v;
  });

  static const char* const woher[] = {"neu", "aus dem RAM (Neustart)", "aus dem Flash"};
  node.log(SyLevel::Info, "ImpulsZaehler: %lu Impulse, Stand %s", (unsigned long)io.S0.count(), woher[io.S0.restoredFrom()]);
}

void loop() {
  node.loop();
  static uint32_t t = 0;
  if (millis() - t < MELDE_S * 1000UL) return;
  t = millis();
  energie.setValue(io.S0.count() / impProKWh);
  leistung.setValue(io.S0.perHour() * 1000 / impProKWh);  // Impulse/h ÷ Impulse/kWh = kW
}
