// Sketchyard – kleinstes Beispiel. Ohne die App: SY_*-Werte hier selbst setzen.
#define SKETCHYARD_DEVICE "beispiel"
#define FW_VERSION "1.0.0"
#define SY_NETWORK 1                 // 1 = WLAN, 2 = Ethernet (arduino-pico)
#define SY_WIFI_SSID "MeinWLAN"
#define SY_WIFI_PASSWORD "geheim"
#define SKETCHYARD_OTA_PASSWORD "ota-passwort"
#include <Sketchyard.h>

Sketchyard node;

void setup() {
  node.begin();
  node.log(SyLevel::Info, "Beispiel läuft");
}

void loop() {
  node.loop();
}
