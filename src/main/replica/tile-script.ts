/**
 * THE RECORDER'S EYES FOR TILES (design section 4): which parts of the page a
 * replica cannot copy, where they are, and where a fraction of one is.
 *
 * Part of the recorder script (recorder-script.ts), in its isolated world,
 * beside the intents' controls (intent-script.ts, whose `elementOf` this uses).
 *
 * AN ROI NODE is a recorded element whose pixels the phone must get from the
 * Mac, because its content is not in the DOM the replica copies:
 *
 *   a cross-origin frame   its document is another site's: `contentDocument`
 *                          is null from here (a login form, a captcha). A
 *                          same-origin frame is copied by rrweb and is not one.
 *   a <canvas>, a <video>  pixels with no DOM (charts, maps, players); rrweb
 *                          keeps each as an empty box of the same size.
 *   the marker             `data-cookrew-roi="1"` on any element. Read, never
 *                          written: an attribute the recorder put on the page
 *                          would be the page's to see.
 *
 *   rois()                 the ROI nodes that touch the viewport, in document
 *                          order, each {id, x, y, w, h} in viewport CSS pixels
 *                          (the element's border box), with the scroll, the
 *                          viewport and the device pixel ratio. At most
 *                          ROI_SCAN_MAX of them; nodes rrweb never recorded are
 *                          left out (no id to name them by).
 *   spot(id, fx, fy, tx, ty)
 *                          the points at fractions (fx, fy) and (tx, ty) of the
 *                          element's border box, in viewport points, kept
 *                          inside the box; brought into view first when either
 *                          is off screen. {x, y, tx, ty, inView}; null when the
 *                          node is gone.
 */

export const ROI_SELECTOR = 'iframe, frame, canvas, video, [data-cookrew-roi="1"]'
/** The most ROI boxes one `rois` answer carries. */
export const ROI_SCAN_MAX = 16

export function tileControlsSource(): string {
  return `
  var ROI_SELECTOR = ${JSON.stringify(ROI_SELECTOR)};
  var isRoi = function (el) {
    var tag = el.localName;
    if (tag === 'iframe' || tag === 'frame') return el.getAttribute('data-cookrew-roi') === '1' || el.contentDocument === null;
    return true;
  };
  var within = function (value, size) { return Math.min(Math.max(value, 0), Math.max(0, size - 1)); };
  var pointIn = function (r, fx, fy) { return { x: r.left + within(fx * r.width, r.width), y: r.top + within(fy * r.height, r.height) }; };
  var onScreen = function (p) { return p.x >= 0 && p.y >= 0 && p.x < window.innerWidth && p.y < window.innerHeight; };
  var spotOf = function (el, fx, fy, tx, ty) {
    var r = el.getBoundingClientRect();
    var from = pointIn(r, fx, fy), to = pointIn(r, tx, ty);
    return { x: from.x, y: from.y, tx: to.x, ty: to.y, inView: r.width > 0 && r.height > 0 && onScreen(from) && onScreen(to) };
  };
  var tileControls = {
    rois: function () {
      var boxes = [];
      var all = document.querySelectorAll(ROI_SELECTOR);
      for (var i = 0; i < all.length && boxes.length < ${ROI_SCAN_MAX}; i++) {
        var el = all[i];
        if (!isRoi(el)) continue;
        var id = rrweb.record.mirror.getId(el);
        if (!(id > 0)) continue;
        var r = el.getBoundingClientRect();
        if (r.width < 1 || r.height < 1 || r.right <= 0 || r.bottom <= 0 || r.left >= window.innerWidth || r.top >= window.innerHeight) continue;
        boxes.push({ id: id, x: r.left, y: r.top, w: r.width, h: r.height });
      }
      return { sx: window.scrollX, sy: window.scrollY, vw: window.innerWidth, vh: window.innerHeight, dpr: window.devicePixelRatio || 1, boxes: boxes };
    },
    spot: function (id, fx, fy, tx, ty) {
      var el = elementOf(id);
      if (!el) return null;
      var at = spotOf(el, fx, fy, tx, ty);
      if (at.inView) return at;
      el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      return spotOf(el, fx, fy, tx, ty);
    }
  };`
}
