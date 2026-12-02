import { SECRET_AUTOCOMPLETE } from '../../shared/replica-sanitize'

/**
 * THE RECORDER'S HANDS: what the Mac asks the card page to do for a phone's
 * intent (replica-intents.ts). Part of the recorder script (recorder-script.ts),
 * in its isolated world, because only there does rrweb's mirror turn a recorded
 * node id back into the page's element. The DOM is the page's own, so a focus,
 * a selection or a value set here is the page's; nothing here is visible to the
 * page's scripts.
 *
 * Each control takes a node id and, for some, the phone's value, always as a
 * CDP call ARGUMENT (replica-tap.ts · control), never spliced into code.
 *
 *   locate(id)          the element's centre in viewport points, brought into
 *                       view first if its centre is off screen; null when the
 *                       node is gone. {x, y, inView}.
 *   press(id)           the DOM click, for an element the press cannot reach
 *                       (mousedown, mouseup, click: what the CLI does).
 *   focus(id)           focus it. False when gone.
 *   aim(id)             focus it unless it already has the focus, without
 *                       scrolling (a key goes where the person's caret is).
 *   edit(id, value)     ready a field for the phone's whole new value:
 *                         'text'   the changed range is selected; the Mac types
 *                                  `insert` over it with trusted input (or a
 *                                  Backspace when `insert` is empty).
 *                         'set'    a control with no text to type (date, time,
 *                                  colour, range): set by the native setter
 *                                  with input + change, as a picker leaves it.
 *                         'same'   nothing to do.
 *                         'locked' not a field a person can type in.
 *   choose(id, value)   a <select>'s option by value, input + change.
 *
 * A SECRET FIELD (a password, a one-time code, a card number, by the
 * sanitizer's own rule) reaches the phone as '•' × its length. The phone's
 * value is its edit of that mask, so the change is found against the mask, and
 * the same range of the REAL value is replaced: typing one letter on the phone
 * appends one letter, it does not replace the password with dots.
 */

/** The intents' controls, and the tiles' (tile-script.ts): the only names a control call may run. */
/** `begin`, `seal` and `release` are the tap's own (replica-tap.ts · closed shadow roots, the verify gate), never an intent's. */
export const REPLICA_CONTROLS = ['locate', 'press', 'focus', 'aim', 'edit', 'choose', 'rois', 'spot', 'begin', 'seal', 'release'] as const
export type ReplicaControlName = (typeof REPLICA_CONTROLS)[number]

/** The page source of the controls, inside the recorder's scope (`rrweb` is defined there). */
export function intentControlsSource(): string {
  return `
  var nodeOf = function (id) { return rrweb.record.mirror.getNode(id); };
  var elementOf = function (id) {
    var node = nodeOf(id);
    if (node && node.nodeType === 3) node = node.parentElement;
    return node && node.nodeType === 1 && node.isConnected ? node : null;
  };
  var centreOf = function (el) {
    var r = el.getBoundingClientRect();
    var x = Math.round(r.left + r.width / 2), y = Math.round(r.top + r.height / 2);
    return { x: x, y: y, inView: r.width > 0 && r.height > 0 && x >= 0 && y >= 0 && x < window.innerWidth && y < window.innerHeight };
  };
  var TEXT_TYPES = ['text', 'search', 'url', 'tel', 'email', 'password', 'number'];
  var VALUE_TYPES = ['date', 'time', 'datetime-local', 'month', 'week', 'color', 'range'];
  var SECRET = new RegExp(${JSON.stringify(SECRET_AUTOCOMPLETE.source)}, 'i');
  var MASK = String.fromCharCode(0x2022);
  var isSecret = function (el) {
    // The page's own record of what is secret, when the recorder has one (sensitive-script.ts): once secret, a mask on the phone.
    if (typeof sensitive === 'function' && sensitive(el)) return true;
    return (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) && (el.type === 'password' || SECRET.test(el.getAttribute('autocomplete') || ''));
  };
  var nativeSet = function (el, value) {
    var proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    var described = Object.getOwnPropertyDescriptor(proto, 'value');
    if (described && described.set) described.set.call(el, value); else el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };
  var isHigh = function (c) { return c >= 0xd800 && c <= 0xdbff; };
  var isLow = function (c) { return c >= 0xdc00 && c <= 0xdfff; };
  var changed = function (old, value) {
    var p = 0;
    while (p < old.length && p < value.length && old.charCodeAt(p) === value.charCodeAt(p)) p++;
    if (p > 0 && p < old.length && isHigh(old.charCodeAt(p - 1))) p--;
    var s = 0;
    while (s < old.length - p && s < value.length - p && old.charCodeAt(old.length - 1 - s) === value.charCodeAt(value.length - 1 - s)) s++;
    if (s > 0 && s < old.length - p && isLow(old.charCodeAt(old.length - s))) s--;
    return { start: p, end: old.length - s, insert: value.slice(p, value.length - s) };
  };
  var intentControls = {
    locate: function (id) {
      var el = elementOf(id);
      if (!el) return null;
      var at = centreOf(el);
      if (at.inView) return at;
      el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      return centreOf(el);
    },
    press: function (id) {
      var el = elementOf(id);
      if (!el) return false;
      var r = el.getBoundingClientRect();
      var at = { bubbles: true, cancelable: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, view: window };
      el.dispatchEvent(new MouseEvent('mousedown', at));
      el.dispatchEvent(new MouseEvent('mouseup', at));
      el.click();
      return true;
    },
    focus: function (id) {
      var el = elementOf(id);
      if (!el) return false;
      el.focus();
      return true;
    },
    aim: function (id) {
      var node = nodeOf(id);
      if (node && node.nodeType === 9) return true;
      var el = elementOf(id);
      if (!el) return false;
      if (document.activeElement !== el) el.focus({ preventScroll: true });
      return true;
    },
    edit: function (id, value, masked) {
      var el = elementOf(id);
      if (!el) return null;
      if (el.isContentEditable) {
        el.focus();
        window.getSelection().selectAllChildren(el);
        return { kind: 'text', insert: value };
      }
      var text = el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && TEXT_TYPES.indexOf(el.type) >= 0);
      var valued = el instanceof HTMLInputElement && VALUE_TYPES.indexOf(el.type) >= 0;
      if ((!text && !valued) || el.disabled || el.readOnly) return { kind: 'locked' };
      // The Mac says when the copy shows a mask the field itself no longer explains (secret once, text now).
      var base = masked === 1 || masked === true || isSecret(el) ? MASK.repeat(el.value.length) : el.value;
      if (base === value) return { kind: 'same' };
      el.focus();
      if (valued) { nativeSet(el, value); return { kind: 'set' }; }
      var cut = changed(base, value);
      try {
        el.setSelectionRange(cut.start, cut.end);
        return { kind: 'text', insert: cut.insert };
      } catch (_) {
        el.select();
        return { kind: 'text', insert: value };
      }
    },
    choose: function (id, value) {
      var el = elementOf(id);
      if (!el) return null;
      if (!(el instanceof HTMLSelectElement) || el.disabled) return 'refused';
      var option = Array.prototype.find.call(el.options, function (o) { return o.value === value; });
      if (!option || option.disabled) return 'refused';
      if (el.value === value) return 'same';
      el.focus();
      nativeSet(el, value);
      return 'done';
    }
  };`
}
