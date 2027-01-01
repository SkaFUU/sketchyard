// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// LoRa-Gerät ohne Funk und ohne Arduino (Host-Test test/loracore_test.cpp): Warteschlange der Nachrichten,
// Zusammenfassen gleicher Topics, Rahmen bauen (Fragmente für lange Nachrichten wie die HA-Discovery),
// Zähler mit Reservierung im Flash, Downlinks prüfen (Schlüssel, Gerät, Richtung, Replay) und verteilen.
// Protokoll: docs/lora-protocol.md, Rahmen: lorawire.h. Funk und Sendezeit: lora.h.
#include <stddef.h>
#include <stdint.h>
#include <string.h>
#include "lorawire.h"

namespace sy {
namespace lora {

constexpr size_t CORE_SEEN = 8;  // Topics mit gemerkter Befehlsnummer

/**
 * Zustand des Geräts über den Tiefschlaf (RTC-Speicher, A26). Damit läuft der Zähler im RAM weiter statt
 * bei jedem Aufwachen eine neue Reservierung in den Flash zu schreiben (64 Zähler verbraucht, Flash-Abnutzung),
 * und Gateway-Epochen, Befehlsnummern und Diagnose-Zähler bleiben erhalten. Prüfsumme: Aufrufer (lorasleep.h).
 */
struct CoreSnap {
  uint32_t epoch, up, upReserved, down;
  uint8_t downSeen, gwAck, msgId, seenNext;
  UpGuard::State gw;
  uint32_t seenH[CORE_SEEN];
  uint16_t seenNum[CORE_SEEN];
  uint32_t repeated, lost, sent, rejected, dupes, drops;
  uint32_t id;  // A33: Kennung im Rahmen (v1 oder v2) – passt sie nicht, gilt der Stand nicht
  // 1.1.3: angefangene lange Nachricht (partLen 0 = keine): das nächste Aufwachen sendet nur den Rest
  uint32_t partH;
  uint16_t partLen, partOff;
  uint8_t partId;
  uint8_t stateOpen;  // 1.1.3: vor dem nächsten Discovery-Eintrag wartete noch etwas (z. B. der Zustand des vorigen)
};

/**
 * CAP = Bytes der Warteschlange. Einträge: Typ (1) ‖ Länge (2, LE) ‖ Daten (wie im Datensatz;
 * PUB = flags ‖ Topic ‖ 0 ‖ Payload). Einträge über eine Rahmenlänge gehen als FRAG-Folge hinaus.
 */
template <size_t CAP>
class Core {
public:
  /** Speichert eine Zähler-Reservierung (Flash). false = ging nicht → nicht senden. */
  using SaveFn = bool (*)(uint32_t value, void* ctx);
  using MsgFn = void (*)(const char* topic, const char* payload, void* ctx);

  /** Protokoll Version 1 (devId = FNV-1a 32) – Geräte bis 0.19, Host-Tests. */
  void begin(const char* dev, const char* prefix, const uint8_t key[16]) {
    dev_ = dev;
    prefix_ = prefix;
    memcpy(key_, key, 16);
    id_ = devId(dev), ver_ = VERSION;
    n_ = 0, fragOff_ = 0, staged_ = 0, hasFirst_ = false;
    part_ = Part(), stagedEnd_ = lastEnd_ = 0;
  }
  /** A33, Protokoll Version 2: devId2 = net ‖ fnv16(dev). Sendet nur v2, nimmt nur v2-Downlinks an. */
  void beginV2(const char* dev, const char* prefix, const uint8_t key[16], uint16_t net) {
    begin(dev, prefix, key);
    id_ = devId2(net, dev), ver_ = VERSION2;
  }
  uint32_t id() const { return id_; }
  uint8_t version() const { return ver_; }
  /** A33 2b: Einträge ab jetzt mit Vorrang (Zustände als Antwort auf einen Befehl) – siehe stage(prioOnly). */
  void setPrio(bool on) { prio_ = on; }

  /**
   * Zähler laden: epoch = Epoche des Geräts (Zufall, mit den Zählern im Flash; neu, wenn der Flash
   * gelöscht wurde), upStored = gespeicherte Reservierung (nächster freier Zähler nach einem Neustart),
   * downLast = zuletzt angenommener Downlink-Zähler dieser Epoche (0 = keiner).
   */
  void setCounters(uint32_t epoch, uint32_t upStored, uint32_t downLast, SaveFn saveUp, SaveFn saveDown, void* ctx) {
    epoch_ = epoch;
    up_ = upStored, upReserved_ = upStored;  // erste Sendung reserviert neu
    replay_ = Replay();
    gwGuard_ = UpGuard();
    if (downLast) replay_.set(downLast);
    saveUp_ = saveUp, saveDown_ = saveDown, ctx_ = ctx;
  }
  uint32_t upCounter() const { return up_; }
  uint32_t epoch() const { return epoch_; }

