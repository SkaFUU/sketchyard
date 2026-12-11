// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
/*
 * Modbus-RTU-Test-Slave für Arduino Uno/Nano (nur zum Testen der Zeilenart modbus_rtu, kein Teil der Bibliothek).
 * Verdrahtungsplan: tools/wiring/rounds/r11-esp32-modbus-rtu.json (Notizen).
 *
 * MAX485 direkt an 5 V: RO → D8 (RX), DI → D9 (TX), RE + DE → D2, VCC → 5V, GND → GND.
 * Bus A an A, B an B, GND mit dem Master verbinden.
 * MAX485 an D8/D9 (SoftwareSerial), Hochladen ohne Umstecken. Der USB-Monitor (115200 Baud) zeigt jede Anfrage.
 * Poti (10 kΩ) an A0, Taster D4 → GND. Brücke D5 → GND: Antworten mit falscher CRC (Test „CRC errors“).
 * Brücke D6 → GND: Störung – sendet dauernd 0x55 (etwa 1 Byte/ms, wie ein zweiter Master), antwortet nicht
 * (Test „bus busy/noise“).
 *
 * 9600 8N1, Gerät 1. Andere Geräte-Nummern bleiben still (Test „no answer“).
 *   Input-Register 12/13   float32 ABCD  Leistung W = analogRead(A0) (0–1023)
 *   Input-Register 342/343 float32 ABCD  Energie kWh (Leistung jede Sekunde aufsummiert)
 *   Holding 0              u16           Sekunden seit Start
 *   Holding 1              s16           -123
 *   Holding 100/101        float32 CDAB  Leistung W (Wortreihenfolge getauscht)
 *   Holding 200/201        u32 ABCD      100000 + Sekunden
 *   Coil 0, Discrete 0     Taster D4 (gedrückt = 1)
 * Alles andere: Exception 2 (Adresse gibt es nicht). Unbekannte Funktion: Exception 1.
 * Die LED an D13 blinkt bei jeder Anfrage an Gerät 1.
 */
#include <Arduino.h>
#include <SoftwareSerial.h>

static const uint8_t UNIT = 1;
static const uint8_t PIN_RX = 8;  // RO
static const uint8_t PIN_TX = 9;  // DI
static const uint8_t PIN_DE = 2;
static const uint8_t PIN_KEY = 4;
static const uint8_t PIN_BADCRC = 5;
static const uint8_t PIN_NOISE = 6;
static const uint8_t PIN_LED = 13;
static const uint32_t BAUD = 9600;
// Rahmenende: 3,5 Zeichen Pause (bei 9600 Baud ≈ 4 ms)
static const uint32_t T35_US = 4010UL;

static SoftwareSerial bus(PIN_RX, PIN_TX);
static uint8_t rx[64];
static uint8_t rxN = 0;
static uint32_t lastByteUs = 0;
static float energyKWh = 0;
static uint32_t lastSecMs = 0;
static uint32_t seconds = 0;
static uint32_t ledOffMs = 0;

static uint16_t crc16(const uint8_t* d, uint8_t n) {
  uint16_t c = 0xFFFF;
  for (uint8_t i = 0; i < n; i++) {
    c ^= d[i];
    for (uint8_t b = 0; b < 8; b++) c = (c & 1) ? (c >> 1) ^ 0xA001 : c >> 1;
  }
  return c;
}

static float powerW() { return (float)analogRead(A0); }
static bool key() { return digitalRead(PIN_KEY) == LOW; }

static uint16_t floatWord(float f, bool high) {
  uint32_t u;
  memcpy(&u, &f, 4);
  return high ? (uint16_t)(u >> 16) : (uint16_t)u;
}

/** Register lesen; false = gibt es nicht. input: Input-Register (FC 4), sonst Holding (FC 3). */
static bool reg(bool input, uint16_t a, uint16_t& v) {
  if (input) {
    switch (a) {
      case 12: v = floatWord(powerW(), true); return true;
      case 13: v = floatWord(powerW(), false); return true;
      case 342: v = floatWord(energyKWh, true); return true;
      case 343: v = floatWord(energyKWh, false); return true;
    }
    return false;
  }
  switch (a) {
    case 0: v = (uint16_t)seconds; return true;
    case 1: v = (uint16_t)(int16_t)-123; return true;
    case 100: v = floatWord(powerW(), false); return true;  // CDAB: niedriges Wort zuerst
    case 101: v = floatWord(powerW(), true); return true;
    case 200: v = (uint16_t)((100000UL + seconds) >> 16); return true;
    case 201: v = (uint16_t)(100000UL + seconds); return true;
  }
  return false;
}

