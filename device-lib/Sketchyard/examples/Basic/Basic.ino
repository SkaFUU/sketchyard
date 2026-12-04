// Sketchyard – smallest example. Without the app: set the SY_* values here yourself.
#define SKETCHYARD_DEVICE "example"
#define FW_VERSION "1.0.0"
#define SY_NETWORK 1                 // 1 = WiFi, 2 = Ethernet (arduino-pico)
#define SY_WIFI_SSID "MyWiFi"
#define SY_WIFI_PASSWORD "secret"
#define SKETCHYARD_OTA_PASSWORD "ota-password"
#include <Sketchyard.h>

Sketchyard node;

void setup() {
  node.begin();
  node.log(SyLevel::Info, "Example running");
}

void loop() {
  node.loop();
}
