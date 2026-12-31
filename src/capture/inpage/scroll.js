// Design Board — scroll a document-scrolling page through to the bottom in viewport steps (lazy images,
// reveal-on-scroll content) and back to the top. Plain JS (runs in the page).
(async function loupeScrollThrough(opts) {
  "use strict"
  opts = opts || {}
  var se = document.scrollingElement || document.documentElement
  function frame() {
    return new Promise(function (r) {
      requestAnimationFrame(function () {
        requestAnimationFrame(r)
      })
    })
  }
  function wait(ms) {
    return new Promise(function (r) {
      setTimeout(r, ms)
    })
  }
  var step = Math.max(200, Math.floor(window.innerHeight * 0.85))
  var limit = Math.min(se.scrollHeight, opts.maxHeight || 6000)
  var steps = 0
  var y = 0
  while (y + window.innerHeight < limit && steps < (opts.maxSteps || 40)) {
    y = Math.min(y + step, limit - window.innerHeight)
    window.scrollTo({ left: 0, top: y, behavior: "instant" })
    steps++
    await frame()
    await wait(opts.stepMs || 120)
    limit = Math.min(se.scrollHeight, opts.maxHeight || 6000)
  }
  window.scrollTo({ left: 0, top: 0, behavior: "instant" })
  await frame()
  return { steps: steps, height: se.scrollHeight }
})
