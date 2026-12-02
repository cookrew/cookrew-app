import { PAYMENT_AUTOCOMPLETE, PAYMENT_HINT, SECRET_AUTOCOMPLETE } from '../../shared/replica-sanitize'

/**
 * WHAT IS SECRET ON THIS PAGE, KEPT AND MASKED IN THE PAGE ITSELF (security
 * audit 2026-12-02). Part of the recorder script (recorder-script.ts), in its
 * isolated world, so no page script can read or change any of it.
 *
 * The isolated world lives exactly as long as its document: a recorder put back
 * in (a viewer reconnecting, the card going to another tab and back, the page
 * coming back from the back/forward cache) finds the same world, measured in
 * real Chrome, and so this STORE (on the world's global, never on the DOM). A
 * new document is a new world and a new store. The store says whether it was
 * there before this recorder (`kept`) or made by it (`new`): the Mac believes a
 * recorder only when the page could not have forgotten (replica-session.ts).
 *
 * A field is SENSITIVE when it is secret now (password, hidden, a secret
 * autocomplete token), was ever secret in this document (kept by element), has a
 * key (tag + name or HTML id) of one that was, or is a text field holding a value
 * a visible secret held (a short PIN re-rendered as a new text input).
 *
 *   ITS OWN VALUE is masked by element, before anything crosses to the Mac: by
 *   rrweb's hook as it is recorded, and again in every event (snapshot
 *   attributes, attribute changes, typing, a textarea's text) by maskByElement.
 *
 *   ECHOES of a VISIBLE secret (not a hidden field: its "false" or its token is
 *   not a password shown to a person, and must not blank the page's own words)
 *   are scrubbed from every string of every event. Each visible secret field
 *   keeps its own short history (REPLICA_FIELD_HISTORY values), so other fields
 *   can never push a password out; an echo is also matched by any prefix of 4+
 *   characters of a value, so one lagging behind the typing is caught too.
 *
 *   CAPACITY: at most REPLICA_SECRET_FIELDS visible secret fields (re-renders
 *   of one field, by key or value, are one). Past that the page cannot keep them
 *   apart, and the document fails closed: every event is `over` (the picture),
 *   for this recorder and every later one in the document. So does a field
 *   whose history would forget a value of 4+ characters that is not a prefix of
 *   its newest one (an echo of it could no longer be caught).
 *
 * PAYMENT FIELDS MAKE THE DOCUMENT PICTURE-ONLY (review 2026-12-02: a card
 * echoed formatted, a 3-digit CVC, cannot be caught by any value search). A
 * payment field is a `cc-*` autocomplete token, or a name, id, placeholder or
 * label that says card number, CVC/CVV/CSC or card expiry. Found three ways,
 * each BEFORE an event is handed over: the document's fields (scanSensitive),
 * the event itself (its nodes, attribute changes and typing target, so a field
 * in an open shadow root or changed in the same turn is seen), and a mutation
 * observer made before rrweb's, which runs first in every batch and so sees a
 * field added and taken away again before rrweb emits. From then on the
 * document's every event is `over`, for every recorder in it.
 */

export const REPLICA_STORE = '__cookrewReplicaSensitive'
/** Values shorter than this are masked in their own field only, never searched for in other text. */
export const REPLICA_SCRUB_MIN = 4
/** Visible secret fields one document may have before it fails closed. */
export const REPLICA_SECRET_FIELDS = 32
/** Values kept per field (the newest), for echoes that lag behind; forgetting one that is not covered fails closed. */
export const REPLICA_FIELD_HISTORY = 16
/** Removed elements one check may inspect (closed-root-guard.ts); past it the document fails closed. */
export { REPLICA_CHECK_NODES_MAX } from './closed-root-guard'
import { REPLICA_CHECK_NODES_MAX } from './closed-root-guard'


