// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
// Host-Test Fehlstart-Zähler und Safe-Mode (sy/boot.h) – Abläufe wie bootLogic() in Sketchyard.h.
//   g++ -std=gnu++17 -Wall -Wextra -I../src boot_test.cpp -o /tmp/boot_test && /tmp/boot_test
#include <stdio.h>
#include <initializer_list>
#include "sy/boot.h"

static int fails = 0, checks = 0;
#define CHECK(c)                                            \
  do {                                                      \
    checks++;                                               \
    if (!(c)) {                                             \
      fails++;                                              \
      printf("FEHLER %s:%d: %s\n", __FILE__, __LINE__, #c); \
    }                                                       \
  } while (0)

using sy::Reset;
static constexpr uint32_t LIMIT = 3;  // SY_SAFE_BOOTS

/** Gerät mit dem gespeicherten Stand (RTC/Scratch) – ein Start wie bootLogic(). */
struct Dev {
  uint32_t boots = 0, flags = 0;
  bool safe = false, esp32 = true;
  /** Start mit Grund r; flag = Merker, den der Neustart davor gesetzt hat (F_CLEAN, F_KEEP …). */
  void start(Reset r, uint32_t flag = 0) {
    if (r == Reset::PowerOn) boots = 0, flags = 0;
    else flags |= flag;
    boots = sy::nextBoots(boots, flags, sy::resetCounts(r, esp32));
    safe = sy::safeByBoots(boots, LIMIT);
    if (safe && boots > LIMIT + 1) boots = LIMIT + 1;
    flags = 0;  // bootLogic schreibt nur die Firmware-Kennung zurück
  }
  void stable() {  // 60 s mit Netz (nur außerhalb des Safe-Mode)
    if (!safe) boots = 0;
  }
};

int main() {
  // 1. Drei Abstürze nach dem Einschalten → beim vierten Start Safe-Mode
  {
    Dev d;
    d.start(Reset::PowerOn);
    CHECK(d.boots == 1 && !d.safe);
    d.start(Reset::Crash);
    d.start(Reset::Crash);
    CHECK(!d.safe);
    d.start(Reset::Crash);
    CHECK(d.safe && d.boots == 4);
    // Watchdog, Brownout und ungewollter Software-Neustart zählen genauso
    for (Reset r : {Reset::Watchdog, Reset::Brownout, Reset::Software}) {
      Dev e;
      e.start(Reset::PowerOn);
      for (int i = 0; i < 3; i++) e.start(r);
      CHECK(e.safe);
    }
  }
  // 2. Router-Ausfall: viele Neustarts ohne Netz → nie Safe-Mode, Zähler bleibt stehen
  {
    Dev d;
    d.start(Reset::PowerOn);
    for (int i = 0; i < 20; i++) d.start(Reset::Software, sy::F_KEEP);
    CHECK(!d.safe && d.boots == 1);
    // ein Absturz dazwischen zählt weiter (Zähler wird nicht gelöscht)
    d.start(Reset::Crash);
    d.start(Reset::Software, sy::F_KEEP);
    d.start(Reset::Crash);
    CHECK(d.boots == 3 && !d.safe);
    d.start(Reset::Crash);
    CHECK(d.safe);
  }
  // 3. Safe-Mode ohne Netz: der Neustart ohne Netz beendet ihn NICHT (keine Schleife Absturz ×3 →
  //    Safe-Mode → normal → Absturz …)
  {
    Dev d;
    d.start(Reset::PowerOn);
    for (int i = 0; i < 3; i++) d.start(Reset::Crash);
    CHECK(d.safe);
    for (int i = 0; i < 10; i++) d.start(Reset::Software, sy::F_KEEP);
    CHECK(d.safe && d.boots == LIMIT + 1);
    d.stable();  // im Safe-Mode wird nichts gelöscht
    d.start(Reset::Software, sy::F_KEEP);
    CHECK(d.safe);
  }
  // 4. Raus aus dem Safe-Mode: Befehl normal, Neustart-Befehl (F_CLEAN), OTA, Einschalten
  for (uint32_t f : {(uint32_t)sy::F_FORCE_NORMAL, (uint32_t)sy::F_CLEAN, (uint32_t)sy::F_OTA_DONE}) {
    Dev d;
    d.start(Reset::PowerOn);
    for (int i = 0; i < 3; i++) d.start(Reset::Crash);
    CHECK(d.safe);
    d.start(Reset::Software, f);
    CHECK(!d.safe && d.boots == 1);
  }
  {
    Dev d;
    for (int i = 0; i < 4; i++) d.start(Reset::Crash);
    d.start(Reset::PowerOn);
    CHECK(!d.safe && d.boots == 1);
  }
  // 5. Monitor öffnen (USB) und Reset-Taste: ESP32 zählt nicht – weder hoch noch zurück
  {
    Dev d;
    d.start(Reset::PowerOn);
    for (int i = 0; i < 10; i++) d.start(i % 2 ? Reset::Usb : Reset::Pin);
    CHECK(!d.safe && d.boots == 1);
    for (int i = 0; i < 3; i++) d.start(Reset::Crash);
    CHECK(d.safe);
    d.start(Reset::Usb);
    CHECK(d.safe);  // Monitor im Safe-Mode: bleibt
  }
  // ESP8266 / RP2040: Grund nicht sicher → zählt wie bisher
  {
    Dev d;
    d.esp32 = false;
    d.start(Reset::PowerOn);
    for (int i = 0; i < 3; i++) d.start(Reset::Pin);
    CHECK(d.safe);
  }
  // 6. Stabil mit Netz löscht den Zähler (außerhalb des Safe-Mode)
  {
    Dev d;
    d.start(Reset::PowerOn);
    d.start(Reset::Crash);
    d.start(Reset::Crash);
    d.stable();
    d.start(Reset::Crash);
    d.start(Reset::Crash);
    CHECK(!d.safe && d.boots == 2);
  }
  {  // Baustein sleep: Aufwachen aus dem Tiefschlaf ist kein Fehlstart (beide Familien)
    for (bool esp32 : {true, false}) {
      Dev d;
      d.esp32 = esp32;
      d.start(Reset::PowerOn);
      d.stable();  // erster Abgleich mit dem Broker vor dem ersten Schlaf
      for (int i = 0; i < 20; i++) d.start(Reset::DeepSleep);
      CHECK(!d.safe && d.boots == 0);
      // ohne Netz (Abgleich nie geklappt) zählt nur der Start, das Aufwachen nicht
      Dev n;
      n.esp32 = esp32;
      n.start(Reset::PowerOn);
      for (int i = 0; i < 20; i++) n.start(Reset::DeepSleep);
      CHECK(!n.safe && n.boots == 1);
      // Absturz im Wachsein zählt weiter, Aufwachen dazwischen setzt nicht zurück (erst der Abgleich)
      d.start(Reset::Crash);
      d.start(Reset::DeepSleep);
      d.start(Reset::Crash);
      CHECK(d.boots == 2 && !d.safe);
      d.stable();  // goSleep nach dem Abgleich mit dem Broker
      CHECK(d.boots == 0);
    }
    CHECK(!sy::resetCounts(Reset::DeepSleep, true) && !sy::resetCounts(Reset::DeepSleep, false));
  }
  printf("%d Prüfungen, %d Fehler\n", checks, fails);
  return fails ? 1 : 0;
}
