// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// Neustart / Container neu angelegt mit demselben Datenordner: die ID bleibt – auch wenn der Status
// vom vorigen Lauf noch gehalten auf „online“ steht (keine doppelten Einträge in HA).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OLD_ID, startWithSameId } from './instance-id-helper.js';

test('Neustart: gehaltenes „online“ ohne laufende Instanz → ID bleibt', async () => {
  const r = await startWithSameId('stale');
  assert.equal(r.id, OLD_ID);
  assert.equal(r.settings.instanceId, OLD_ID);
  assert.equal(r.statusSeen, 'online'); // frisch gemeldet, nicht nur der alte gehaltene Wert
});
