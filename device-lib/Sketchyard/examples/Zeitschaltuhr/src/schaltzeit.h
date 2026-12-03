#pragma once
// Schaltzeit, die einmal am Tag auslöst – sicher bei Neustart und ohne gültige Uhrzeit:
//  - nur mit gültiger Zeit (node.timeValid()),
//  - nur in den ersten FENSTER Minuten nach der Zeit: wer um 14:00 neu startet, holt die
//    Aktion von 6:30 nicht nach (sonst fährt der Rollladen mitten am Tag),
//  - höchstens einmal je Tag.
#include <Sketchyard.h>

class Schaltzeit {
public:
  static constexpr uint16_t FENSTER = 5;  // Minuten

  /** true genau einmal, wenn die Uhr die Zeit `minute` (seit Mitternacht) erreicht. */
  bool faellig(const SyTime& t, int minute) {
    if (!t.valid || minute < 0) return false;
    uint32_t tag = (uint32_t)t.year * 400 + t.month * 32 + t.day;
    if (tag == erledigt_) return false;
    int seit = (int)t.dayMinute - minute;
    if (seit < 0 || seit >= FENSTER) return false;
    erledigt_ = tag;
    return true;
  }

private:
  uint32_t erledigt_ = 0;
};

/** Liegt `jetzt` im Bereich [von, bis) – auch über Mitternacht (von > bis). */
inline bool zwischen(int jetzt, int von, int bis) {
  return von <= bis ? (jetzt >= von && jetzt < bis) : (jetzt >= von || jetzt < bis);
}
