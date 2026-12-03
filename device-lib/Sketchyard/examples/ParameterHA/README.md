# Parameter aus Home Assistant (neustartfest)

Ein Zweipunktregler (Heizen) mit drei Einstellungen in HA: **Sollwert**, **Hysterese**,
**Betriebsart** (Aus / Automatik / Hand ein). Dazu Temperatur und „Heizt“ als Anzeige.

**Neustartfest – so geht’s:**
- `setRestore(true)`: nach einem Neustart holt das Gerät den zuletzt gemeldeten Wert vom Broker und
  ruft damit den Callback auf – wie ein Remanenz-Merker.
- `setCurrentState(x)`: nur der **Startwert**, falls am Broker noch nichts liegt (erster Start).
- Der Regler schaltet erst, wenn die Werte da sind (3 s nach Verbinden mit dem Broker). Ohne
  Broker arbeitet er nach 60 s mit den Startwerten aus `config.h`. Bis dahin: Ausgang aus.

So kann ein Neustart nie mit einem falschen Sollwert loslaufen.

**Hardware:** keine nötig – die Temperatur wird simuliert (steigt beim Heizen, fällt sonst).
Für einen echten Fühler: Messumformer 0–3,3 V an `MESS_PIN`, Parameter `SIMULATION = 0`,
Messbereich `MESS_MIN`/`MESS_MAX`. Ausgang an `AUSGANG_PIN` (5), Standard **aktiv LOW** wie bei den meisten Relaismodulen (`AUSGANG_AKTIV_HIGH = 1` für aktiv HIGH).

Die Einstellungen stehen in HA unter *Konfiguration* des Geräts (`setEntityCategory(Config)`).
