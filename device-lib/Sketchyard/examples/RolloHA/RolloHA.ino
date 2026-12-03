// Rollladen / Jalousie in Home Assistant: Auf, Ab, Stopp, Position und Lamellen-Neigung.
// Position über die Laufzeit (kein Endschalter-Sensor nötig), zwei Taster vor Ort.
// Gerät in Sketchyard als „geschützt“ markieren – es bewegt etwas.
#include "sketchyard_config.h"
#include <Sketchyard.h>
#include "src/config.h"
#include "src/rollo.h"
#include "src/eingang.h"

Sketchyard node;
Rollo rollo(AUF_PIN, AB_PIN, MOTOR_AKTIV_HIGH, LAUFZEIT_MS, WENDEZEIT_MS);
Eingang tasterAuf(TASTER_AUF_PIN, 30);
Eingang tasterAb(TASTER_AB_PIN, 30);
HaCover cover("rollo", true);  // true = mit Position

void setup() {
  node.begin();
  rollo.begin();
  tasterAuf.begin();
  tasterAb.begin();

  cover.setName("Rollo");
  cover.setDeviceClass(rollo.hatLamellen() ? "blind" : "shutter");
  cover.onCommand([](HaCover::Command c, HaCover*) {
    if (c == HaCover::CmdOpen) rollo.fahre(100);
    else if (c == HaCover::CmdClose) rollo.fahre(0);
    else rollo.stop();  // Stopp und „Neigung stoppen“
  });
  cover.onPositionCommand([](int16_t p, HaCover* s) {
    rollo.fahre(p);
    s->setPosition(rollo.position());  // HA zeigt den echten Stand, nicht gleich das Ziel
  });
  if (rollo.hatLamellen()) {
    cover.enableTilt();  // 0 = Lamellen zu … 100 = offen
    cover.onTiltCommand([](int16_t t, HaCover* s) {
      rollo.neige(t);
      s->setTilt(rollo.neigung() < 0 ? 50 : rollo.neigung());
    });
  }
  node.log(SyLevel::Info, "RolloHA %s gestartet – Position unbekannt bis zur ersten Fahrt ans Ende", FW_VERSION);
}

void loop() {
  node.loop();
  rollo.update();
  tasterAuf.update();
  tasterAb.update();
  // Taster wie üblich: kurz drücken fährt, nochmal drücken stoppt
  if (tasterAuf.steigend()) rollo.richtung() ? rollo.stop() : rollo.fahre(100);
  if (tasterAb.steigend()) rollo.richtung() ? rollo.stop() : rollo.fahre(0);

  static uint32_t t = 0;  // Stand an HA melden (alle 0,5 s, nur bei Änderung)
  if (millis() - t < 500) return;
  t = millis();
  int16_t p = rollo.position();
  int8_t r = rollo.richtung();
  cover.setState(r > 0 ? HaCover::Opening : r < 0 ? HaCover::Closing : p < 0 ? HaCover::Stopped : p == 0 ? HaCover::Closed : HaCover::Open);
  if (p >= 0) cover.setPosition(p);
  if (rollo.hatLamellen() && rollo.neigung() >= 0) cover.setTilt(rollo.neigung());
}
