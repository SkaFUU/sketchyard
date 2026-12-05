// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// Normaler Neustart (Vorlauf sauber beendet, Status „offline“): die ID bleibt.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OLD_ID, startWithSameId } from './instance-id-helper.js';

test('Neustart nach sauberem Ende → ID bleibt', async () => {
  const r = await startWithSameId('offline');
  assert.equal(r.id, OLD_ID);
  assert.equal(r.settings.instanceId, OLD_ID);
  assert.equal(r.statusSeen, 'online');
  assert.equal(r.settings.instanceDir, undefined); // Altlast der Pfad-Erkennung entfernt
});
