/**
 * THE PAGE-SIDE WATCHER OF THE LAYOUT STREAM: when to capture, and two
 * security signals that cannot wait for a capture.
 *
 * It runs in an ISOLATED WORLD of the card page (its own globals; no page
 * script can see or call it) and talks to the Mac through a CDP binding scoped
 * to that world. It says:
 *
 *   'm'   something changed (a mutation, input, scroll, load, a running CSS
 *         transition or animation): at most once per page frame;
 *   'f1' / 'f0'  a field that takes text got / lost the focus;
 *   's'   a field stopped being secret between two captures (its type left
 *         `password`, or its autocomplete lost a secret token): the element is
 *         kept in the world, and the Mac reads it back by node
 *         (layout-capture.ts · takeTurned) before the next capture, so "show
 *         password" stays masked even if no capture ever saw it as a password;
 *   'p'   a payment field was added or named, even one removed again before
 *         any capture (a flash): the Mac seals the document.
 *
 * Runtime.enable must be on for the binding to reach the world (measured
 * 12-03); the card's own connection has it on (headless-chrome.ts).
 */
import { PAYMENT_AUTOCOMPLETE, PAYMENT_HINT, SECRET_AUTOCOMPLETE } from '../../shared/layout-sanitize'

/** Every session's world and binding carry its own random tag: two phones on one card never hear each other. */
export const layoutWorldName = (tag: string): string => `cookrew-layout-${tag}`
export const layoutBindingName = (tag: string): string => `__cookrewLayout_${tag}`
/** The world's store of elements that stopped being secret, taken by the Mac. */
export const LAYOUT_TURNED_STORE = '__cookrewLayoutTurned'
/** The world's off switch: the watcher stops observing and calling (layout-page.ts · stop). */
export const LAYOUT_STOP = '__cookrewLayoutStop'