  /**
   * Vor dem Tiefschlaf sichern (der Aufrufer hat einen laufenden Stop-and-wait vorher zu Ende gebracht).
   * Ein dann noch unbestätigter Rahmen gilt als verloren (nach dem Schlaf wären seine Werte alt; der nächste
   * Wachzyklus sendet frische). Werte, die noch auf Sendezeit warten, ebenfalls: zählt einmal als verloren.
   * Von einer langen Nachricht merkt er sich die bestätigten Stücke (Part): gibt der Aufrufer nach dem
   * Aufwachen dieselbe Nachricht wieder ab, geht nur der Rest hinaus. Sonst käme ein Discovery-Eintrag nie an,
   * wenn er nicht ganz in eine Wachzeit oder deren Sendezeit passt (SF12, Band mit 1 %).
   */
  void sleepSnap(CoreSnap& s) {
    if (unconfirmed_) giveUp();
    if ((stagedData_ && staged_) || n_) lost_++;
    bool open = valueFirst();
    staged_ = 0, n_ = 0, fragOff_ = 0, hasFirst_ = false, poll_ = cyclic_ = false;
    memset(&s, 0, sizeof s);
    s.id = id_;
    s.epoch = epoch_, s.up = up_, s.upReserved = upReserved_;
    s.down = replay_.last(), s.downSeen = replay_.seen() ? 1 : 0;
    s.gwAck = gwAck_ ? 1 : 0, s.msgId = msgId_, s.seenNext = seenNext_;
    s.gw = gwGuard_.state();
    for (size_t i = 0; i < CORE_SEEN; i++) s.seenH[i] = seen_[i].h, s.seenNum[i] = seen_[i].num;
    s.partH = part_.h, s.partLen = part_.len, s.partOff = part_.off, s.partId = part_.id, s.stateOpen = open ? 1 : 0;
    s.repeated = repeated_, s.lost = lost_, s.sent = sent_, s.rejected = rejected_, s.dupes = dupes_, s.drops = drops_;
  }
  /**
   * Nach dem Aufwachen statt setCounters: Stand übernehmen, wenn er zum Flash passt (gleiche Epoche,
   * Reservierung = gespeicherte, Zähler darunter). Sonst false → Aufrufer nimmt setCounters (sicher).
   */
  bool resume(const CoreSnap& s, uint32_t epoch, uint32_t upStored, uint32_t downStored, SaveFn saveUp, SaveFn saveDown, void* ctx) {
    if (!epoch || s.id != id_ || s.epoch != epoch || s.upReserved != upStored || !s.up || s.up > s.upReserved || s.seenNext >= CORE_SEEN ||
        s.gw.nOld > UpGuard::KNOWN)
      return false;
    setCounters(epoch, upStored, downStored, saveUp, saveDown, ctx);
    up_ = s.up;
    if (s.downSeen && (!replay_.seen() || s.down > replay_.last())) replay_.set(s.down);
    gwGuard_.restore(s.gw);
    gwAck_ = s.gwAck != 0, msgId_ = s.msgId, seenNext_ = s.seenNext;
    for (size_t i = 0; i < CORE_SEEN; i++) seen_[i] = {s.seenH[i], s.seenNum[i]};
    part_ = {s.partH, s.partLen, s.partOff, s.partId};
    repeated_ = s.repeated, lost_ = s.lost, sent_ = s.sent, rejected_ = s.rejected, dupes_ = s.dupes, drops_ = s.drops;
    return true;
  }

  // ---------- Warteschlange ----------

