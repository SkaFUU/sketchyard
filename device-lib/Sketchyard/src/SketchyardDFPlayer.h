// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// DFPlayer Mini (MP3 von SD-Karte, UART 9600) – eigenes Protokoll (sy/dfplayer.h), keine Bibliothek,
// wartet nie auf Antworten.
//
//   SyUart mp3Uart{SyUart::HW, 1, 16, 17};      // RX 16 (← TX des Moduls), TX 17 (→ RX des Moduls über 1 kΩ)
//   SyDfPlayer mp3{mp3Uart, 4};                  // BUSY an GPIO4 (optional)
//   mp3.play(3);  mp3.playFolder(2, 15);  mp3.volume(20);  mp3.playing();
//
// Befehle kommen in eine Warteschlange und gehen mit 100 ms Abstand raus (gapMs, 20–1000), erst wenn das
// Modul nach dem Einschalten bereit ist (Meldung 3F; nach 0,7 s ohne 3F eine Abfrage, weil ein schon laufendes Modul nach
// einem Board-Neustart kein 3F schickt; höchstens 3 s). Stop/Pause verwerfen noch offene Startbefehle.
// „Spielt“: mit BUSY-Pin (LOW = spielt) zuverlässig, sonst aus den Meldungen (3D = Track fertig).
// Lautstärke und Klang überleben Neustart und OTA (SyPersist, Schlüssel nach dem Zeilennamen).
// Verdrahtung: VCC 5 V, Board-TX → Modul-RX mit 1 kΩ in Reihe (Störgeräusche, Pegel), Modul-TX → Board-RX
// direkt, Lautsprecher max. 3 W an SPK1/SPK2 (nie an GND), 100–470 µF an VCC.
#include "SketchyardIO.h"
#include "sy/dfplayer.h"
#include "sy/persist.h"
#include "sy/uart.h"
#include <stdio.h>

class SyDfPlayer : public sy::IoItem {
public:
  static constexpr uint8_t NO_PIN = 255;
  /** Klang (EQ) */
  enum Eq : uint8_t { NORMAL = 0, POP, ROCK, JAZZ, CLASSIC, BASS };

  /** uart: RX = TX des Moduls, TX = RX des Moduls; busy: BUSY-Pin oder NO_PIN;
   *  volume/eq: Startwerte, solange nichts gespeichert ist; name: Zeilenname (Schlüssel);
   *  gapMs: Abstand zwischen zwei Befehlen (20–1000 ms; manche Nachbauten verschlucken sonst Befehle). */
  SyDfPlayer(SyUart& uart, uint8_t busy = NO_PIN, uint8_t volume = 20, uint8_t eq = NORMAL, const char* name = "DFPLAYER",
             uint16_t gapMs = sy::DfCore::GAP_MS)
      : IoItem(uart.rx()),
        uart_(uart),
        busy_(busy),
        name_(name),
        vol_(key(keyV_, name, 'v'), volume > 30 ? 30 : volume),
        eq_(key(keyE_, name, 'e'), eq > BASS ? NORMAL : eq) {
    core_.setGap(gapMs);
    nextDf_ = firstDf();
    firstDf() = this;
  }