export function layoutWatchScript(binding: string): string {
  return `(() => {
  if (globalThis.__cookrewLayoutWatch) return;
  Object.defineProperty(globalThis, '__cookrewLayoutWatch', { value: true });
  var SECRET = new RegExp(${JSON.stringify(SECRET_AUTOCOMPLETE.source)}, 'i');
  var PAY_TOKENS = new RegExp(${JSON.stringify(PAYMENT_AUTOCOMPLETE.source)}, 'i');
  var PAY_WORDS = new RegExp(${JSON.stringify(PAYMENT_HINT.source)}, 'i');
  var turned = [];
  Object.defineProperty(globalThis, '${LAYOUT_TURNED_STORE}', { value: function () { var out = turned; turned = []; return out; } });
  var off = false;
  var call = function (payload) { if (off) return; try { ${binding}(payload); } catch (_) {} };
  Object.defineProperty(globalThis, '${LAYOUT_STOP}', { value: function () { off = true; try { observer.disconnect(); } catch (_) {} } });
  var pending = false, anim = 0;
  var kick = function () {
    if (pending) return;
    pending = true;
    requestAnimationFrame(function () { pending = false; if (scanPending) { scanPending = false; scanMasked(); } call('m'); if (anim > 0) kick(); });
  };
  var isField = function (el) { var t = el && el.nodeType === 1 ? String(el.localName || '').toLowerCase() : ''; return t === 'input' || t === 'textarea' || t === 'select'; };
  var labelWords = function (el) {
    var parts = [];
    try {
      var labels = el.labels || [];
      for (var i = 0; i < labels.length && i < 8; i++) parts.push(String(labels[i].textContent || '').slice(0, 200));
      var by = String(el.getAttribute('aria-labelledby') || '').split(/\\s+/);
      var scope = el.getRootNode ? el.getRootNode() : document;
      for (var j = 0; j < by.length && j < 8; j++) {
        if (!by[j]) continue;
        var named = scope.getElementById ? scope.getElementById(by[j]) : document.getElementById(by[j]);
        if (named) parts.push(String(named.textContent || '').slice(0, 200));
      }
      parts.push(String(el.getAttribute('title') || ''));
    } catch (_) {}
    return parts.join(' ');
  };
  var isPayment = function (el) {
    if (!isField(el)) return false;
    if (PAY_TOKENS.test(String(el.getAttribute('autocomplete') || ''))) return true;
    var words = ['name', 'id', 'placeholder', 'aria-label', 'data-stripe', 'data-card'].map(function (k) { return el.getAttribute(k) || ''; }).join(' ');
    return PAY_WORDS.test(words) || PAY_WORDS.test(labelWords(el));
  };
  var paid = false;
  // FIELDS MASKED BY CSS ALONE (-webkit-text-security: disc|circle|square, the bank PIN pattern): when that stops,
  // the Mac must still mask them, so the element goes to the world store and the Mac makes it sticky (layout-scrub.ts).
  var cssMasked = new WeakSet();
  var scanPending = false;
  var scanMasked = function () {
    var lists = [document].concat(roots || []);
    var seen = 0;
    for (var l = 0; l < lists.length; l++) {
      var all = lists[l].querySelectorAll ? lists[l].querySelectorAll('input, textarea') : [];
      for (var i = 0; i < all.length && seen < 4000; i++, seen++) {
        var el = all[i];
        var now = false;
        try { var v = getComputedStyle(el).webkitTextSecurity; now = !!v && v !== 'none'; } catch (_) {}
        if (cssMasked.has(el) && !now) { turned.push(el); call('s'); }
        if (now) cssMasked.add(el);
      }
    }
  };
  var checkPayment = function (node) {
    if (paid || !node || node.nodeType !== 1) return;
    if (isPayment(node)) { paid = true; call('p'); return; }
    var inner = node.querySelectorAll ? node.querySelectorAll('input, textarea, select') : [];
    for (var i = 0; i < inner.length && i < 4000; i++) if (isPayment(inner[i])) { paid = true; call('p'); return; }
  };
  var wasSecret = function (name, old) {
    if (name === 'type') return String(old || '').toLowerCase() === 'password';
    if (name === 'autocomplete') return SECRET.test(String(old || ''));
    return false;
  };
  var observer = new MutationObserver(function (records) {
    for (var r = 0; r < records.length; r++) {
      var rec = records[r];
      if (rec.type === 'attributes' && isField(rec.target)) {
        if (wasSecret(rec.attributeName, rec.oldValue)) { turned.push(rec.target); call('s'); }
        scanPending = true;
        checkPayment(rec.target);
      }
      if (rec.type === 'attributes' && String(rec.attributeName) === 'for') checkPayment(rec.target.control || null);
      var added = rec.addedNodes || [];
      for (var a = 0; a < added.length; a++) checkPayment(added[a]);
    }
    kick();
  });
  var watchOptions = { subtree: true, childList: true, characterData: true, attributes: true, attributeOldValue: true };
  observer.observe(document, watchOptions);
  // Open shadow roots: their changes are not reported to an observer on the document.
  var roots = [];
  var findRoots = function (from) {
    var all = from.querySelectorAll ? from.querySelectorAll('*') : [];
    for (var i = 0; i < all.length && i < 50000; i++) {
      var sr = all[i].shadowRoot;
      if (sr && roots.indexOf(sr) < 0) { roots.push(sr); observer.observe(sr, watchOptions); findRoots(sr); }
    }
  };
  findRoots(document);
  // A CSS-masked field from the start is known before any change (and its masking may be removed later).
  scanMasked();
  var inputs = document.querySelectorAll('input, textarea, select');
  for (var k = 0; k < inputs.length && k < 4000; k++) checkPayment(inputs[k]);
  ['input', 'change', 'scroll', 'load', 'error', 'pointerup', 'click', 'resize', 'DOMContentLoaded', 'animationiteration'].forEach(function (t) {
    addEventListener(t, kick, { capture: true, passive: true });
  });
  addEventListener('load', function () { findRoots(document); }, true);
  var up = function () { anim++; kick(); };
  var down = function () { anim = Math.max(0, anim - 1); kick(); };
  addEventListener('transitionrun', up, true);
  addEventListener('animationstart', up, true);
  ['transitionend', 'transitioncancel', 'animationend', 'animationcancel'].forEach(function (t) { addEventListener(t, down, true); });
  var editable = function (el) {
    return !!el && (el.isContentEditable || el.localName === 'textarea' ||
      (el.localName === 'input' && !/^(checkbox|radio|button|submit|reset|range|color|file|image|hidden)$/i.test(el.type)));
  };
  addEventListener('focusin', function (e) { call(editable(e.target) ? 'f1' : 'f0'); }, true);
  addEventListener('focusout', function () { call('f0'); }, true);
  kick();
})()`
}
