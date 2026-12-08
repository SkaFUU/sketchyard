// MP3 player with a DFPlayer Mini: files from the SD card, control from Home Assistant.
// Pins and settings are in the pin table (device → I/O):
//   MP3     DFPlayer, RX ← module TX, TX → module RX (through 1 kΩ), BUSY, start volume 15
//   TASTER  push button to GND
// In Home Assistant: Track, Folder, Play, Stop, Pause/Resume, Next, Volume, EQ and "MP3" (plays).
// Button: click = next track, long = stop.
#include "sketchyard_config.h"
#include <Sketchyard.h>

Sketchyard node;
uint32_t done = 0;

void setup() {
  node.begin();
}

void loop() {
  node.loop();
  if (io.TASTER.clicked()) io.MP3.next();
  if (io.TASTER.longPressed()) io.MP3.stop();
  if (io.MP3.doneCount() != done) {  // a track has ended
    done = io.MP3.doneCount();
    node.log(SyLevel::Info, "track %u finished", (unsigned)io.MP3.lastDone());
  }
}