  /** Nachricht anhängen (Topic voll, wird gekürzt). Gleiches Topic noch nicht gesendet → ersetzt. */
  bool publish(const char* topic, const uint8_t* payload, size_t plen, bool retain, uint32_t now) {
    if (!beginPublish(topic, plen, retain, now)) return false;
    write(payload, plen);
    return endPublish();
  }
  /** Nachricht in Stücken: beginPublish → write(…) genau len Bytes → endPublish. */
  bool beginPublish(const char* topic, size_t len, bool retain, uint32_t now) {
    if (open_) return false;
    char t[TOPIC_MAX];
    shorten(topic, dev_, prefix_, t, sizeof t);
    size_t tl = strlen(t);
    if (tl + 1 >= sizeof t) return false;  // abgeschnitten
    bool prio = dropSame(PUB, t, tl + 1) || prio_;  // ersetzter Wert hatte Vorrang → der neue auch
    size_t dl = 1 + tl + 1 + len;
    if (dl > 0xFFFF || dl > MAX_MSG || n_ + 3 + dl > CAP) {
      drops_++;
      return false;
    }
    openAt_ = n_;
    q_[n_++] = (uint8_t)(PUB | (prio ? PRIO : 0));
    q_[n_++] = (uint8_t)dl;
    q_[n_++] = (uint8_t)(dl >> 8);
    q_[n_++] = retain ? 1 : 0;
    memcpy(q_ + n_, t, tl + 1);
    n_ += tl + 1;
    left_ = len;
    open_ = true;
    markFirst(now);
    return true;
  }
  size_t write(const uint8_t* d, size_t l) {
    if (!open_) return 0;
    if (l > left_) l = left_;
    memcpy(q_ + n_, d, l);
    n_ += l, left_ -= l;
    return l;
  }
  bool endPublish() {
    if (!open_) return false;
    open_ = false;
    if (left_) {  // zu wenig geschrieben → verwerfen
      n_ = openAt_;
      return false;
    }
    return true;
  }
  /** Abo melden (Gateway leitet Befehle für dieses Topic weiter). Doppelte entfallen. */
  bool subscribe(const char* topic, uint32_t now) {
    char t[TOPIC_MAX];
    shorten(topic, dev_, prefix_, t, sizeof t);
    return putRec(SUB, (const uint8_t*)t, strlen(t), now, true);
  }
  /** HELLO: Bibliotheks- und Firmware-Version. A31 (abgeleiteter Schlüssel, name ≠ nullptr): dazu Name
   *  (SKETCHYARD_ID), Anzeigename und HA-Kennung – lib ‖ 0 ‖ fw ‖ 0 ‖ Name ‖ 0 ‖ Anzeigename ‖ 0 ‖ HA-Kennung.
   *  Ältere Gateways lesen nur lib und fw (%.*s endet an der nächsten 0). */
  bool hello(const char* lib, const char* fw, uint32_t now, const char* name = nullptr, const char* label = nullptr, const char* haId = nullptr) {
    uint8_t b[255];
    const char* f[5] = {lib, fw, name, label ? label : "", haId ? haId : ""};
    size_t nf = name ? 5 : 2, o = 0;
    for (size_t i = 0; i < nf; i++) {
      size_t l = strlen(f[i]);
      if (o + (i ? 1 : 0) + l > sizeof b) return false;
      if (i) b[o++] = 0;
      memcpy(b + o, f[i], l);
      o += l;
    }
    return putRec(HELLO, b, o, now, true);
  }
  /** Gerätename (SKETCHYARD_ID) aus begin(). */
  const char* dev() const { return dev_; }
  /** Gateway hat HELLO_REQ geschickt (gelerntes Gerät ohne Namen): einmal true, dann zurückgesetzt. */
  bool takeHelloReq() {
    bool r = helloReq_;
    helloReq_ = false;
    return r;
  }
  /** DIAG: RSSI/SNR des letzten Downlinks, Sendezeit in ‰ des Budgets. Ersetzt einen wartenden. */
  bool diag(int8_t rssi, float snr, uint16_t airPermille, uint32_t now) {
    int s4 = (int)(snr * 4);
    uint8_t b[4] = {(uint8_t)rssi, (uint8_t)(int8_t)(s4 < -128 ? -128 : s4 > 127 ? 127 : s4), (uint8_t)airPermille, (uint8_t)(airPermille >> 8)};
    dropType(DIAG);
    return putRec(DIAG, b, 4, now, false);
  }

  /** Abfrage-Rahmen (nur ACK) anstoßen, wenn nichts anderes wartet: Gateway bestätigt und bringt wartende Befehle. */
  void poll() { poll_ = true, cyclic_ = false; }
  /** 1.3: zyklische Abfrage (schnelle Befehle). Bleibt sie ohne Antwort, wird sie weder wiederholt noch als
   *  verloren gezählt – die nächste kommt ohnehin. Wartet schon etwas anderes, geht sie darin auf. */
  void pollCyclic() {
    if (!poll_) poll_ = cyclic_ = true;
  }
  /** Kürzester Abstand der zyklischen Abfragen, den das Gateway erlaubt (s). 0 = es kennt sie nicht (vor 1.3). */
  uint8_t gwPollS() const { return gwPollS_; }
  /** Zyklische Abfragen hintereinander ohne Antwort. */
  uint8_t pollMissed() const { return pollMissed_; }