  /** Track n (1–2999: Reihenfolge auf der Karte bzw. /mp3/0001.mp3). */
  void play(uint16_t n) {
    if (n) push(sy::df::PLAY, n);
  }
  /** Datei aus Ordner /01–/99, Datei 001–255 (z. B. /02/015.mp3). */
  void playFolder(uint8_t folder, uint8_t file) {
    if (folder && folder <= 99 && file) push(sy::df::PLAY_FOLDER, (uint16_t)(folder << 8 | file));
  }
  void stop() { push(sy::df::STOP, 0); }
  void pause() { push(sy::df::PAUSE, 0); }
  void resume() { push(sy::df::RESUME, 0); }
  void next() { push(sy::df::NEXT, 0); }
  void prev() { push(sy::df::PREV, 0); }
  /** Spielt → Pause, sonst weiter. */
  void toggle() { playing() ? pause() : resume(); }
  /** Lautstärke 0–30 (wird gespeichert). */
  void volume(uint8_t v) {
    if (v > 30) v = 30;
    vol_ = v;
    push(sy::df::VOLUME, v);
  }
  uint8_t volume() { return vol_.get(); }
  /** Klang 0–5 (NORMAL, POP, ROCK, JAZZ, CLASSIC, BASS; wird gespeichert). */
  void eq(uint8_t e) {
    if (e > BASS) return;
    eq_ = e;
    push(sy::df::EQ, e);
  }
  uint8_t eq() { return eq_.get(); }
  /** Spielt gerade. */
  bool playing() const { return core_.playing(millis(), busy_ != NO_PIN, busy_ != NO_PIN && digitalRead(busy_) == LOW); }
  /** Modul hat sich seit dem Start gemeldet, eine SD-Karte steckt und kein Fehler ist offen (der nächste Start
   *  löscht ihn). */
  bool ok() const { return core_.seenAt() && core_.card() && !core_.error(); }
  /** SD-Karte steckt (laut Modul). */
  bool card() const { return core_.card(); }
  /** Abstand zwischen zwei Befehlen ändern (20–1000 ms). */
  void setGap(uint16_t ms) { core_.setGap(ms); }
  /** Letzter Fehlercode des Moduls (0 = keiner; 5/6 = Track fehlt, 8 = Karte). */
  uint16_t error() const { return core_.error(); }
  /** Zuletzt fertig gespielter Track und wie oft schon einer fertig wurde (für „nach dem Ende …“). */
  uint16_t lastDone() const { return core_.lastDone(); }
  uint32_t doneCount() const { return core_.doneCount(); }

#if SY_HA
  void attachTrack(HaNumber& n) {
    haTrack_ = &n;
    n.setMin(1);
    n.setMax(2999);
    n.setStep(1);
    n.setMode(HaNumber::Box);
    n.setIcon("mdi:music-box");
    n.onCommand(&SyDfPlayer::trackCmd);
  }
  void attachFolder(HaNumber& n) {
    haFolder_ = &n;
    n.setMin(0);
    n.setMax(99);
    n.setStep(1);
    n.setMode(HaNumber::Box);
    n.setIcon("mdi:folder-music");
    n.onCommand(&SyDfPlayer::folderCmd);
  }
  void attachPlay(HaButton& b) {
    haPlay_ = &b;
    b.setIcon("mdi:play");
    b.onCommand(&SyDfPlayer::playCmd);
  }
  void attachStop(HaButton& b) {
    haStop_ = &b;
    b.setIcon("mdi:stop");
    b.onCommand(&SyDfPlayer::stopCmd);
  }
  void attachPause(HaButton& b) {
    haPause_ = &b;
    b.setIcon("mdi:play-pause");
    b.onCommand(&SyDfPlayer::pauseCmd);
  }
  void attachNext(HaButton& b) {
    haNext_ = &b;
    b.setIcon("mdi:skip-next");
    b.onCommand(&SyDfPlayer::nextCmd);
  }
  void attachVolume(HaNumber& n) {
    haVol_ = &n;
    n.setMin(0);
    n.setMax(30);
    n.setStep(1);
    n.setMode(HaNumber::Slider);
    n.setIcon("mdi:volume-high");
    n.onCommand(&SyDfPlayer::volumeCmd);
  }
  void attachEq(HaSelect& s) {
    haEq_ = &s;
    s.setOptions("normal;pop;rock;jazz;classic;bass");
    s.setIcon("mdi:equalizer");
    s.onCommand(&SyDfPlayer::eqCmd);
  }
  void attachPlaying(HaBinarySensor& b) {
    haPlaying_ = &b;
    b.setIcon("mdi:music");
  }
#endif

  void begin() override {
    if (busy_ != NO_PIN) pinMode(busy_, INPUT_PULLUP);  // abgezogen = high = spielt nicht
    uart_.begin(9600, SyUart::C8N1, 64);
    core_.start(millis());
    // gespeicherte Werte nach dem Start des Moduls setzen
    core_.push(sy::df::VOLUME, vol_.get());
    core_.push(sy::df::EQ, eq_.get());
    started_ = true;
    said_ = 0;
    cardSaid_ = false;
#if SY_HA
    if (haVol_) haVol_->setCurrentState(vol_.get());
    if (haEq_) haEq_->setCurrentState((int8_t)eq_.get());
    if (haTrack_ && !haTrack_->hasValue()) haTrack_->setCurrentState(1);
    if (haFolder_ && !haFolder_->hasValue()) haFolder_->setCurrentState(0);
#endif
  }
  void update(uint32_t now) override {
    if (!started_) return;
    // nur hier lesen (loop), höchstens 64 Byte je Zyklus
    int n = uart_.available();
    if (n > 64) n = 64;
    while (n-- > 0)
      if (parser_.feed((uint8_t)uart_.read())) core_.onFrame(parser_.cmd(), parser_.param(), now);
    core_.tick(now, [this](const uint8_t* f, size_t len) { uart_.write(f, len); });
    if (busy_ != NO_PIN) core_.syncBusy(now, digitalRead(busy_) == LOW);
    report();
#if SY_HA
    if (haPlaying_) haPlaying_->setState(playing());  // sendet nur bei Wechsel
#endif
  }
  /** OTA/Safe-Mode/Schlaf: Wiedergabe anhalten, UART freigeben; begin() startet neu. */
  void idle() override {
    if (started_) {
      uint8_t f[sy::df::LEN];
      sy::dfFrame(f, sy::df::STOP, 0);
      uart_.write(f, sizeof(f));
      uart_.flush();
      uart_.end();
    }
    started_ = false;
#if SY_HA
    if (haPlaying_) haPlaying_->setState(false);
#endif
  }

private:
  SyUart& uart_;
  uint8_t busy_;
  const char* name_;
  char keyV_[40], keyE_[40];
  SyPersist<uint8_t> vol_, eq_;
  sy::DfParser parser_;
  sy::DfCore core_;
  bool started_ = false;
  uint16_t said_ = 0;  // zuletzt gemeldeter Fehler
  bool timeoutSaid_ = false;
  bool cardSaid_ = false;  // „no SD card“ schon gemeldet
  SyDfPlayer* nextDf_;
#if SY_HA
  HaNumber *haTrack_ = nullptr, *haFolder_ = nullptr, *haVol_ = nullptr;
  HaButton *haPlay_ = nullptr, *haStop_ = nullptr, *haPause_ = nullptr, *haNext_ = nullptr;
  HaSelect* haEq_ = nullptr;
  HaBinarySensor* haPlaying_ = nullptr;
#endif

