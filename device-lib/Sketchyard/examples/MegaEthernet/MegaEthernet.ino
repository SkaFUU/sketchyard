// Arduino Mega 2560 + Ethernet-Shield (W5100/W5500) → Home Assistant, schlank.
// Ohne die übrigen Bausteine (kein OTA, kein Status, keine Logs übers Netz): nur SketchyardHA.h –
// wie ArduinoHA, aber mit Wiederherstellen nach Neustart und denselben Entitäten wie auf dem ESP.
//   4 Relais    → Schalter in HA (nach Neustart letzter Zustand vom Broker)
//   2 Kontakte  → Binärsensoren (Tür, Endschalter …)
//   1 Analogwert → Sensor (z. B. Spannung 0–5 V)
// Broker-Adresse und Zugang als Parameter des Geräts (MQTT_HOST, MQTT_USER, MQTT_PASS als !secret).
// Flashen über USB. Ca. 30 KB Flash und 2,5 KB RAM (von 8 KB).
#include "sketchyard_config.h"
#include <SPI.h>
#include <Ethernet.h>
#include <SketchyardHA.h>
#include "src/config.h"

byte mac[] = {0x02, 0x53, 0x59, 0x00, 0x00, MAC_LETZTES};
EthernetClient eth;
SketchyardHA ha(eth, GERAET_ID, GERAET_NAME);

// ---- Relais (aktiv LOW wie die meisten Relaismodule) ----
const uint8_t RELAIS_PIN[4] = {22, 23, 24, 25};
HaSwitch relais1("relais1"), relais2("relais2"), relais3("relais3"), relais4("relais4");
HaSwitch* const relais[4] = {&relais1, &relais2, &relais3, &relais4};

void schalte(uint8_t i, bool ein) {
  digitalWrite(RELAIS_PIN[i], ein ? LOW : HIGH);
  relais[i]->setState(ein);
}

// ---- Kontakte gegen GND (interner Pull-up), entprellt ----
const uint8_t KONTAKT_PIN[2] = {30, 31};
HaBinarySensor kontakt1("kontakt1"), kontakt2("kontakt2");
HaBinarySensor* const kontakt[2] = {&kontakt1, &kontakt2};
bool kontaktZustand[2];
uint32_t kontaktSeit[2];

// ---- Analogwert ----
HaSensor spannung("spannung");

void setup() {
  Serial.begin(115200);
  // SD-Karte des Shields abwählen (Pin 4), sonst stört sie den SPI-Bus
  pinMode(4, OUTPUT);
  digitalWrite(4, HIGH);

  for (uint8_t i = 0; i < 4; i++) {
    digitalWrite(RELAIS_PIN[i], HIGH);  // erst Ruhepegel (aus) …
    pinMode(RELAIS_PIN[i], OUTPUT);     // … dann Ausgang – kein Zucken beim Start
  }
  relais1.setName("Relais 1");
  relais2.setName("Relais 2");
  relais3.setName("Relais 3");
  relais4.setName("Relais 4");
  for (uint8_t i = 0; i < 4; i++) {
    relais[i]->setRestore(true);
    relais[i]->onCommand([](bool ein, HaSwitch* s) {
      for (uint8_t k = 0; k < 4; k++)
        if (relais[k] == s) schalte(k, ein);
    });
  }

  kontakt1.setName("Kontakt 1");
  kontakt2.setName("Kontakt 2");
  for (uint8_t i = 0; i < 2; i++) {
    pinMode(KONTAKT_PIN[i], INPUT_PULLUP);
    kontaktZustand[i] = digitalRead(KONTAKT_PIN[i]) == LOW;
    kontakt[i]->setCurrentState(kontaktZustand[i]);
  }

  spannung.setName("Spannung A0");
  spannung.setDeviceClass("voltage");
  spannung.setStateClass("measurement");
  spannung.setUnit("V");
  spannung.setPrecision(2);

  Serial.println(F("Ethernet (DHCP) …"));
  if (Ethernet.begin(mac, 15000, 2000) == 0) {
    Serial.println(F("Kein DHCP – feste Adresse aus config.h"));
    Ethernet.begin(mac, IPAddress(FESTE_IP));
  }
  Serial.print(F("IP "));
  Serial.println(Ethernet.localIP());
  ha.begin(MQTT_HOST, MQTT_USER, MQTT_PASS);
}

void loop() {
  Ethernet.maintain();
  ha.loop();

  uint32_t jetzt = millis();
  for (uint8_t i = 0; i < 2; i++) {
    bool roh = digitalRead(KONTAKT_PIN[i]) == LOW;
    if (roh == kontaktZustand[i]) kontaktSeit[i] = jetzt;
    else if (jetzt - kontaktSeit[i] >= 50) {  // 50 ms stabil → gilt
      kontaktZustand[i] = roh;
      kontakt[i]->setState(roh);
    }
  }

  static uint32_t t = 0;
  if (jetzt - t >= 10000) {
    t = jetzt;
    spannung.setValue(analogRead(A0) * 5.0f / 1023);
  }
}