  size_t queued() const { return n_; }
  bool pending() const { return staged_ || (n_ && !open_) || poll_; }
  /** Senden lohnt: Rahmen fertig, genug für einen vollen Rahmen oder älteste Nachricht wartet batchMs. */
  bool due(uint32_t now, uint32_t batchMs) const {
    if (staged_) return true;
    if (open_) return false;
    if (!n_) return poll_;
    return fragOff_ || n_ >= MAX_PLAIN || (hasFirst_ && now - firstAt_ >= batchMs);
  }
  uint32_t drops() const { return drops_; }
  /** Kein Rahmen in Arbeit: was nicht mehr in der Warteschlange steht, ist bestätigt oder aufgegeben. */
  bool settled() const { return !staged_ && !unconfirmed_; }
  /** Wartende Nachrichten, deren Topic auf end endet (eine gerade in Stücken gesendete zählt mit). */
  uint16_t queuedEnding(const char* end) const {
    uint16_t c = 0;
    size_t el = strlen(end);
    for (size_t i = 0; i < n_; i += 3 + ((size_t)q_[i + 1] | ((size_t)q_[i + 2] << 8))) {
      if ((q_[i] & ~PRIO) != PUB) continue;
      const char* t = reinterpret_cast<const char*>(q_ + i + 4);
      size_t tl = strlen(t);
      if (tl >= el && !memcmp(t + tl - el, end, el)) c++;
    }
    return c;
  }
  /** Wartet ein Wert vor dem nächsten Discovery-Eintrag (oder der Liste)? Reihenfolge in der Warteschlange: Eintrag, sein
   *  Zustand, nächster Eintrag – steht ein Eintrag vorn, ist der Zustand des vorigen hinaus. */
  bool valueFirst() const {
    if (staged_) return stagedData_ && !stagedEnd_;
    for (size_t i = 0; i < n_; i += 3 + ((size_t)q_[i + 1] | ((size_t)q_[i + 2] << 8))) {
      if ((q_[i] & ~PRIO) != PUB) continue;
      const char* t = reinterpret_cast<const char*>(q_ + i + 4);
      size_t tl = strlen(t);
      return !(tl >= 7 && !strcmp(t + tl - 7, "/config")) && !(tl >= 5 && !strcmp(t + tl - 5, "/ents"));
    }
    return false;
  }

  // ---------- Senden ----------

  /** Nächsten Klartext vorbereiten (bleibt liegen, bis er gesendet ist). Länge des Rahmens oder 0.
   *  prioOnly (A33 2b, Befehls-Reserve der Sendezeit): nur Einträge mit Vorrang und eine Abfrage; die übrigen
   *  warten weiter in der Reihenfolge. */
  size_t stage(bool prioOnly = false) {
    if (staged_) return prioOnly && !stagedPrio_ ? 0 : HDR + staged_ + TAG;  // liegender Messwert-Rahmen nicht in die Reserve
    if (open_ || retry_) return 0;  // erst die Wiederholung
    if (prioOnly) return stagePrio();
    Writer w(plain_, MAX_PLAIN);
    uint8_t ack[4];
    put32(ack, replay_.last());
    w.rec(ACK, ack, 4);  // jeder Rahmen: „bitte bestätigen“ + letzter angenommener Downlink
    bool any = false;
    size_t i = 0;
    while (i < n_) {
      uint8_t type = q_[i] & ~PRIO;
      size_t dl = (size_t)q_[i + 1] | ((size_t)q_[i + 2] << 8);
      const uint8_t* d = q_ + i + 3;
      if (dl > 255 || 2 + dl > MAX_PLAIN - ACK_UP) {  // Fragmente: je Rahmen ein Stück, nie gemischt
        if (i) break;  // erst die Kleinen davor senden
        const size_t part = PART;
        uint8_t cnt = (uint8_t)((dl + part - 1) / part);
        if (!fragOff_) fragOff_ = startMsg(d, dl);
        size_t off = fragOff_, l = dl - off < part ? dl - off : part;
        uint8_t f[3 + part];
        f[0] = msgId_, f[1] = (uint8_t)(off / part), f[2] = cnt;
        memcpy(f + 3, d + off, l);
        w.rec(FRAG, f, 3 + l);
        any = true;
        fragOff_ += l;
        stagedEnd_ = (uint16_t)fragOff_;
        if (fragOff_ >= dl) {
          fragOff_ = 0;
          i += 3 + dl;
        }
        break;
      }
      if (!w.rec(type, d, dl)) break;  // passt nicht mehr → nächster Rahmen
      any = true;
      i += 3 + dl;
    }
    if (i) remove(0, i);
    return finishStage(w, any, false);
  }
  /** Wartet ein Eintrag mit Vorrang (oder eine Abfrage)? */
  bool prioPending() const { return prioQueued() || poll_; }
  bool prioQueued() const {
    for (size_t i = 0; i < n_; i += 3 + ((size_t)q_[i + 1] | ((size_t)q_[i + 2] << 8)))
      if (q_[i] & PRIO) return true;
    return false;
  }
  /** Vorbereiteten Klartext versiegeln (neuer Zähler). Länge oder 0 (Zähler nicht gesichert → nicht senden).
   *  Der Rahmen bleibt für Wiederholungen gespeichert (dieselben Bytes, derselbe Zähler). */
  size_t seal(uint8_t* frame) {
    if (!staged_) return 0;
    if (up_ >= upReserved_) {  // nächste Reservierung erst sichern, dann senden
      uint32_t r = up_ + RESERVE;
      if (!saveUp_ || !saveUp_(r, ctx_)) return 0;
      upReserved_ = r;
    }
    awaitCtr_ = up_;
    size_t l = lora::seal(key_, id_, epoch_, up_++, Up, plain_, staged_, frame, ver_);
    staged_ = 0;
    lastEnd_ = stagedEnd_, stagedEnd_ = 0;
    sent_++;
    memcpy(last_, frame, l);
    lastLen_ = (uint8_t)l;
    unconfirmed_ = true, tries_ = 1;
    sentCyclic_ = stagedCyclic_, stagedCyclic_ = false;
    return l;
  }

