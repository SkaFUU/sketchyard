// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: MIT
#pragma once
// Serielle Schnittstelle (UART) für Module der Pin-Tabelle (GPS, Modbus RTU, DFPlayer …).
//
// Die App teilt jeder UART-Zeile einen UART zu und legt ihn in sketchyard_io.h an:
//   SyUart sy_uart0{SyUart::HW, 1, 16, 17};      // ESP32: Serial1, RX 16, TX 17
//   SyGnss gps{sy_uart0, 9600};
// Wege je Chip:
//   ESP32/S3: Serial1, Serial2 (HW, freie Pins)   ESP32-C3: Serial1
//   ESP8266:  SoftwareSerial (SOFT, beliebige Pins außer GPIO16 für RX)
//   RP2040/RP2350: Serial1 (uart0) / Serial2 (uart1) auf passenden Pin-Paaren, sonst SerialPIO (PIO)
// Mehrere Zeilen am selben Bus (Modbus) teilen sich ein Objekt: begin()/end() zählen die Nutzer,
// gestartet wird beim ersten begin(), beendet beim letzten end().
// Lesen nur im loop() (update der Zeilen), nie aus Interrupts.
#include <Arduino.h>
#if defined(ESP8266)
#include <SoftwareSerial.h>
#elif !defined(ESP32) && !defined(ARDUINO_ARCH_RP2040)
#error "SyUart (UART in der Pin-Tabelle) gibt es für ESP32, ESP8266 und RP2040/RP2350"
#endif

class SyUart {
public:
  enum Kind : uint8_t { HW, SOFT, PIO };
  /** Datenbits, Parität, Stoppbits */
  enum Config : uint8_t { C8N1, C8E1, C8O1, C8N2 };
  static constexpr uint8_t NO_PIN = 255;

  /** kind/num: Weg und Nummer (HW: 1 = Serial1, 2 = Serial2 beim ESP32; 0 = uart0, 1 = uart1 beim RP2040).
   *  rx: Board empfängt, tx: Board sendet oder NO_PIN. */
  SyUart(Kind kind, uint8_t num, uint8_t rx, uint8_t tx = NO_PIN) : kind_(kind), num_(num), rx_(rx), tx_(tx) {}

  uint8_t rx() const { return rx_; }
  uint8_t tx() const { return tx_; }
  Kind kind() const { return kind_; }
  bool running() const { return users_ > 0 && s_; }

  /** RS485: Pin für DE/RE (Senderichtung, high = senden) – vor begin(). Umschalten:
   *  ESP32/S3/C3 Hardware-Halbduplex (RTS = DE, blockiert nicht), ESP8266 SoftwareSerial selbst,
   *  RP2040/RP2350 send(): DE high → schreiben → flush() → DE low (blockiert für die Dauer des Sendens). */
  void setDe(uint8_t de) { de_ = de; }
  uint8_t de() const { return de_; }

