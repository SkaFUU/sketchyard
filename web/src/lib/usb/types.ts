// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// Gemeinsame Typen für das Flashen im Browser (Plan kommt vom Server, siehe server/src/webflash.ts)
export interface Plan {
  device: string;
  firmware: { id: string; version?: string };
  kind: 'esp32' | 'esp8266' | 'uf2' | 'avr' | 'sam';
  mcu: string;
  protocol?: 'stk500v1' | 'stk500v2' | 'avr109';
  baud?: number;
  /** SAM (Arduino Due): true = Native-USB-Port, false = Programming Port */
  native?: boolean;
  files: { file: string; role: 'bootloader' | 'partitions' | 'app' | 'uf2' | 'bin'; offset?: number; size: number }[];
  erase: { offset: number; size: number; what: string }[];
  warnings: string[];
  protected: boolean;
  /** Firmware hört auf Improv-Serial → nach dem Flashen „WLAN einrichten“ */
  improv?: boolean;
  /** Hardware-Profil: wie das Board in den Flash-Modus kommt (ESP-01: GPIO0 an GND) */
  note?: string;
}

export interface FlashCallbacks {
  log: (line: string) => void;
  status: (text: string) => void;
  progress: (done: number, total: number) => void;
}