  // ---------- Bestätigung und Wiederholung (Stop-and-wait) ----------

  /** Empfangsfenster nach einem Uplink ist zu. Unbestätigt: wiederholen (nur wenn dieses Gateway schon
   *  einmal bestätigt hat, höchstens TRIES Versuche), sonst ist der Rahmen verloren bzw. (altes Gateway) fertig. */
  void windowClosed() {
    if (!unconfirmed_) return;
    if (sentCyclic_) {
      unconfirmed_ = sentCyclic_ = false;
      if (pollMissed_ < 255) pollMissed_++;
      return;
    }
    if (gwAck_ && tries_ < TRIES) {
      retry_ = true;
      return;
    }
    giveUp();
  }
  /** Wiederholung wartet (stage() liefert bis dahin nichts). */
  bool retryDue() const { return retry_; }
  const uint8_t* retryFrame() const { return last_; }
  size_t retryLen() const { return lastLen_; }
  /** Wiederholung gesendet (danach wieder Fenster → windowClosed). */
  void retried() {
    retry_ = false;
    tries_++;
    repeated_++;
  }
  /** Wiederholung passt nicht ins Sendezeit-Budget: nicht verschieben, Rahmen gilt als verloren. */
  void retryBlocked() { giveUp(); }
  /** Dieses Gateway bestätigt (Merker; nach einem verlorenen Rahmen wieder aus). */
  bool gwAck() const { return gwAck_; }
  /** Gesendete Wiederholungen / Rahmen ohne Bestätigung aufgegeben. */
  uint32_t repeated() const { return repeated_; }
  uint32_t lost() const { return lost_; }
  /** Letzter Uplink wartet noch auf seine Bestätigung. */
  bool unconfirmed() const { return unconfirmed_; }
  /** Vorbereiteten Klartext verwerfen (passt nie ins Budget). */
  void dropStaged() {
    if (staged_) drops_++;
    if (stagedEnd_) breakMsg();
    staged_ = 0, stagedEnd_ = 0, stagedCyclic_ = false;
  }
  uint32_t sent() const { return sent_; }

  // ---------- Empfangen ----------

