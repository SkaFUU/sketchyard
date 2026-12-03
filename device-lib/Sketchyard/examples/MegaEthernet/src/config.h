#pragma once
// Netzwerk und Broker. Werte aus der Gerätedefinition (Parameter) haben Vorrang –
// Passwörter dort als  MQTT_PASS: !secret mqtt_passwort  (secrets.yaml), nie hier eintragen.
#include <Arduino.h>
#if __has_include("../sketchyard_config.h")
#include "../sketchyard_config.h"
#endif

// Kennung in HA/Topics (a-z 0-9 _) und Anzeigename
#ifndef GERAET_ID
#define GERAET_ID "mega"
#endif
#ifndef GERAET_NAME
#define GERAET_NAME "Mega"
#endif

// Broker: Name oder IP als Text
#ifndef MQTT_HOST
#define MQTT_HOST "homeassistant.local"
#endif
#ifndef MQTT_USER
#define MQTT_USER nullptr
#endif
#ifndef MQTT_PASS
#define MQTT_PASS nullptr
#endif

// Letztes Byte der MAC-Adresse – bei mehreren Megas im Netz verschieden wählen
#ifndef MAC_LETZTES
#define MAC_LETZTES 0x01
#endif
// Feste IP, wenn kein DHCP antwortet (mit Kommas)
#ifndef FESTE_IP
#define FESTE_IP 192, 168, 1, 177
#endif
