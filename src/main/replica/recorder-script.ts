import { REPLICA_MUTATION_MAX, REPLICA_SNAPSHOT_MAX } from '../../shared/replica-wire'
import { intentControlsSource, REPLICA_CONTROLS } from './intent-script'
import { RRWEB_SOURCE } from './rrweb.vendor'
import { tileControlsSource } from './tile-script'

export { REPLICA_CONTROLS, type ReplicaControlName } from './intent-script'
export { ROI_SELECTOR } from './tile-script'

/**
 * THE RECORDER A CARD'S CHROME RUNS FOR A PAGE REPLICA (design: docs/browser-native-view-design-2026-11-30.html).
 *
 * rrweb (vendored, rrweb.vendor.ts) records the top document: a full snapshot,
 * then its changes. It runs in an ISOLATED WORLD of the card's page
 * (replica-tap.ts), not the page's own: the page's scripts cannot see rrweb,
 * call the binding, or undo its hooks, and nothing on `window` tells a site it
 * is being recorded. The price, measured in the spike: rrweb's hooks on
 * CSSStyleSheet.insertRule and on input value setters are its world's, so a
 * stylesheet a page script grows after the snapshot, or a value a page script
 * writes without an input event, is not seen until the next checkpoint.
 *
 * What the recorder says, one JSON message per binding call:
 *
 *   {k:'hello', title, vw, vh}   before every Meta (each full snapshot: a new
 *                                gen on the Mac). vw is the LAYOUT viewport,
 *                                document.documentElement.clientWidth: on a
 *                                page wider than the screen innerWidth is the
 *                                widened width, and a replica laid out at it
 *                                was shifted 240 px (spike fix 1).
 *   {k:'ev', e}                  an rrweb event, Meta's width and every
 *                                viewport resize rewritten to the layout width
 *                                too, and Meta's href emptied (no URL leaves
 *                                for nothing).
 *   {k:'over'}                   an event too big for the wire: a snapshot over
 *                                REPLICA_SNAPSHOT_MAX or a change over
 *                                REPLICA_MUTATION_MAX. Never sent, only named.
 *
 * Masks are NOT applied here. Every event is sanitized on the Mac, in Node,
 * where it arrives (replica-session.ts): the sanitizer is shared, tested code
 * the page's process cannot reach, it needs the recorded tree to know which
 * id is a password field and the Mac rebuilds that from the same stream it
 * sends, and a recorder that forgets to mask cannot leak through a Mac that
 * does not. rrweb's own password mask stays on underneath as a second line.
 */

export const REPLICA_WORLD = 'cookrew-replica'
export const REPLICA_BINDING = '__cookrewReplica'
/** The recorder's handle in its world: scroll, checkpoint, stop, and the intents' controls (intent-script.ts). */
export const REPLICA_CONTROL = '__cookrewReplicaControl'

/**
 * rrweb's record options, as data. The page's own video, canvas and plugin
 * content are blocked: rrweb keeps each as a placeholder of the same size, a
 * tile or the picture fills it later (design section 4).
 */
export const REPLICA_RECORD_OPTIONS = {
  recordCanvas: false,
  // Stylesheets go as text: the phone never fetches one from the site.
  inlineStylesheet: true,
  inlineImages: false,
  // Our masks apply (replica-sanitize.ts); rrweb's password mask stays as a floor.
  maskAllInputs: false,
  maskInputOptions: { password: true },
  slimDOMOptions: 'all',
  collectFonts: false,
  recordCrossOriginIframes: false,
  recordAfter: 'DOMContentLoaded',
  blockSelector: 'video, canvas, embed, object',
  // The phone does not draw the Mac's pointer.
  sampling: { mousemove: false, mouseInteraction: false, input: 'last' }
} as const