  static SyDfPlayer*& firstDf() {
    static SyDfPlayer* f = nullptr;
    return f;
  }
  static const char* key(char* buf, const char* name, char what) {
    snprintf(buf, 40, "df_%s_%c", name, what);
    return buf;
  }
  void push(uint8_t cmd, uint16_t p) {
    if (!core_.push(cmd, p)) note("queue full - command dropped");
  }
  /** Fehler und fehlenden Start einmal ins Log. */
  void report() {
    uint16_t e = core_.error();
    if (e && e != said_) {
      char m[48];
      snprintf(m, sizeof(m), "error %u%s", (unsigned)e, e == 5 || e == 6 ? " (track not found)" : e == 8 ? " (SD card)" : "");
      note(m);
    }
    said_ = e;
    if (core_.bootTimeout() && !core_.seenAt() && !timeoutSaid_) {
      timeoutSaid_ = true;
      note("no answer - wiring (TX/RX crossed?), SD card, 5 V?");
    }
    if (core_.seenAt() && !core_.card()) {
      if (!cardSaid_) note("no SD card");
      cardSaid_ = true;
    } else cardSaid_ = false;
  }
  void note(const char* what) {
    char m[80];
    snprintf(m, sizeof(m), "DFPlayer %s: %s", name_, what);
    sy::ioNoteSend(m);
  }
#if SY_HA
  static SyDfPlayer* find(const void* e) {
    for (SyDfPlayer* d = firstDf(); d; d = d->nextDf_)
      if (d->haTrack_ == e || d->haFolder_ == e || d->haVol_ == e || d->haPlay_ == e || d->haStop_ == e || d->haPause_ == e || d->haNext_ == e ||
          d->haEq_ == e)
        return d;
    return nullptr;
  }
  static void trackCmd(float v, HaNumber* n) {
    if (find(n) && v >= 1 && v <= 2999) n->setState((float)(long)v);
  }
  static void folderCmd(float v, HaNumber* n) {
    if (find(n) && v >= 0 && v <= 99) n->setState((float)(long)v);
  }
  /** Play: Track aus „Track“, mit Ordner > 0 als Datei im Ordner. */
  static void playCmd(HaButton* b) {
    SyDfPlayer* d = find(b);
    if (!d) return;
    long t = d->haTrack_ ? (long)d->haTrack_->getCurrentState() : 1;
    long f = d->haFolder_ ? (long)d->haFolder_->getCurrentState() : 0;
    if (f > 0) {
      if (t > 255) d->note("folder files go up to 255");
      else d->playFolder((uint8_t)f, (uint8_t)t);
    } else d->play((uint16_t)t);
  }
  static void stopCmd(HaButton* b) {
    if (SyDfPlayer* d = find(b)) d->stop();
  }
  static void pauseCmd(HaButton* b) {
    if (SyDfPlayer* d = find(b)) d->toggle();
  }
  static void nextCmd(HaButton* b) {
    if (SyDfPlayer* d = find(b)) d->next();
  }
  static void volumeCmd(float v, HaNumber* n) {
    SyDfPlayer* d = find(n);
    if (!d || v < 0) return;
    d->volume((uint8_t)(v + 0.5f));
    n->setState(d->volume());
  }
  static void eqCmd(int8_t i, HaSelect* s) {
    SyDfPlayer* d = find(s);
    if (!d || i < 0) return;
    d->eq((uint8_t)i);
    s->setState((int8_t)d->eq());
  }
#endif
};
