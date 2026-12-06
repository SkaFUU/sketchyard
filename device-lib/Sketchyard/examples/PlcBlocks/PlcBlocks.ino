// PLC helper blocks: counter, hysteresis, debounce, blinker (plc:: from SketchyardPLC.h).
// A tank with a pump and a piece counter:
//  - pump PUMP on at LEVEL >= 80 %, off at <= 20 % (plc::HYST – no fast switching around one value)
//  - float switch FLOAT for overflow, debounced 3 s against sloshing water (plc::DEBOUNCE)
//  - pieces at PART counted (plc::CTU), batch size from HA; the count survives restart, OTA and
//    power loss (SyKeep)
//  - lamp LAMP blinks while the batch is full or the tank overflows (plc::BLINK)
// The pins are in the pin table (device → I/O).
#include "sketchyard_config.h"
#include <Sketchyard.h>
#include "src/config.h"

Sketchyard node;

plc::HYST pump;
plc::DEBOUNCE overflow;
plc::CTU pieces;
SyKeep piecesKeep(pieces.CV, "pieces");  // key = name in flash: never change it
plc::BLINK lamp;
bool resetHa = false;  // request from HA, valid for one pass

HaSensor count("count");
HaNumber batch("batch");
HaButton reset("reset");
HaBinarySensor full("full");
HaBinarySensor overflowHa("overflow");

void setup() {
  node.begin();
  io.LEVEL.setScale(0, SyAnalog::RAW_MAX, 0, 100);  // 0–3.3 V → 0–100 % (raw range differs per board)

  count.setName("Pieces");
  count.setIcon("mdi:counter");
  count.setStateClass("total");
  count.setPrecision(0);

  batch.setName("Batch size");
  batch.setMin(1);
  batch.setMax(100000);
  batch.setStep(1);
  batch.setMode(HaNumber::Box);
  batch.setEntityCategory(HaEntity::Config);
  batch.setRestore(true);
  batch.setCurrentState(BATCH_SIZE);
  pieces.PV = BATCH_SIZE;
  batch.onCommand([](float v, HaNumber* s) {
    if (v >= 1) pieces.PV = (int32_t)v;
    s->setState((float)pieces.PV);
  });

  reset.setName("Reset count");
  reset.onCommand([](HaButton*) { resetHa = true; });

  full.setName("Batch full");
  overflowHa.setName("Overflow");
  overflowHa.setDeviceClass("problem");

  static const char* const from[] = {"new", "from RAM (restart)", "from flash"};
  node.log(SyLevel::Info, "PlcBlocks: %ld pieces, value %s", (long)pieces.CV, from[piecesKeep.restoredFrom()]);
}

void loop() {
  node.loop();

  // pump with hysteresis: on from PUMP_ON_PCT, off at PUMP_OFF_PCT
  io.PUMP.set(pump(io.LEVEL.value(), PUMP_ON_PCT, PUMP_OFF_PCT));

  // float switch: only "overflow" if it stays on for OVERFLOW_MS (and off again just as long)
  bool over = overflow(io.FLOAT.isOn(), OVERFLOW_MS);

  // piece counter: counts each rising edge, Q = batch full (CV >= PV)
  // a part already in front of the sensor at start is no new piece: count only after PART was off once
  static bool armed = false;
  if (!io.PART.isOn()) armed = true;
  bool isFull = pieces(armed && io.PART.isOn(), resetHa);
  if (resetHa) piecesKeep.save();  // write the 0 to flash right away – otherwise power loss within
  resetHa = false;                 // the next 10 min would bring back the old count

  // lamp: 0.5 s on / 0.5 s off while something needs attention, faster on overflow
  io.LAMP.set(lamp(isFull || over, over ? 150 : 500, over ? 150 : 500));

  static uint32_t t = 0;
  static int32_t sent = -1;
  if (pieces.CV == sent && millis() - t < 10000) return;
  t = millis();
  sent = pieces.CV;
  count.setValue((long)pieces.CV);
  full.setState(isFull);
  overflowHa.setState(over);
}
