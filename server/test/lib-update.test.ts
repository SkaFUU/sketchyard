// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
// 0.20 Bibliotheken: Update-Hinweis nur für Registry-Libs mit neuerer Version im Index.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findUpdates } from '../src/libraries.js';
import { libDownloadFailed } from '../src/build.js';

test('findUpdates: nur Registry-Libs mit neuerer Version', () => {
  const latest = new Map<string, string | undefined>([
    ['PubSubClient', '2.8.0'],
    ['RadioLib', '7.2.1'],
    ['HX711', '0.5.0'],
    ['Old Lib', '1.10.0'],
  ]);
  const r = findUpdates(
    [
      'PubSubClient@2.8.0', // aktuell
      'RadioLib@7.1.2', // neuer da
      'HX711@0.6.0', // lokal neuer als Index → kein Hinweis
      'Old Lib@1.9.3', // Name mit Leerzeichen, 1.10 > 1.9
      'Unknown@1.0.0', // nicht im Index
      { git: 'https://example.invalid/x.git#v1' },
      { local: 'Mine@1.0.0' },
    ],
    latest,
  );
  assert.deepEqual(r, [
    { name: 'RadioLib', current: '7.1.2', latest: '7.2.1' },
    { name: 'Old Lib', current: '1.9.3', latest: '1.10.0' },
  ]);
});

test('libDownloadFailed: Download-Fehler aus dem arduino-cli-Log (offline)', () => {
  assert.equal(libDownloadFailed('Error downloading library ArduinoJson@7.4.3...'), 'ArduinoJson@7.4.3');
  assert.equal(libDownloadFailed('ArduinoJson@7.4.3 Download failed: performing HEAD request: Head "https://x/y.zip": proxyconnect tcp'), 'ArduinoJson@7.4.3');
  assert.equal(libDownloadFailed('Adafruit BME280 Library@2.2.4 Download failed: dial tcp'), 'Adafruit BME280 Library@2.2.4');
  assert.equal(libDownloadFailed('Downloading library ArduinoJson@7.4.3...'), undefined);
  assert.equal(libDownloadFailed('ArduinoJson@7.0.0 downloaded'), undefined);
  assert.equal(libDownloadFailed('sketch.ino:3:10: fatal error: ArduinoJson.h: No such file or directory'), undefined);
});

test('findUpdates: leere Liste und Einträge ohne Version', () => {
  assert.deepEqual(findUpdates([], new Map()), []);
  assert.deepEqual(findUpdates(['NoVersion'], new Map([['NoVersion', '1.0.0']])), []);
});