/** The page source, inside the recorder's scope: defines sensitive, maskInput, scanSensitive, maskByElement, scrubEvent, scrubText, overflowed, REC, STORE_STATE. */
export function sensitiveSource(): string {
  return `
  var SECRET_TOKENS = new RegExp(${JSON.stringify(SECRET_AUTOCOMPLETE.source)}, 'i');
  var PAYMENT_TOKENS = new RegExp(${JSON.stringify(PAYMENT_AUTOCOMPLETE.source)}, 'i');
  var PAYMENT_WORDS = new RegExp(${JSON.stringify(PAYMENT_HINT.source)}, 'i');
  var STORE_STATE = globalThis.${REPLICA_STORE} ? 'kept' : 'new';
  if (!globalThis.${REPLICA_STORE}) {
    Object.defineProperty(globalThis, '${REPLICA_STORE}', { configurable: false, enumerable: false,
      value: { els: new WeakSet(), entryOf: new WeakMap(), entries: [], over: false, payment: false } });
  }
  var STORE = globalThis.${REPLICA_STORE};
  var REC = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12);
  var DOT = String.fromCharCode(0x2022);
  var fieldTag = function (el) {
    var tag = el && el.nodeType === 1 ? String(el.localName || '').toLowerCase() : '';
    return tag === 'input' || tag === 'textarea' || tag === 'select' ? tag : '';
  };
  var typeOf = function (el) { return String(el.getAttribute('type') || '').toLowerCase(); };
  var secretNow = function (el) {
    if (!fieldTag(el)) return false;
    var type = typeOf(el);
    return type === 'password' || type === 'hidden' || SECRET_TOKENS.test(el.getAttribute('autocomplete') || '');
  };
  /** A field a person sees and types in: its value may be echoed as a secret. Not hidden, not a select. */
  var visible = function (el) { return fieldTag(el) !== 'select' && typeOf(el) !== 'hidden'; };
  var keysOf = function (el) {
    var tag = fieldTag(el), out = [];
    if (!tag) return out;
    var name = el.getAttribute('name'), id = el.getAttribute('id');
    if (name) out.push(tag + '|name|' + name);
    if (id) out.push(tag + '|id|' + id);
    return out;
  };
  var usable = function (value) { return typeof value === 'string' && value !== '' && value.length <= 1024 && value.split(DOT).join('') !== ''; };
  var entryByKey = function (keys) {
    for (var i = 0; i < STORE.entries.length; i++) for (var j = 0; j < keys.length; j++) if (STORE.entries[i].keys.indexOf(keys[j]) >= 0) return STORE.entries[i];
    return null;
  };
  var entryByValue = function (value) {
    if (typeof value !== 'string' || value.length < ${REPLICA_SCRUB_MIN}) return null;
    for (var i = 0; i < STORE.entries.length; i++) if (STORE.entries[i].values.indexOf(value) >= 0) return STORE.entries[i];
    return null;
  };
  var noteIn = function (entry, value) {
    if (!entry || !usable(value)) return;
    var at = entry.values.indexOf(value);
    if (at >= 0) entry.values.splice(at, 1);
    entry.values.push(value);
    while (entry.values.length > ${REPLICA_FIELD_HISTORY}) {
      var gone = entry.values.shift();
      // Forgotten and not a prefix of the newest (which the prefix match still catches): an echo of it would go out.
      if (gone.length >= ${REPLICA_SCRUB_MIN} && value.indexOf(gone) !== 0) STORE.over = true;
    }
  };
  // A payment field, live or as rrweb serialized it (tag + attributes): the document is then picture-only.
  var paymentBy = function (tag, get) {
    if (tag !== 'input' && tag !== 'textarea' && tag !== 'select') return false;
    if (PAYMENT_TOKENS.test(String(get('autocomplete') || ''))) return true;
    var words = [get('name'), get('id'), get('placeholder'), get('aria-label'), get('data-stripe'), get('data-card')].join(' ');
    return PAYMENT_WORDS.test(words);
  };
  // What a person reads as the field's name: its <label>s (for= and wrapping), what aria-labelledby points at, its title.
  var labelText = function (el) {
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
    } catch (_) {
      // A field whose labels cannot be read is judged by its attributes alone.
    }
    return parts.join(' ');
  };
  var isPayment = function (el) {
    if (!fieldTag(el)) return false;
    return paymentBy(fieldTag(el), function (name) { return el.getAttribute(name); }) || PAYMENT_WORDS.test(labelText(el));
  };
  // Open shadow roots found so far (the document's fields are queried each time; theirs are too).
  var openRoots = [];
  var findOpenRoots = function (from) {
    var all = from.querySelectorAll ? from.querySelectorAll('*') : [];
    if (all.length > 50000) { STORE.over = true; return; }
    for (var i = 0; i < all.length; i++) {
      var shadow = all[i].shadowRoot;
      if (shadow && openRoots.indexOf(shadow) < 0) {
        openRoots.push(shadow);
        // Removals inside an open root are not reported to an observer on the document: watch the root too.
        if (typeof paymentWatch !== 'undefined') paymentWatch.observe(shadow, WATCH_OPTIONS);
        findOpenRoots(shadow);
      }
    }
  };
  var WATCH_OPTIONS = { subtree: true, childList: true, attributes: true, attributeFilter: ['autocomplete', 'name', 'id', 'placeholder', 'aria-label', 'aria-labelledby', 'title', 'for', 'data-stripe', 'data-card', 'type', 'src'] };
  var allFields = function () {
    var out = Array.prototype.slice.call(document.querySelectorAll('input, textarea, select'));
    for (var i = 0; i < openRoots.length; i++) out = out.concat(Array.prototype.slice.call(openRoots[i].querySelectorAll('input, textarea, select')));
    return out;
  };
  var nodePayment = function (node) {
    var attributes = node && node.attributes;
    return !!attributes && paymentBy(String(node.tagName || '').toLowerCase(), function (name) { return attributes[name]; });
  };
  var markPayment = function () { STORE.payment = true; };
  // Every element removed since the last check, kept by reference (replica-tap.ts inspects them through CDP after
  // removal: a closed shadow root attached, echoed from and removed in one task is still on the removed node).
  var batchRemoved = [];
  // Frames the page itself put in since the last check, reported to the Mac with the verify message (replica-tap.ts
  // judges them by origin; closed-root-guard.ts · framesProven). A frame that is cross-origin, unsandboxed, with no
  // srcdoc and with no readable location is harmless; anything else seals before the held batch is released.
  var frameReports = [];
  var frameSeq = 0;
  // rrweb's own hidden, no-src iframes (it makes them in beginRecording · onSerialize): the recorder's
  // instrumentation, not the page's. Marked at start, and never reported as a frame of the page.
  var recorderFrames = new WeakSet();
  // The task beginRecording runs in: rrweb makes its hidden iframes there, sometimes a microtask after record().
  var recordingBegun = false;
  var markRecorderFrames = function () {
    var all = document.querySelectorAll('iframe');
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      if (!el.hasAttribute('src') && !el.hasAttribute('srcdoc') && String(el.getAttribute('style') || '').indexOf('display') >= 0) recorderFrames.add(el);
    }
  };
  var resolveFrameSrc = function (value) {
    try { return new URL(value || 'about:blank', location.href).href } catch (_) { return null }
  };
  var reportFrame = function (el) {
    if (recorderFrames.has(el)) return;
    // Same task as beginRecording, hidden and with no document of its own: rrweb's own, not the page's.
    if (recordingBegun && !el.hasAttribute('src') && !el.hasAttribute('srcdoc') && String(el.getAttribute('style') || '').indexOf('display') >= 0) return;
    var src = el.getAttribute('src');
    var token = 'f' + (++frameSeq);
    frameReports.push({ token: token, src: resolveFrameSrc(src), srcdoc: el.hasAttribute('srcdoc'), sandbox: el.getAttribute('sandbox') });
    // At load: a location the page can read is same-origin; a src changed since then is judged as it is now.
    el.addEventListener('load', function () {
      try {
        el.contentWindow.location.href;
        frameReports.push({ token: token, src: null, readable: true });
      } catch (_) {
        var now = el.getAttribute('src');
        if (now !== src) frameReports.push({ token: token, src: resolveFrameSrc(now) });
      }
    });
  };
  var takeFrameReports = function () { var out = frameReports; frameReports = []; return out };
  var takeRemoved = function () { var out = batchRemoved; batchRemoved = []; return out; };
  // Runs before rrweb's own observer in every batch (made first): a field added, changed or added-then-removed is seen.
  var paymentWatch = new MutationObserver(function (records) {
    for (var r = 0; r < records.length; r++) {
      var gone = records[r].removedNodes;
      for (var g = 0; gone && g < gone.length; g++) if (gone[g] && gone[g].nodeType === 1) batchRemoved.push(gone[g]);
      // Every frame element the page put in: itself, or anywhere under an inserted subtree.
      if (records[r].type === 'attributes' && records[r].target && String(records[r].target.localName || '').toLowerCase() === 'iframe') {
        frameReports.push({ token: 'a' + (++frameSeq), src: resolveFrameSrc(records[r].target.getAttribute('src')), srcdoc: records[r].target.hasAttribute('srcdoc'), sandbox: records[r].target.getAttribute('sandbox') });
      }
      var addedList = records[r].addedNodes;
      for (var a = 0; addedList && a < addedList.length; a++) {
        var addedNode = addedList[a];
        if (!addedNode || addedNode.nodeType !== 1) continue;
        if (String(addedNode.localName || '').toLowerCase() === 'iframe') reportFrame(addedNode);
        var insideFrames = addedNode.querySelectorAll ? addedNode.querySelectorAll('iframe') : [];
        for (var f = 0; f < insideFrames.length; f++) reportFrame(insideFrames[f]);
      }
    }
    // More removals in one check than can be inspected: fail closed.
    if (batchRemoved.length > ${REPLICA_CHECK_NODES_MAX}) { STORE.over = true; batchRemoved = []; }
    for (var i = 0; i < records.length && !STORE.payment; i++) {
      var record = records[i];
      if (record.type === 'attributes' && isPayment(record.target)) markPayment();
      for (var j = 0; record.addedNodes && j < record.addedNodes.length && !STORE.payment; j++) {
        var added = record.addedNodes[j];
        if (!added || added.nodeType !== 1) continue;
        if (isPayment(added)) markPayment();
        if (added.shadowRoot && openRoots.indexOf(added.shadowRoot) < 0) { openRoots.push(added.shadowRoot); findOpenRoots(added.shadowRoot); }
        findOpenRoots(added);
        var inner = added.querySelectorAll ? added.querySelectorAll('input, textarea, select') : [];
        for (var k = 0; k < inner.length && !STORE.payment; k++) if (isPayment(inner[k])) markPayment();
      }
    }
  });
  paymentWatch.observe(document, WATCH_OPTIONS);
  findOpenRoots(document);
  /** The visible secret field's entry (one per field, re-renders included); past capacity, the document fails closed. */
  var entryFor = function (el) {
    var entry = STORE.entryOf.get(el) || entryByKey(keysOf(el)) || entryByValue(el.value);
    if (!entry) {
      if (STORE.entries.length >= ${REPLICA_SECRET_FIELDS}) { STORE.over = true; return null; }
      entry = { keys: [], values: [], els: [] };
      STORE.entries.push(entry);
    }
    if (STORE.entryOf.get(el) !== entry) {
      STORE.entryOf.set(el, entry);
      entry.els.push(el);
      if (entry.els.length > 4) entry.els.splice(0, entry.els.length - 4);
    }
    var keys = keysOf(el);
    for (var i = 0; i < keys.length; i++) if (entry.keys.indexOf(keys[i]) < 0) entry.keys.push(keys[i]);
    return entry;
  };
  var remember = function (el) {
    STORE.els.add(el);
    // A hidden field is masked in itself but holds no echo-able secret: it never takes a place among the visible ones.
    if (visible(el)) noteIn(entryFor(el), el.value);
  };
  var sensitive = function (el) {
    if (!fieldTag(el)) return false;
    var hit = STORE.els.has(el) || secretNow(el) || entryByKey(keysOf(el)) !== null;
    if (!hit && visible(el)) hit = entryByValue(el.value) !== null;
    if (hit) remember(el);
    return hit;
  };
  var maskedValue = function (el, value) {
    return fieldTag(el) === 'select' || typeOf(el) === 'hidden' ? '' : DOT.repeat(String(value == null ? '' : value).length);
  };
  // rrweb's hook: called for every input value it records, with its element.
  var maskInput = function (text, el) {
    if (!sensitive(el)) return text;
    if (visible(el)) noteIn(STORE.entryOf.get(el), text);
    return maskedValue(el, text);
  };
  // Before each event: fields that turned secret, and the values the known ones hold now.
  var scanSensitive = function () {
    var found = allFields();
    // More fields than can be looked at: fail closed.
    if (found.length > 4000) STORE.over = true;
    for (var i = 0; i < found.length && i < 4000; i++) {
      if (isPayment(found[i])) markPayment();
      if (secretNow(found[i])) remember(found[i]);
    }
    for (var j = 0; j < STORE.entries.length; j++) {
      var entry = STORE.entries[j];
      for (var k = 0; k < entry.els.length; k++) if (visible(entry.els[k])) noteIn(entry, entry.els[k].value);
    }
  };
  var overflowed = function () { return STORE.over === true || STORE.payment === true; };
  // The event itself: a payment field among its nodes (a shadow root's too), its attribute changes, or what was typed in.
  var eventPayment = function (e) {
    var data = e && e.data;
    if (!data) return false;
    var roots = e.type === 2 ? [data.node] : e.type === 3 && data.source === 0 && data.adds ? data.adds.map(function (add) { return add && add.node; }) : [];
    var stack = roots.slice();
    while (stack.length > 0) {
      var node = stack.pop();
      if (!node || typeof node !== 'object') continue;
      if (nodePayment(node)) return true;
      if (node.childNodes) for (var i = 0; i < node.childNodes.length; i++) stack.push(node.childNodes[i]);
    }
    if (e.type === 3 && data.source === 0 && data.attributes) {
      for (var j = 0; j < data.attributes.length; j++) {
        var change = data.attributes[j];
        var el = change ? elementOf(change.id) : null;
        if (el && isPayment(el)) return true;
        if (change && change.attributes && change.attributes.autocomplete && PAYMENT_TOKENS.test(String(change.attributes.autocomplete))) return true;
      }
    }
    if (e.type === 3 && data.source === 5) {
      var typed = elementOf(data.id);
      if (typed && isPayment(typed)) return true;
    }
    return false;
  };
  // A field of the event, by its recorded id: masked by what the page knows, whatever rrweb did.
  var elementOf = function (id) { return typeof id === 'number' ? rrweb.record.mirror.getNode(id) : null; };
  var maskNode = function (node) {
    if (!node || typeof node !== 'object' || !node.attributes) return;
    var el = elementOf(node.id);
    if (!el || !fieldTag(el) || !sensitive(el)) return;
    if ('value' in node.attributes) node.attributes.value = maskedValue(el, node.attributes.value);
    if (fieldTag(el) === 'textarea' && node.childNodes) {
      for (var i = 0; i < node.childNodes.length; i++) {
        var child = node.childNodes[i];
        if (child && typeof child.textContent === 'string') child.textContent = maskedValue(el, child.textContent);
      }
    }
  };
  var maskByElement = function (e) {
    var data = e && e.data;
    if (!data) return;
    var roots = e.type === 2 ? [data.node] : e.type === 3 && data.source === 0 && data.adds ? data.adds.map(function (add) { return add && add.node; }) : [];
    var stack = roots.slice();
    while (stack.length > 0) {
      var node = stack.pop();
      if (!node || typeof node !== 'object') continue;
      maskNode(node);
      if (node.childNodes) for (var i = 0; i < node.childNodes.length; i++) stack.push(node.childNodes[i]);
    }
    if (e.type === 3 && data.source === 0 && data.attributes) {
      for (var j = 0; j < data.attributes.length; j++) {
        var change = data.attributes[j];
        var el = change ? elementOf(change.id) : null;
        if (el && fieldTag(el) && sensitive(el) && change.attributes && 'value' in change.attributes) change.attributes.value = maskedValue(el, change.attributes.value);
      }
    }
    if (e.type === 3 && data.source === 5) {
      var typed = elementOf(data.id);
      if (typed && fieldTag(typed) && sensitive(typed)) data.text = maskedValue(typed, data.text);
    }
  };
  // One value out of a text, and any 4+ letter prefix of it (an echo a few letters behind the typing).
  var scrubValue = function (text, value) {
    if (value.length < ${REPLICA_SCRUB_MIN}) return text;
    var head = value.slice(0, ${REPLICA_SCRUB_MIN});
    var out = '', from = 0, at = text.indexOf(head);
    while (at >= 0) {
      var len = ${REPLICA_SCRUB_MIN};
      while (at + len < text.length && len < value.length && text.charAt(at + len) === value.charAt(len)) len++;
      out += text.slice(from, at) + DOT.repeat(len);
      from = at + len;
      at = text.indexOf(head, from);
    }
    return out + text.slice(from);
  };
  var scrubText = function (text) {
    if (typeof text !== 'string' || text.length < ${REPLICA_SCRUB_MIN}) return text;
    var out = text;
    for (var i = 0; i < STORE.entries.length; i++) {
      var values = STORE.entries[i].values;
      for (var j = values.length - 1; j >= 0; j--) out = scrubValue(out, values[j]);
    }
    return out;
  };
  // Every string of an event, in place, with a stack of its own (an event can nest as deep as the page).
  var scrubEvent = function (event) {
    if (STORE.entries.length === 0) return;
    var stack = [event];
    while (stack.length > 0) {
      var one = stack.pop();
      if (one === null || typeof one !== 'object') continue;
      var keys = Object.keys(one);
      for (var i = 0; i < keys.length; i++) {
        var inner = one[keys[i]];
        if (typeof inner === 'string') one[keys[i]] = scrubText(inner);
        else if (inner !== null && typeof inner === 'object') stack.push(inner);
      }
    }
  };`
}
