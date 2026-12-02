import { REPLICA_MUTATION_MAX, REPLICA_SNAPSHOT_MAX } from '../../shared/replica-wire'
import { sensitiveSource } from './sensitive-script'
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
 *   {k:'over'}                   an event too big for the wire, or one that could
 *                                not be made safe: a snapshot over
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
  // Every input value goes through the page's own mask (sensitive-script.ts · maskInput), which decides
  // per element; the Mac masks again (replica-sanitize.ts). Listed, not maskAllInputs: rrweb's "all" leaves
  // out hidden fields, whose values would cross to the Mac raw.
  maskAllInputs: false,
  maskInputOptions: {
    color: true,
    date: true,
    'datetime-local': true,
    email: true,
    month: true,
    number: true,
    range: true,
    search: true,
    tel: true,
    text: true,
    time: true,
    url: true,
    week: true,
    textarea: true,
    select: true,
    password: true,
    hidden: true
  },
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
${sensitiveSource()}
  // What this page knows is secret, before rrweb's first snapshot reads a single value.
  scanSensitive();
  // maskAllInputs makes rrweb drop every option's \`selected\`; an ordinary select's choice is put back
  // from the live element (a sensitive select's never is). Nodes of a snapshot or of added nodes, with a stack.
  var restoreChoices = function (e) {
    var roots = e.type === 2 && e.data ? [e.data.node] : e.type === 3 && e.data && e.data.source === 0 && e.data.adds ? e.data.adds.map(function (add) { return add && add.node; }) : [];
    var stack = roots.slice();
    while (stack.length > 0) {
      var node = stack.pop();
      if (!node || typeof node !== 'object') continue;
      if (node.tagName === 'option' && typeof node.id === 'number' && node.attributes) {
        var el = rrweb.record.mirror.getNode(node.id);
        var owner = el && el.closest ? el.closest('select') : null;
        if (el && el.selected && !(owner && sensitive(owner))) node.attributes.selected = true;
      }
      if (node.childNodes) for (var i = 0; i < node.childNodes.length; i++) stack.push(node.childNodes[i]);
    }
  };
  // THE VERIFY GATE (review 2026-12-02): no event leaves before the Mac has looked at the whole document through
  // CDP, closed shadow roots of every depth included (closed-roots.ts). Events are held, a check is asked for with
  // no content, and only those held before it was asked are released; a closed root drops them and seals the page.
  // No answer, nothing is ever sent; a backlog past the bound seals.
  var held = [];
  var heldBytes = 0;
  var asked = 0;
  var askedUpTo = 0;
  var nextCheck = 0;
  // The elements removed since the last check, kept for the check that covers them (the Mac fetches them by reference).
  var checkRemoved = {};
  var askCheck = function () {
    nextCheck += 1;
    asked = nextCheck;
    askedUpTo = held.length;
    checkRemoved[asked] = takeRemoved();
    post(JSON.stringify({ k: 'verify', t: asked, frames: takeFrameReports() }));
  };
  var removedFor = function (token) { return checkRemoved[token] || []; };
  // Every over names its document: held behind it, its hello may not have reached the Mac yet (replica-session.ts).
  var sayOver = function () { post(JSON.stringify({ k: 'over', doc: String(performance.timeOrigin) })); };
  var dropHeld = function () { held = []; heldBytes = 0; sayOver(); };
  var gate = function (text) {
    if (overflowed()) return dropHeld();
    held.push(text);
    heldBytes += text.length;
    if (heldBytes > SNAPSHOT_MAX * 2) { STORE.over = true; return dropHeld(); }
    if (asked === 0) askCheck();
  };
  var release = function (token, sealed) {
    if (token !== asked) return false;
    delete checkRemoved[token];
    var batch = held.slice(0, askedUpTo);
    held = held.slice(askedUpTo);
    heldBytes = 0;
    for (var h = 0; h < held.length; h++) heldBytes += held[h].length;
    asked = 0;
    if (sealed === 1 || sealed === true) STORE.over = true;
    if (overflowed()) { dropHeld(); return true; }
    for (var i = 0; i < batch.length; i++) post(batch[i]);
    if (held.length > 0) askCheck();
    return true;
  };
  var emit = function (e) {
    try {
      scanSensitive();
      if (e.type === 4 && e.data) {
        e.data.width = layoutWidth();
        e.data.height = window.innerHeight;
        e.data.href = '';
        // Who speaks (replica-session.ts · identify): this document (the same in every world of it), this recorder, and the store.
        // A sealed document still says hello (no title, nothing of the page: who it is only), so the session leaves
        // the last page's copy and shows the picture for this one; then only over follows.
        if (overflowed()) post(JSON.stringify({ k: 'hello', title: '', vw: layoutWidth(), vh: window.innerHeight, doc: String(performance.timeOrigin), rec: REC, store: STORE_STATE }));
        else gate(JSON.stringify({ k: 'hello', title: scrubText(String(document.title || '').slice(0, 512)), vw: layoutWidth(), vh: window.innerHeight, doc: String(performance.timeOrigin), rec: REC, store: STORE_STATE }));
      }
      // A payment field anywhere in this event (a shadow root's, a change made this turn): the document is picture-only.
      if (eventPayment(e)) markPayment();
      // Payment fields, or more secret fields than the page can keep apart: nothing of this document is sent (the picture).
      if (overflowed()) { sayOver(); return; }
      if (e.type === 3 && e.data && e.data.source === 4) e.data.width = layoutWidth();
      restoreChoices(e);
      // Every sensitive field's own value masked by element, then no string leaves with a secret in it (sensitive-script.ts).
      maskByElement(e);
      scrubEvent(e);
      if (overflowed()) { sayOver(); return; }
      var text = JSON.stringify({ k: 'ev', e: e });
      if (text.length > (e.type === 2 ? SNAPSHOT_MAX : MUTATION_MAX)) { sayOver(); return; }
      gate(text);
    } catch (_) {
      // What cannot be made safe is not sent: the Mac shows the picture.
      sayOver();
    }
  };
  var options = ${JSON.stringify(REPLICA_RECORD_OPTIONS)};
  options.emit = emit;
  options.maskInputFn = maskInput;
  // NOT STARTED HERE: the Mac first looks through CDP for closed shadow roots, which nothing in the page can
  // see into, and answers with begin (sealed: the document is picture-only). Until then nothing is recorded.
  var stop = null;
  var begun = false;
  var beginRecording = function (sealed) {
    if (sealed === 1 || sealed === true) STORE.over = true;
    if (begun) return true;
    begun = true;
    recordingBegun = true;
    stop = rrweb.record(options);
    // rrweb's own hidden iframes (made above, and within this task) are not the page's.
    markRecorderFrames();
    setTimeout(function () { recordingBegun = false }, 0);
    return true;
  };
  var seal = function () { STORE.over = true; return true; };
  var sayReady = function () { post(JSON.stringify({ k: 'ready', doc: String(performance.timeOrigin), rec: REC })); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', sayReady, { once: true });
  else sayReady();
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
    checkpoint: function () { if (begun) rrweb.record.takeFullSnapshot(true); },
    begin: function (sealed) { return beginRecording(sealed); },
    seal: function () { return seal(); },
    release: function (token, sealed) { return release(token, sealed); },
    removedFor: function (token) { return removedFor(token); },
    stop: function () { if (stop) stop(); stop = null; paymentWatch.disconnect(); delete globalThis.${REPLICA_CONTROL}; }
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

/**
 * The elements the page removed in the batches one check covers, as a REMOTE OBJECT (an array of nodes), for the
 * tap to describe through CDP (replica-tap.ts · the verify gate). Never by value: a node is not data.
 */
export const REMOVED_FUNCTION = `function (token) {
  var control = globalThis.${REPLICA_CONTROL};
  return control && typeof control.removedFor === 'function' ? control.removedFor(token) : [];
}`

export const CHECKPOINT_EXPRESSION =`globalThis.${REPLICA_CONTROL} && globalThis.${REPLICA_CONTROL}.checkpoint()`
export const STOP_EXPRESSION = `globalThis.${REPLICA_CONTROL} && globalThis.${REPLICA_CONTROL}.stop()`