  /** Starten (beim ersten Nutzer). rxBuf: Empfangspuffer in Byte. false = UART gibt es nicht. */
  bool begin(uint32_t baud, Config cfg = C8N1, uint16_t rxBuf = 256) {
    if (users_++ > 0) return s_ != nullptr;
    baud_ = baud;
#if defined(ESP32)
    HardwareSerial* h = nullptr;
#if SOC_UART_NUM > 1
    if (num_ == 1) h = &Serial1;
#endif
#if SOC_UART_NUM > 2
    if (num_ == 2) h = &Serial2;
#endif
    if (!h) return false;
    static const uint32_t C[] = {SERIAL_8N1, SERIAL_8E1, SERIAL_8O1, SERIAL_8N2};
    h->setRxBufferSize(rxBuf);
    h->begin(baud, C[cfg & 3], rx_, tx_ == NO_PIN ? -1 : tx_);
    if (de_ != NO_PIN) {
      h->setPins(rx_, tx_ == NO_PIN ? -1 : tx_, -1, de_);  // RTS = DE
      h->setMode(UART_MODE_RS485_HALF_DUPLEX);
    }
    s_ = h;
#elif defined(ESP8266)
    static const EspSoftwareSerial::Config C[] = {SWSERIAL_8N1, SWSERIAL_8E1, SWSERIAL_8O1, SWSERIAL_8N2};
    // ISR-Puffer: ein uint32_t (4 B) je Signalflanke, bis 10 Flanken je Byte (8N1). Ohne Angabe
    // nimmt EspSoftwareSerial rxBuf × 10 Einträge = bei 256 Byte gut 10 KB Heap je UART – zu viel
    // neben WLAN+MQTT. Er muss nur die Flanken bis zum nächsten available()/read() im loop() halten:
    // Baud × höchste Loop-Pause (ISR_GAP_MS) Flanken, mindestens 128.
    // 9600 Bd → 9 × 50 = 450 Einträge ≈ 1,8 KB; 19200 Bd → 19 × 50 = 950 ≈ 3,8 KB. Längere Pausen (z. B. WLAN-Aufbau)
    // verlieren Zeichen; NMEA/Prüfsummen verwerfen den Satz dann sauber.
    uint32_t isr = baud / 1000 * ISR_GAP_MS;
    if (isr < 128) isr = 128;
    if (isr > (uint32_t)rxBuf * 10) isr = (uint32_t)rxBuf * 10;
    soft_.begin(baud, C[cfg & 3], rx_, tx_ == NO_PIN ? -1 : (int8_t)tx_, false, rxBuf, (int)isr);
    if (de_ != NO_PIN) soft_.setTransmitEnablePin(de_);
    s_ = &soft_;
#else
    static const uint16_t C[] = {SERIAL_8N1, SERIAL_8E1, SERIAL_8O1, SERIAL_8N2};
    if (de_ != NO_PIN) {
      digitalWrite(de_, LOW);  // empfangen
      pinMode(de_, OUTPUT);
    }
    if (kind_ == HW) {
      SerialUART& u = num_ == 0 ? Serial1 : Serial2;
      // ungültige Pins würden im Core anhalten – die App teilt nur passende Paare als HW zu
      if (!u.setRX(rx_) || !u.setTX(tx_)) return false;
      u.setFIFOSize(rxBuf);
      u.begin(baud, C[cfg & 3]);
      s_ = &u;
    } else {
      if (!pio_) pio_ = new SerialPIO(tx_, rx_, rxBuf);  // NOPIN = 255 = NO_PIN
      pio_->begin(baud, C[cfg & 3]);
      s_ = pio_;
    }
#endif
    return true;
  }
  /** Beenden (beim letzten Nutzer). */
  void end() {
    if (!users_ || --users_) return;
    if (!s_) return;
#if defined(ESP8266)
    soft_.end();
#elif defined(ESP32)
    static_cast<HardwareSerial*>(s_)->end();
#else
    if (kind_ == HW) static_cast<SerialUART*>(s_)->end();
    else pio_->end();
#endif
    s_ = nullptr;
  }

  int available() { return s_ ? s_->available() : 0; }
  int read() { return s_ ? s_->read() : -1; }
  size_t write(uint8_t b) { return s_ ? s_->write(b) : 0; }
  size_t write(const uint8_t* d, size_t n) { return s_ ? s_->write(d, n) : 0; }
  /** Senden mit RS485-Richtung (ohne DE-Pin wie write()). RP2040/RP2350 mit DE: blockiert bis alles draußen ist. */
  size_t send(const uint8_t* d, size_t n) {
    if (!s_) return 0;
#if defined(ARDUINO_ARCH_RP2040)
    if (de_ != NO_PIN) {
      digitalWrite(de_, HIGH);
      size_t w = s_->write(d, n);
      s_->flush();
      // PIO: flush() wartet nur auf den leeren FIFO – noch ein Zeichen Zeit für das letzte Byte
      if (kind_ == PIO) delayMicroseconds((uint32_t)(12000000UL / (baud_ ? baud_ : 9600)));
      digitalWrite(de_, LOW);
      return w;
    }
#endif
    return s_->write(d, n);
  }
  /** Wartet, bis alles gesendet ist (RS485: danach Senderichtung abschalten). */
  void flush() {
    if (s_) s_->flush();
  }
  /** Der Stream dahinter (nullptr vor begin()). */
  Stream* stream() { return s_; }

private:
  Kind kind_;
  uint8_t num_, rx_, tx_;
  uint8_t de_ = NO_PIN;
  uint8_t users_ = 0;
  uint32_t baud_ = 0;
  Stream* s_ = nullptr;
#if defined(ESP8266)
  /** Längste Pause zwischen zwei loop()-Durchläufen, die der ISR-Puffer überbrückt (siehe begin). */
  static constexpr uint32_t ISR_GAP_MS = 50;
  SoftwareSerial soft_;
#elif defined(ARDUINO_ARCH_RP2040)
  SerialPIO* pio_ = nullptr;
#endif
};
