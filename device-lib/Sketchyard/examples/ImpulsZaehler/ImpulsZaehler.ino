// Impulszähler S0 → Home Assistant Energie-Dashboard.
// Zählt die Impulse eines Strom-Zwischenzählers und meldet Energie (kWh) und Leistung (W).
// Die Energie ist „total_increasing“: Nach einem Neustart beginnt das Gerät bei 0, HA erkennt das
// und zählt im Dashboard richtig weiter.
#include "sketchyard_config.h"
#include <Sketchyard.h>
#include "src/config.h"
#include "src/s0zaehler.h"

Sketchyard node;
S0Zaehler zaehler;
float impProKWh = IMPULSE_PRO_KWH;

HaSensor energie("energie");
HaSensor leistung("leistung");
HaNumber impulse("imp_pro_kwh");

void setup() {
  node.begin();
  zaehler.begin(S0_PIN);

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

  node.log(SyLevel::Info, "ImpulsZaehler %s gestartet, %d imp/kWh", FW_VERSION, (int)impProKWh);
}

void loop() {
  node.loop();
  static uint32_t t = 0;
  if (millis() - t < MELDE_S * 1000UL) return;
  t = millis();
  energie.setValue(zaehler.kWh(impProKWh));
  leistung.setValue(zaehler.watt(impProKWh));
}
