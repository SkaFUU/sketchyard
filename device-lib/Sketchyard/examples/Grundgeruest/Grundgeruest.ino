// Grundgerüst in Profi-Struktur: schlanke Hauptdatei, Arbeit in Modulen unter src/.
// Jedes Modul ist eine Funktionseinheit (wie ein FB in der SPS) mit begin() und update().
// loop() wartet nie – Zeiten über millis() bzw. plc::TON/TOF/TP.
// Netzwerk, OTA, Status und Logs: Reiter „Bausteine“ (Geräte-Bibliothek Sketchyard).
#include "sketchyard_config.h"
#include <Sketchyard.h>
#include "src/config.h"
#include "src/blinker.h"
#include "src/eingang.h"

Sketchyard node;
Blinker blinker(LED_PIN, BLINK_MS);
Eingang taster(TASTER_PIN, ENTPRELL_MS);

void setup() {
  node.begin();  // Netzwerk, OTA-Fenster, Safe-Mode – danach der eigene Code
  blinker.begin();
  taster.begin();
  node.log(SyLevel::Info, "Grundgerüst %s gestartet", FW_VERSION);
}

void loop() {
  node.loop();  // zuerst: Netzwerk, OTA, Status, Watchdog
  blinker.update();
  taster.update();
  if (taster.steigend()) node.log(SyLevel::Info, "Taster gedrückt");
  if (taster.fallend()) node.log(SyLevel::Info, "Taster losgelassen");
}