  enum RxResult : int8_t { RX_OK = 0, RX_FOREIGN = -1, RX_BAD = -2, RX_REPLAY = -3 };
  /**
   * Downlink prüfen und Nachrichten an fn geben. Fremde Rahmen (anderes Gerät, Uplink) still ignorieren.
   * Downlinks tragen die Epoche des Gateways im Kopf, die Epoche des Geräts ist über die AAD gebunden
   * (Downlink für eine frühere Geräte-Epoche = falscher Tag). Zähler = beantworteter eigener Uplink:
   * nur steigend und nur bis zum zuletzt gesendeten. Frühere Gateway-Epochen (Gateway gelöscht/getauscht,
   * Mitschnitt des alten) werden gesperrt.
   */
  RxResult receive(const uint8_t* frame, size_t len, MsgFn fn, void* ctx) {
    uint32_t dev, gwEpoch, ctr;
    uint8_t dir, ver;
    if (!peek(frame, len, dev, gwEpoch, ctr, dir, ver) || ver != ver_ || dev != id_ || dir != Down) return RX_FOREIGN;
    int pl = openDown(key_, epoch_, frame, len, rx_);
    if (pl < 0) {
      rejected_++;
      return RX_BAD;
    }
    if (ctr >= up_ || gwGuard_.check(gwEpoch, ctr) == UpGuard::OLD_EPOCH || !replay_.accept(ctr)) {
      rejected_++;
      return RX_REPLAY;
    }
    gwGuard_.accept(gwEpoch, ctr);
    bool cmd = false, ack = false;
    uint8_t t, l;
    const uint8_t* d;
    for (Reader s(rx_, (size_t)pl); s.next(t, d, l);) {
      cmd |= t == PUB || t == FRAG;
      if (t == ACK) ack = true, gwPollS_ = l ? d[0] : 0;
    }
    // Downlink-Zähler nur bei Befehlen in den Flash (vor dem Ausführen): ein reines ACK kann ein Neustart
    // vergessen, ein Befehl darf nach einem Neustart nicht noch einmal angenommen werden
    if (cmd && saveDown_) saveDown_(ctr, ctx_);
    if (ack && unconfirmed_ && ctr == awaitCtr_) {  // neues Gateway bestätigt genau diesen Uplink
      unconfirmed_ = retry_ = sentCyclic_ = false;
      gwAck_ = true, pollMissed_ = 0;
      partSent();
    }
    Reader r(rx_, (size_t)pl);
    while (r.next(t, d, l)) {  // unbekannte Satztypen still überspringen (neuere Gateways)
      if (t == PUB)
        deliver(d, l, fn, ctx);
      else if (t == FRAG && frags_.add(d, l))
        deliver(frags_.data(), frags_.len(), fn, ctx);
      else if (t == HELLO_REQ)
        helloReq_ = true, breakMsg();  // Gateway kennt uns nicht mehr: auch keine angefangene Nachricht
    }
    return RX_OK;
  }
  uint32_t rejected() const { return rejected_; }
  /** Befehle, die als Wiederholung erkannt und nicht noch einmal ausgeführt wurden. */
  uint32_t duplicates() const { return dupes_; }

  static constexpr uint32_t RESERVE = 64;
  static constexpr uint8_t TRIES = 3;  // Sendungen je Rahmen (1 + 2 Wiederholungen)
  static constexpr size_t SEEN = CORE_SEEN;
  static constexpr size_t PART = MAX_PLAIN - ACK_UP - 2 - 3;  // Nutzdaten je Fragment
  static constexpr size_t TOPIC_MAX = 128, MAX_MSG = 32 * PART;

private:
  const char* dev_ = "";
  const char* prefix_ = "homeassistant";
  uint8_t key_[16] = {};
  uint32_t id_ = 0;
  uint8_t ver_ = VERSION;
  static constexpr uint8_t PRIO = 0x80;  // im Typ-Byte eines Eintrags (Satztypen < 0x80)
  bool prio_ = false, hasFirst_ = false;
  uint8_t q_[CAP];
  size_t n_ = 0, openAt_ = 0, left_ = 0, fragOff_ = 0, staged_ = 0;
  bool open_ = false, stagedData_ = false, stagedPrio_ = false;
  bool helloReq_ = false;  // A31: Gateway bittet um HELLO + Abos (HELLO_REQ)
  uint8_t msgId_ = 0;
  /** Zuletzt angefangene lange Nachricht: Prüfsumme und Länge ihrer Daten, Nummer, bis off lückenlos bestätigt. */
  struct Part {
    uint32_t h = 0;
    uint16_t len = 0, off = 0;
    uint8_t id = 0;
  };
  Part part_;
  bool msgOk_ = false;                    // bisher jedes Stück bestätigt (nach einer Lücke verwirft das Gateway alles)
  uint16_t stagedEnd_ = 0, lastEnd_ = 0;  // Ende des vorbereiteten / zuletzt gesendeten Stücks (0 = kein Stück)
  /** Lange Nachricht beginnen: dieselbe wie vor dem Schlaf → ab der bestätigten Stelle weiter, sonst neue Nummer und 0. */
  size_t startMsg(const uint8_t* d, size_t dl) {
    uint32_t h = 2166136261u;
    for (size_t i = 0; i < dl; i++) h = (h ^ d[i]) * 16777619u;
    msgOk_ = true;
    if (part_.off && part_.off < dl && part_.len == dl && part_.h == h) return msgId_ = part_.id, part_.off;
    part_.h = h, part_.len = (uint16_t)dl, part_.off = 0, part_.id = ++msgId_;
    return 0;
  }
  void breakMsg() { msgOk_ = false, part_.off = 0; }
  /** Zuletzt gesendetes Stück ist drüben (ganze Nachricht: nichts fortzusetzen). */
  void partSent() {
    if (lastEnd_ && msgOk_) part_.off = lastEnd_ < part_.len ? lastEnd_ : 0;
    lastEnd_ = 0;
  }
  uint32_t firstAt_ = 0, drops_ = 0, sent_ = 0, rejected_ = 0, dupes_ = 0;
  struct Seen {
    uint32_t h;
    uint16_t num;
  };
  Seen seen_[SEEN] = {};  // letzte Befehlsnummer je Topic (nur RAM: ein Neustart darf sie vergessen)
  uint8_t seenNext_ = 0;

