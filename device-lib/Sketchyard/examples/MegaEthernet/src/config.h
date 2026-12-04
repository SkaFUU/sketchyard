#pragma once
// Network and broker. Values from the device definition (parameters) take precedence –
// passwords there as  MQTT_PASS: !secret mqtt_password  (secrets.yaml), never enter them here.
#include <Arduino.h>
#if __has_include("../sketchyard_config.h")
#include "../sketchyard_config.h"
#endif

// ID in HA/topics (a-z 0-9 _) and display name
#ifndef DEVICE_ID
#define DEVICE_ID "mega"
#endif
#ifndef DEVICE_NAME
#define DEVICE_NAME "Mega"
#endif

// broker: name or IP as text
#ifndef MQTT_HOST
#define MQTT_HOST "homeassistant.local"
#endif
#ifndef MQTT_USER
#define MQTT_USER nullptr
#endif
#ifndef MQTT_PASS
#define MQTT_PASS nullptr
#endif

// last byte of the MAC address – choose a different one for every Mega in the network
#ifndef MAC_LAST_BYTE
#define MAC_LAST_BYTE 0x01
#endif
// fixed IP if no DHCP answers (with commas)
#ifndef FIXED_IP
#define FIXED_IP 192, 168, 1, 177
#endif