/** The script, evaluated in every new top document's replica world and in the one already loaded. Idempotent. */
export function recorderScript(): string {
  return `(function () {
  if (window.top !== window) return;
  if (globalThis.${REPLICA_CONTROL}) return;
  var SNAPSHOT_MAX = ${REPLICA_SNAPSHOT_MAX};
  var MUTATION_MAX = ${REPLICA_MUTATION_MAX};
  var rrweb = (function () { var define, module, exports;
${RRWEB_SOURCE}
  ; return this.rrweb || globalThis.rrweb; }).call(globalThis);
  var post = function (message) {
    try { if (typeof globalThis.${REPLICA_BINDING} === 'function') globalThis.${REPLICA_BINDING}(message); } catch (_) {}
  };
  var layoutWidth = function () { return document.documentElement ? document.documentElement.clientWidth : window.innerWidth; };
  var emit = function (e) {
    if (e.type === 4 && e.data) {
      e.data.width = layoutWidth();
      e.data.height = window.innerHeight;
      e.data.href = '';
      post(JSON.stringify({ k: 'hello', title: String(document.title || '').slice(0, 512), vw: layoutWidth(), vh: window.innerHeight }));
    }
    if (e.type === 3 && e.data && e.data.source === 4) e.data.width = layoutWidth();
    var text = JSON.stringify({ k: 'ev', e: e });
    if (text.length > (e.type === 2 ? SNAPSHOT_MAX : MUTATION_MAX)) { post('{"k":"over"}'); return; }
    post(text);
  };
  var options = ${JSON.stringify(REPLICA_RECORD_OPTIONS)};
  options.emit = emit;
  var stop = rrweb.record(options);
  var scrollOf = function (id) {
    if (id === 0) return null;
    var node = rrweb.record.mirror.getNode(id);
    if (!node || node.nodeType === 9) return null;
    return node.nodeType === 1 ? node : undefined;
  };
  var clamp = function (value, max) { return Math.min(Math.max(0, value), Math.max(0, max)); };
${intentControlsSource()}
${tileControlsSource()}
  Object.defineProperty(globalThis, '${REPLICA_CONTROL}', { configurable: true, value: Object.assign(intentControls, tileControls, {
    scroll: function (id, x, y) {
      var node = scrollOf(id);
      if (node === undefined) return null;
      if (node === null) {
        var page = document.scrollingElement || document.documentElement;
        var px = clamp(x, page.scrollWidth - page.clientWidth), py = clamp(y, page.scrollHeight - page.clientHeight);
        window.scrollTo({ left: px, top: py, behavior: 'instant' });
        return [px, py];
      }
      var nx = clamp(x, node.scrollWidth - node.clientWidth), ny = clamp(y, node.scrollHeight - node.clientHeight);
      node.scrollTo({ left: nx, top: ny, behavior: 'instant' });
      return [nx, ny];
    },
    checkpoint: function () { rrweb.record.takeFullSnapshot(true); },
    stop: function () { if (stop) stop(); stop = null; delete globalThis.${REPLICA_CONTROL}; }
  }) });
})();`
}

/**
 * The one function a control call runs (replica-tap.ts · control): the
 * recorder's control by name, from REPLICA_CONTROLS only, with the call's
 * arguments. Any other name (`stop`, `scroll`, `constructor`) answers null.
 */
export const CONTROL_FUNCTION = `function (name, a, b, c, d, e) {
  var allowed = ${JSON.stringify(REPLICA_CONTROLS)};
  var control = globalThis.${REPLICA_CONTROL};
  if (!control || allowed.indexOf(name) < 0 || typeof control[name] !== 'function') return null;
  return control[name](a, b, c, d, e);
}`

const whole = (value: number, name: string): number => {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) throw new Error(`${name} must be a whole number`)
  return value
}

/** The recorder's scroll as a fixed call: three whole numbers, never anything a phone wrote as text. */
export function scrollExpression(id: number, x: number, y: number): string {
  return `globalThis.${REPLICA_CONTROL} && globalThis.${REPLICA_CONTROL}.scroll(${whole(id, 'id')}, ${whole(x, 'x')}, ${whole(y, 'y')})`
}

export const CHECKPOINT_EXPRESSION = `globalThis.${REPLICA_CONTROL} && globalThis.${REPLICA_CONTROL}.checkpoint()`
export const STOP_EXPRESSION = `globalThis.${REPLICA_CONTROL} && globalThis.${REPLICA_CONTROL}.stop()`
