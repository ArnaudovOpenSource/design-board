// Design Board — the shape of the live page before it is captured. Plain JS (runs in the page).
//   scrolls  the document scrolls (a full-page frame candidate)
//   overlay  a description of a visible position:fixed box that paints and covers ≥ 85 % of the
//            viewport while sitting on top (a sheet, a dialog with a scrim) — such a state is captured
//            as a viewport frame: stretched over a tall frame the app would never look like that
(function loupeShape() {
  "use strict"
  var doc = document
  var se = doc.scrollingElement || doc.documentElement
  var ih = window.innerHeight
  var iw = window.innerWidth
  var ovH = getComputedStyle(doc.documentElement).overflowY
  var ovB = doc.body ? getComputedStyle(doc.body).overflowY : "visible"
  var ov = ovH !== "visible" ? ovH : ovB
  var scrolls = se.scrollHeight > ih + 4 && ov !== "hidden" && ov !== "clip"

  function paints(cs) {
    if (cs.backdropFilter && cs.backdropFilter !== "none") return true
    var bg = cs.backgroundColor || ""
    if (bg && bg !== "transparent" && !/rgba?\([^)]*,\s*0\s*\)$/.test(bg) && !/\/\s*0\s*\)$/.test(bg)) return true
    return !!cs.backgroundImage && cs.backgroundImage !== "none"
  }
  function describe(el) {
    var cls = (el.getAttribute("class") || "").split(/\s+/).filter(Boolean).slice(0, 3)
    return el.localName + (cls.length ? "." + cls.join(".") : "")
  }
  // is the element on top at most of these points (it, or something inside it, gets the hit)?
  function onTop(el) {
    var pts = [
      [0.5, 0.5],
      [0.25, 0.25],
      [0.75, 0.25],
      [0.25, 0.75],
      [0.75, 0.75],
    ]
    var hits = 0
    for (var i = 0; i < pts.length; i++) {
      var t = doc.elementFromPoint(iw * pts[i][0], ih * pts[i][1])
      if (t && (t === el || el.contains(t))) hits++
    }
    return hits >= 3
  }

  var overlay = null
  if (scrolls && doc.body) {
    var all = doc.body.getElementsByTagName("*")
    var area = iw * ih
    for (var k = 0; k < all.length && !overlay; k++) {
      var el = all[k]
      // fixed boxes have no offsetParent: a cheap filter before computed style
      if (el.offsetParent !== null) continue
      var cs = getComputedStyle(el)
      if (cs.position !== "fixed" || cs.display === "none" || cs.visibility === "hidden" || parseFloat(cs.opacity) === 0) continue
      var r = el.getBoundingClientRect()
      var w = Math.max(0, Math.min(r.right, iw) - Math.max(r.left, 0))
      var h = Math.max(0, Math.min(r.bottom, ih) - Math.max(r.top, 0))
      if (w * h < area * 0.85 || !paints(cs) || !onTop(el)) continue
      overlay = describe(el)
    }
  }
  return { scrolls: scrolls, overlay: overlay, height: se.scrollHeight }
})