  /** Befehlsnummer zum ersten Mal für dieses Topic? Merkt sie sich (älteste Zeile wird ersetzt). */
  bool firstTime(const char* topic, uint16_t num) {
    uint32_t h = 2166136261u;  // FNV-1a
    for (const char* c = topic; *c; c++) h = (h ^ (uint8_t)*c) * 16777619u;
    h |= 1;  // 0 = freie Zeile
    for (auto& s : seen_)
      if (s.h == h) {
        if (s.num == num) return false;
        s.num = num;
        return true;
      }
    seen_[seenNext_] = {h, num};
    seenNext_ = (uint8_t)((seenNext_ + 1) % SEEN);
    return true;
  }
  uint8_t plain_[MAX_PLAIN];
  uint8_t rx_[MAX_PLAIN];
  uint8_t last_[MAX_FRAME];  // zuletzt gesendeter Rahmen (Wiederholung)
  uint8_t lastLen_ = 0, tries_ = 0;
  bool unconfirmed_ = false, retry_ = false, gwAck_ = false, poll_ = false;
  bool cyclic_ = false, stagedCyclic_ = false, sentCyclic_ = false;  // poll_ / vorbereiteter / gesendeter Rahmen ist eine zyklische Abfrage
  uint8_t gwPollS_ = 0, pollMissed_ = 0;
  uint32_t awaitCtr_ = 0, repeated_ = 0, lost_ = 0;
  void giveUp() {
    unconfirmed_ = retry_ = false;
    if (!gwAck_) {  // Gateway bestätigt nie (alt, oder SF12: Antwort länger als das Fenster): einmal senden, kein Verlust
      partSent();
      return;
    }
    lost_++;
    gwAck_ = false;  // bis zur nächsten Bestätigung ohne Wiederholung
    if (lastEnd_) breakMsg();
    lastEnd_ = 0;
  }
  uint32_t epoch_ = 0, up_ = 0, upReserved_ = 0;
  Replay replay_;
  UpGuard gwGuard_;  // Epochen des Gateways (nur RAM; Zähler-Replay deckt Neustarts ab)
  SaveFn saveUp_ = nullptr, saveDown_ = nullptr;
  void* ctx_ = nullptr;
  Reassembly<1024> frags_;
  char msg_[1024];

