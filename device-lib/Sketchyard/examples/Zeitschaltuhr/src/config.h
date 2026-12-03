#pragma once
// Schaltzeiten in Minuten seit Mitternacht (Ortszeit, Sommerzeit stellt der Baustein time selbst um)

// Rollladen
#define AUF_FRUEHESTENS_WERKTAG (6 * 60 + 30)   // nicht vor 6:30 (Mo–Fr) …
#define AUF_FRUEHESTENS_WOCHENENDE (8 * 60)     // … bzw. 8:00 (Sa, So), auch wenn die Sonne früher aufgeht
#define AB_NACH_SONNENUNTERGANG 15              // Minuten nach Sonnenuntergang
#define LAUFZEIT_MS 40000UL                      // so lange fährt der Motor (Endschalter stoppen ihn ohnehin)

// Außenlicht: von Sonnenuntergang bis …
#define LICHT_AUS (23 * 60)

// Ohne Koordinaten (Baustein time ohne Breite/Länge) gelten feste Zeiten:
#define ERSATZ_AUFGANG (7 * 60)
#define ERSATZ_UNTERGANG (19 * 60)
