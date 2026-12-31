// Design Board — measure component instance rects in a frozen frame (render pass). Plain JS.
// Input: [{ id, roots: [data-loupe-id…] }]. Output: { [instanceId]: {x,y,w,h} } in frame px.
(function loupeMeasure(list) {
  "use strict"
  var byId = new Map()
  var all = document.querySelectorAll("[data-loupe-id]")
  for (var i = 0; i < all.length; i++) byId.set(all[i].getAttribute("data-loupe-id"), all[i])
  function box(el) {
    var r = el.getBoundingClientRect()
    if (r.width > 0 && r.height > 0) return r
    // display:contents and zero-size wrappers: use the descendants' boxes
    var x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity
    var kids = el.querySelectorAll("*")
    for (var k = 0; k < kids.length && k < 400; k++) {
      var kr = kids[k].getBoundingClientRect()
      if (kr.width <= 0 || kr.height <= 0) continue
      if (kr.left < x1) x1 = kr.left
      if (kr.top < y1) y1 = kr.top
      if (kr.right > x2) x2 = kr.right
      if (kr.bottom > y2) y2 = kr.bottom
    }
    return x1 === Infinity ? null : { left: x1, top: y1, right: x2, bottom: y2 }
  }
  function r1(v) {
    return Math.round(v * 10) / 10
  }
  var out = {}
  for (var j = 0; j < list.length; j++) {
    var inst = list[j]
    var x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity
    for (var q = 0; q < inst.roots.length; q++) {
      var el = byId.get(inst.roots[q])
      if (!el) continue
      var b = box(el)
      if (!b) continue
      if (b.left < x1) x1 = b.left
      if (b.top < y1) y1 = b.top
      if (b.right > x2) x2 = b.right
      if (b.bottom > y2) y2 = b.bottom
    }
    // frame px = client px: the frame shows its viewport at the recorded window scroll (0 for full-page frames)
    out[inst.id] = x1 === Infinity ? { x: 0, y: 0, w: 0, h: 0 } : { x: r1(x1), y: r1(y1), w: r1(x2 - x1), h: r1(y2 - y1) }
  }
  return out
})