  bool putRec(uint8_t type, const uint8_t* d, size_t l, uint32_t now, bool unique) {
    if (unique)
      for (size_t i = 0; i < n_;) {  // genau gleicher Eintrag wartet schon
        size_t dl = (size_t)q_[i + 1] | ((size_t)q_[i + 2] << 8);
        if ((q_[i] & ~PRIO) == type && dl == l && !memcmp(q_ + i + 3, d, l)) {
          if (prio_) q_[i] |= PRIO;  // wartet schon – jetzt mit Vorrang
          return true;
        }
        i += 3 + dl;
      }
    if (open_ || n_ + 3 + l > CAP) {
      drops_++;
      return false;
    }
    q_[n_++] = (uint8_t)(type | (prio_ ? PRIO : 0));
    q_[n_++] = (uint8_t)l;
    q_[n_++] = (uint8_t)(l >> 8);
    memcpy(q_ + n_, d, l);
    n_ += l;
    markFirst(now);
    return true;
  }
  /** Älteste wartende Nachricht merken (eigener Merker: now | 1 lag bei geradem now 1 ms in der Zukunft,
   *  dann ergab now - firstAt_ einen Überlauf und der Rahmen ging sofort statt nach batchMs). */
  void markFirst(uint32_t now) {
    if (!hasFirst_) firstAt_ = now, hasFirst_ = true;
  }
  /** Eintrag dieses Typs, dessen Daten ab Stelle skip mit key (Länge kl) beginnen und mind. minLen lang sind. */
  size_t find(uint8_t type, const uint8_t* key, size_t kl, size_t minLen, size_t skip = 0) const {
    for (size_t i = 0; i < n_;) {
      size_t dl = (size_t)q_[i + 1] | ((size_t)q_[i + 2] << 8);
      bool busy = i == 0 && fragOff_;  // wird gerade in Stücken gesendet
      if (!busy && (q_[i] & ~PRIO) == type && dl >= minLen && dl >= skip + kl && (!kl || !memcmp(q_ + i + 3 + skip, key, kl))) return i;
      i += 3 + dl;
    }
    return SIZE_MAX;
  }
  /** Wartende Nachricht auf dasselbe Topic entfernen (nur der neueste Wert zählt). */
  bool dropSame(uint8_t type, const char* t, size_t tl0) {  // true = der entfernte hatte Vorrang
    size_t i = find(type, (const uint8_t*)t, tl0, 1 + tl0, 1);
    if (i == SIZE_MAX) return false;
    bool p = q_[i] & PRIO;
    remove(i, 3 + ((size_t)q_[i + 1] | ((size_t)q_[i + 2] << 8)));
    return p;
  }
  void dropType(uint8_t type) {
    size_t i = find(type, nullptr, 0, 0);
    if (i != SIZE_MAX) remove(i, 3 + ((size_t)q_[i + 1] | ((size_t)q_[i + 2] << 8)));
  }
  size_t finishStage(Writer& w, bool any, bool prio) {
    if (!n_) hasFirst_ = false;
    if (!any && !poll_) return 0;  // nur ACK, aber keine Abfrage gewünscht
    if (!any && gwPollS_) {  // reine Abfrage: das Gateway sichert ihren Zähler nicht und erkennt an der Epoche, dass sie frisch ist
      uint8_t b[6];
      put32(b, replay_.last());
      b[4] = (uint8_t)gwGuard_.epoch(), b[5] = (uint8_t)(gwGuard_.epoch() >> 8);
      w = Writer(plain_, MAX_PLAIN);
      w.rec(ACK, b, 6);
    }
    stagedCyclic_ = !any && cyclic_;
    poll_ = cyclic_ = false;
    stagedData_ = any;
    stagedPrio_ = prio || !any;  // nur Vorrang-Einträge bzw. nur Abfrage: darf in die Befehls-Reserve
    staged_ = w.len();
    return HDR + staged_ + TAG;
  }
  /** Nur Einträge mit Vorrang (ganz, ohne Fragmente) in den Rahmen; ein laufendes Fragment bleibt stehen. */
  size_t stagePrio() {
    Writer w(plain_, MAX_PLAIN);
    uint8_t ack[4];
    put32(ack, replay_.last());
    w.rec(ACK, ack, 4);
    bool any = false;
    for (size_t i = 0; i < n_;) {
      size_t dl = (size_t)q_[i + 1] | ((size_t)q_[i + 2] << 8);
      bool busy = i == 0 && fragOff_;
      if (!busy && (q_[i] & PRIO) && dl <= 255 && w.rec(q_[i] & ~PRIO, q_ + i + 3, dl)) {
        remove(i, 3 + dl);
        any = true;
        continue;
      }
      i += 3 + dl;
    }
    return finishStage(w, any, true);
  }
  void remove(size_t at, size_t len) {
    memmove(q_ + at, q_ + at + len, n_ - at - len);
    n_ -= len;
    if (open_ && openAt_ > at) openAt_ -= len;
  }
  void deliver(const uint8_t* d, size_t l, MsgFn fn, void* ctx) {
    bool retain;
    const char* st;
    const uint8_t* pay;
    size_t plen;
    uint16_t num;
    if (!parsePub(d, l, retain, st, pay, plen, &num)) return;
    if (num && !firstTime(st, num)) {  // Wiederholung (Gateway war beim Senden unsicher): nicht noch einmal ausführen
      dupes_++;
      return;
    }
    char t[TOPIC_MAX + 64];
    expand(st, dev_, prefix_, t, sizeof t);
    if (plen >= sizeof msg_) return;
    memcpy(msg_, pay, plen);
    msg_[plen] = 0;
    if (fn) fn(t, msg_, ctx);
  }
};

}  // namespace lora
}  // namespace sy
