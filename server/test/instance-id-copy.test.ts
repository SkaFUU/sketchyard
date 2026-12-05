// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// Echte Kopie im Parallelbetrieb: eine andere Instanz mit derselben ID läuft → neue ID, und der
// Status der anderen Instanz wird nicht angetastet (kein „offline“ auf deren Topic).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OLD_ID, startWithSameId } from './instance-id-helper.js';

test('Kopie neben laufender Instanz → neue ID, die andere bleibt „online“', async () => {
  const r = await startWithSameId('live');
  assert.match(r.id, /^[0-9a-f]{8}$/);
  assert.notEqual(r.id, OLD_ID);
  assert.equal(r.settings.instanceId, r.id);
  assert.equal(r.oldStatus, 'online');
});
