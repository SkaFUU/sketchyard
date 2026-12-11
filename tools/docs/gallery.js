// SPDX-FileCopyrightText: 2026 Michael Thallmayer (MT-Automation)
// SPDX-License-Identifier: AGPL-3.0-only
/*
 * Beispiel-Galerie (A35 Teil 4): „In Sketchyard öffnen“.
 * Die Adresse der eigenen Instanz steht nur im localStorage dieses Browsers. Kein Abruf der Instanz,
 * nichts an Dritte. Der Link wird nur über DOM-Eigenschaften gesetzt (href, textContent), nie als HTML.
 * Wird von tools/docs/build.ts nach site/gallery.js kopiert; tools/test/docs-check.ts prüft base().
 */
(function (root) {
  'use strict';
  var KEY = 'sketchyard-addr';

  /** Adresse prüfen: nur http(s), ohne Benutzer/Passwort, ohne ?/#. Ergebnis: Basis ohne „/“ am Ende oder null. */
  function base(s) {
    s = String(s == null ? '' : s).trim();
    if (!s || s.length > 300) return null;
    if (/^[\/\\]{2}/.test(s)) return null; // //host bzw. \\host (protokollrelativ, Windows-Freigabe)
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) {
      if (/^[a-z][a-z0-9+.-]*:(?!\d)/i.test(s)) return null;  // javascript:, data: … (aber host:port geht)
      s = 'http://' + s;
    }
    var u;
    try {
      u = new URL(s);
    } catch (e) {
      return null;
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (u.username || u.password || u.search || u.hash || !u.hostname) return null;
    return u.origin + u.pathname.replace(/\/+$/, '');
  }

  /** Link in die App: „Gerät anlegen“ mit dem Beispiel */
  function openUrl(b, id) {
    return b + '/#/new?example=' + encodeURIComponent(id);
  }

  root.SketchyardGallery = { base: base, openUrl: openUrl };

  if (typeof document === 'undefined') return;
  var box = document.getElementById('sy-open-box');
  if (!box) return;
  var id = box.getAttribute('data-example') || '';
  var input = document.getElementById('sy-addr');
  var link = document.getElementById('sy-open');
  var msg = document.getElementById('sy-msg');
  var say = function (k) {
    msg.textContent = k ? box.getAttribute(k) || '' : '';
  };
  var show = function (b) {
    if (b) {
      link.href = openUrl(b, id);
      link.hidden = false;
    } else {
      link.removeAttribute('href');
      link.hidden = true;
    }
  };
  var stored = null;
  try {
    stored = base(localStorage.getItem(KEY));
  } catch (e) {}
  if (stored) input.value = stored;
  show(stored);
  box.hidden = false;

  var save = function () {
    var b = base(input.value);
    if (!b) {
      show(null);
      say('data-bad');
      return;
    }
    try {
      localStorage.setItem(KEY, b);
    } catch (e) {}
    input.value = b;
    show(b);
    say('data-saved');
  };
  document.getElementById('sy-save').addEventListener('click', save);
  input.addEventListener('keydown', function (e) {
    if (e.key === 'Enter') save();
  });
  document.getElementById('sy-forget').addEventListener('click', function () {
    try {
      localStorage.removeItem(KEY);
    } catch (e) {}
    input.value = '';
    show(null);
    say('data-forgot');
  });
  document.getElementById('sy-copy').addEventListener('click', function () {
    var text = document.getElementById('sy-path').textContent || '';
    var done = function () {
      say('data-copied');
    };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, function () {});
    else {
      var r = document.createRange();
      r.selectNodeContents(document.getElementById('sy-path'));
      var sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(r);
    }
  });
})(typeof globalThis !== 'undefined' ? globalThis : this);