static void send(uint8_t* f, uint8_t n) {
  uint16_t c = crc16(f, n);
  if (digitalRead(PIN_BADCRC) == LOW) c ^= 0x5555;
  f[n++] = (uint8_t)c;
  f[n++] = (uint8_t)(c >> 8);
  digitalWrite(PIN_DE, HIGH);
  bus.write(f, n);  // SoftwareSerial sendet blockierend: danach ist auch das Stoppbit draußen
  digitalWrite(PIN_DE, LOW);
}

static void exception(uint8_t fc, uint8_t code) {
  uint8_t f[5] = {UNIT, (uint8_t)(fc | 0x80), code};
  send(f, 3);
}

static void handle(const uint8_t* q, uint8_t n) {
  if (n < 4 || crc16(q, n - 2) != (uint16_t)(q[n - 2] | q[n - 1] << 8)) return;  // kaputt: schweigen
  if (q[0] != UNIT) return;                                                        // anderes Gerät
  digitalWrite(PIN_LED, HIGH);
  ledOffMs = millis() + 50;
  uint8_t fc = q[1];
  Serial.print(F("fc "));
  Serial.print(fc);
  Serial.print(F(" addr "));
  Serial.print((uint16_t)(q[2] << 8 | q[3]));
  Serial.print(F(" qty "));
  Serial.println((uint16_t)(q[4] << 8 | q[5]));
  if (fc < 1 || fc > 4) return exception(fc, 1);
  if (n != 8) return exception(fc, 3);
  uint16_t addr = (uint16_t)(q[2] << 8 | q[3]);
  uint16_t qty = (uint16_t)(q[4] << 8 | q[5]);
  uint8_t f[5 + 2 * 32];
  f[0] = UNIT;
  f[1] = fc;
  if (fc <= 2) {
    // Coils/Discrete: nur Adresse 0
    if (qty < 1 || qty > 8) return exception(fc, 3);
    if (addr + qty > 1) return exception(fc, 2);
    f[2] = 1;
    f[3] = key() ? 1 : 0;
    return send(f, 4);
  }
  if (qty < 1 || qty > 32) return exception(fc, 3);
  for (uint16_t i = 0; i < qty; i++) {
    uint16_t v;
    if (!reg(fc == 4, addr + i, v)) return exception(fc, 2);
    f[3 + 2 * i] = (uint8_t)(v >> 8);
    f[4 + 2 * i] = (uint8_t)v;
  }
  f[2] = (uint8_t)(2 * qty);
  send(f, (uint8_t)(3 + 2 * qty));
}

void setup() {
  pinMode(PIN_DE, OUTPUT);
  digitalWrite(PIN_DE, LOW);  // empfangen
  pinMode(PIN_KEY, INPUT_PULLUP);
  pinMode(PIN_BADCRC, INPUT_PULLUP);
  pinMode(PIN_NOISE, INPUT_PULLUP);
  pinMode(PIN_LED, OUTPUT);
  Serial.begin(115200);  // nur Log
  bus.begin(BAUD);       // 8N1
  Serial.println(F("Modbus RTU test slave: unit 1, 9600 8N1, RX D8, TX D9, DE D2"));
  lastSecMs = millis();
}

void loop() {
  if (digitalRead(PIN_NOISE) == LOW) {
    // Störung: Bus dauernd belegt, Anfragen werden verworfen
    static uint32_t lastNoiseMs = 0;
    if (millis() != lastNoiseMs) {
      lastNoiseMs = millis();
      digitalWrite(PIN_DE, HIGH);
      bus.write((uint8_t)0x55);
    }
    rxN = 0;
    return;
  }
  digitalWrite(PIN_DE, LOW);
  while (bus.available()) {
    uint8_t b = (uint8_t)bus.read();
    if (rxN < sizeof(rx)) rx[rxN++] = b;
    lastByteUs = micros();
  }
  if (rxN && micros() - lastByteUs >= T35_US) {
    handle(rx, rxN);
    rxN = 0;
  }
  if (millis() - lastSecMs >= 1000) {
    lastSecMs += 1000;
    seconds++;
    energyKWh += powerW() / 3600000.0f;  // W · 1 s → kWh
  }
  if (ledOffMs && (int32_t)(millis() - ledOffMs) >= 0) {
    digitalWrite(PIN_LED, LOW);
    ledOffMs = 0;
  }
}
