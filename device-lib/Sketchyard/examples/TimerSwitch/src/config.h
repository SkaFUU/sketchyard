#pragma once
// Switching times in minutes since midnight (local time, the block time handles daylight saving itself)

// shutter
#define UP_EARLIEST_WEEKDAY (6 * 60 + 30)   // not before 6:30 (Mon–Fri) …
#define UP_EARLIEST_WEEKEND (8 * 60)        // … or 8:00 (Sat, Sun), even if the sun rises earlier
#define DOWN_AFTER_SUNSET 15                // minutes after sunset
#define RUN_TIME_MS 40000UL                 // the motor runs this long (end switches stop it anyway)

// outdoor light: from sunset until …
#define LIGHT_OFF (23 * 60)

// without coordinates (block time without latitude/longitude) fixed times apply:
#define FALLBACK_SUNRISE (7 * 60)
#define FALLBACK_SUNSET (19 * 60)
