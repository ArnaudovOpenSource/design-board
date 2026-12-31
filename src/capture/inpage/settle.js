// Design Board — wait until the page looks finished: web fonts loaded, images in (or near) the viewport
// decoded, two animation frames painted. Plain JS (runs in the page). Returns a small status object.
(async function loupeSettle(opts) {
  "use strict"
  opts = opts || {}
  function wait(ms) {
    return new Promise(function (r) {
      setTimeout(r, ms)
    })
  }
  var fontsOk = await Promise.race([
    document.fonts && document.fonts.ready ? document.fonts.ready.then(function () { return true }) : Promise.resolve(true),
    wait(opts.fontTimeout || 5000).then(function () { return false }),
  ])
  var vh = window.innerHeight
  var vw = window.innerWidth
  var imgs = Array.prototype.filter.call(document.images, function (img) {
    if (img.complete) return true
    var r = img.getBoundingClientRect()
    if (r.width === 0 && r.height === 0) return false // display:none / not laid out: may never load
    if (img.loading === "lazy") return r.bottom > -vh && r.top < vh * 2 && r.right > 0 && r.left < vw
    return true
  })
  var imagesOk = await Promise.race([
    Promise.all(
      imgs.map(function (img) {
        if (img.complete) return img.decode ? img.decode().catch(function () {}) : null
        return new Promise(function (r) {
          img.addEventListener("load", r, { once: true })
          img.addEventListener("error", r, { once: true })
        })
      }),
    ).then(function () { return true }),
    wait(opts.imageTimeout || 8000).then(function () { return false }),
  ])
  await new Promise(function (r) {
    requestAnimationFrame(function () {
      requestAnimationFrame(r)
    })
  })
  return { fontsOk: fontsOk, imagesOk: imagesOk, pending: imgs.filter(function (i) { return !i.complete }).length }
})
