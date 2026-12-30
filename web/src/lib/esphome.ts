// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * 1.2: Häkchen „Auf dem Gerät läuft noch ESPHome“ anbieten? Nicht, solange sich von dort eine Sketchyard-Firmware
 * meldet. Nach einem misslungenen Umstieg aber doch: Der Broker kann den Stand der neuen Firmware noch halten.
 */
export const offerEsphome = (d: { fqbn?: string; lastFlash?: { esphome?: boolean } }, rt?: { online?: boolean; report?: unknown }) =>
  !!d.fqbn?.startsWith('esp32:') && (!!d.lastFlash?.esphome || !(rt?.online && rt.report));
