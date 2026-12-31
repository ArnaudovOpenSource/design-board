// Design Board — prepare a frozen frame for rendering: wait for fonts and images, then restore the recorded
// scroll offsets (data-loupe-scroll). Plain JS (runs in the render page). Returns problems found.
(async function loupeRestore(opts) {
  "use strict"
  opts = opts || {}
  function wait(ms) {
    return new Promise(function (r) {
      setTimeout(r, ms)
    })
  }
  function frame() {
    return new Promise(function (r) {
      requestAnimationFrame(function () {
        requestAnimationFrame(r)
      })
    })
  }
  function restoreScroll() {
    var els = document.querySelectorAll("[data-loupe-scroll]")
    for (var i = 0; i < els.length; i++) {
      var v = (els[i].getAttribute("data-loupe-scroll") || "0,0").split(",")
      var l = +v[0] || 0
      var t = +v[1] || 0
      if (els[i] === document.documentElement || els[i] === document.body) window.scrollTo({ left: l, top: t, behavior: "instant" })
      else {
        els[i].scrollLeft = l
        els[i].scrollTop = t
      }
    }
  }
  await frame()
  var fontsOk = await Promise.race([
    document.fonts.ready.then(function () { return true }),
    wait(opts.fontTimeout || 8000).then(function () { return false }),
  ])
  var imagesOk = await Promise.race([
    Promise.all(
      Array.prototype.map.call(document.images, function (img) {
        if (img.complete) return img.decode ? img.decode().catch(function () {}) : null
        return new Promise(function (r) {
          img.addEventListener("load", r, { once: true })
          img.addEventListener("error", r, { once: true })
        })
      }),
    ).then(function () { return true }),
    wait(opts.imageTimeout || 10000).then(function () { return false }),
  ])
  restoreScroll()
  await frame()
  restoreScroll()
  await frame()
  var broken = Array.prototype.filter
    .call(document.images, function (i) {
      return i.complete && i.naturalWidth === 0 && i.getAttribute("src") && !/^data:/.test(i.getAttribute("src"))
    })
    .map(function (i) {
      return i.getAttribute("src")
    })
  var failedFonts = []
  document.fonts.forEach(function (f) {
    if (f.status === "error") failedFonts.push(f.family)
  })
  return { fontsOk: fontsOk, imagesOk: imagesOk, broken: broken.slice(0, 10), failedFonts: failedFonts.slice(0, 10), scrollHeight: (document.scrollingElement || document.documentElement).scrollHeight }
})
