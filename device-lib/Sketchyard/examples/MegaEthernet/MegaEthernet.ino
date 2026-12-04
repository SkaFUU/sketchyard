// Arduino Mega 2560 + Ethernet shield (W5100/W5500) → Home Assistant, slim.
// Without the other blocks (no OTA, no status, no logs over the network): only SketchyardHA.h –
// like ArduinoHA, but with restore after a restart and the same entities as on the ESP.
//   4 relays       → switches in HA (after a restart the last state from the broker)
//   2 contacts     → binary sensors (door, end switch …)
//   1 analog value → sensor (e.g. voltage 0–5 V)
// Broker address and access as parameters of the device (MQTT_HOST, MQTT_USER, MQTT_PASS as !secret).
// Flash via USB. About 30 KB flash and 2.5 KB RAM (of 8 KB).
#include "sketchyard_config.h"
#include <SPI.h>
#include <Ethernet.h>
#include <SketchyardHA.h>
#include "src/config.h"

byte mac[] = {0x02, 0x53, 0x59, 0x00, 0x00, MAC_LAST_BYTE};
EthernetClient eth;
SketchyardHA ha(eth, DEVICE_ID, DEVICE_NAME);

// ---- relays (active LOW like most relay modules) ----
const uint8_t RELAY_PINS[4] = {22, 23, 24, 25};
HaSwitch relay1("relay1"), relay2("relay2"), relay3("relay3"), relay4("relay4");
HaSwitch* const relays[4] = {&relay1, &relay2, &relay3, &relay4};

void switchRelay(uint8_t i, bool on) {
  digitalWrite(RELAY_PINS[i], on ? LOW : HIGH);
  relays[i]->setState(on);
}

// ---- contacts to GND (internal pull-up), debounced ----
const uint8_t CONTACT_PINS[2] = {30, 31};
HaBinarySensor contact1("contact1"), contact2("contact2");
HaBinarySensor* const contacts[2] = {&contact1, &contact2};
bool contactState[2];
uint32_t contactSince[2];

// ---- analog value ----
HaSensor voltage("voltage");

void setup() {
  Serial.begin(115200);
  // deselect the SD card of the shield (pin 4), otherwise it disturbs the SPI bus
  pinMode(4, OUTPUT);
  digitalWrite(4, HIGH);

  for (uint8_t i = 0; i < 4; i++) {
    digitalWrite(RELAY_PINS[i], HIGH);  // first the idle level (off) …
    pinMode(RELAY_PINS[i], OUTPUT);     // … then output – no twitching at start
  }
  relay1.setName("Relay 1");
  relay2.setName("Relay 2");
  relay3.setName("Relay 3");
  relay4.setName("Relay 4");
  for (uint8_t i = 0; i < 4; i++) {
    relays[i]->setRestore(true);
    relays[i]->onCommand([](bool on, HaSwitch* s) {
      for (uint8_t k = 0; k < 4; k++)
        if (relays[k] == s) switchRelay(k, on);
    });
  }

  contact1.setName("Contact 1");
  contact2.setName("Contact 2");
  for (uint8_t i = 0; i < 2; i++) {
    pinMode(CONTACT_PINS[i], INPUT_PULLUP);
    contactState[i] = digitalRead(CONTACT_PINS[i]) == LOW;
    contacts[i]->setCurrentState(contactState[i]);
  }

  voltage.setName("Voltage A0");
  voltage.setDeviceClass("voltage");
  voltage.setStateClass("measurement");
  voltage.setUnit("V");
  voltage.setPrecision(2);

  Serial.println(F("Ethernet (DHCP) …"));
  if (Ethernet.begin(mac, 15000, 2000) == 0) {
    Serial.println(F("No DHCP – fixed address from config.h"));
    Ethernet.begin(mac, IPAddress(FIXED_IP));
  }
  Serial.print(F("IP "));
  Serial.println(Ethernet.localIP());
  ha.begin(MQTT_HOST, MQTT_USER, MQTT_PASS);
}

void loop() {
  Ethernet.maintain();
  ha.loop();

  uint32_t now = millis();
  for (uint8_t i = 0; i < 2; i++) {
    bool raw = digitalRead(CONTACT_PINS[i]) == LOW;
    if (raw == contactState[i]) contactSince[i] = now;
    else if (now - contactSince[i] >= 50) {  // stable for 50 ms → valid
      contactState[i] = raw;
      contacts[i]->setState(raw);
    }
  }

  static uint32_t t = 0;
  if (now - t >= 10000) {
    t = now;
    voltage.setValue(analogRead(A0) * 5.0f / 1023);
  }
}
