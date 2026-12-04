// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { posixTz, timeZones } from '../src/tz.js';

test('Zeitzone → POSIX-Regel (Sommer-/Winterzeit)', () => {
  assert.equal(posixTz('Europe/Vienna', 2026), 'CET-1CEST,M3.5.0,M10.5.0/3');
  assert.equal(posixTz('Europe/Berlin', 2026), 'CET-1CEST,M3.5.0,M10.5.0/3');
  assert.equal(posixTz('Europe/London', 2026), 'GMT0BST,M3.5.0/1,M10.5.0');
  assert.equal(posixTz('America/New_York', 2026), 'EST5EDT,M3.2.0,M11.1.0');
  assert.equal(posixTz('UTC'), 'UTC0');
  // ohne Sommerzeit, halbe Stunden
  assert.match(posixTz('Asia/Kolkata', 2026), /^[A-Z]+-5:30$/);
  // Südhalbkugel: Sommerzeit im Oktober, Ende im April
  assert.match(posixTz('Australia/Sydney', 2026), /^AEST-10AEDT,M10\.1\.0,M4\.1\.0\/3$/);
  assert.throws(() => posixTz('Mond/Krater'), /unbekannt/);
  assert.ok(timeZones().includes('Europe/Vienna') && timeZones().includes('UTC'));
});
