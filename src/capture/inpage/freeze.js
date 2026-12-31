// Design Board — freeze the live page into a script-free HTML snapshot. Runs inside the captured page in ONE
// evaluate (plain JS on purpose: tsx/esbuild helpers such as __name() do not exist in the page).
//
// The live DOM is never mutated: everything is computed from the live elements and applied to an inert
// deep copy (document.implementation.createHTMLDocument + importNode), walked in parallel. Chained
// states keep working on an untouched page.
//
// Resource references are replaced by tokens that Node substitutes after fetching:
//   __loupe_res_<n>__   a URL in an attribute (src, href, poster …)
//   __loupe_css_<n>__   a url() inside a style="" attribute (Node writes "&quot;url&quot;")
//   __loupe_sty_<n>__   the text of a <style> element (Node writes the rewritten CSS)
(function loupeFreeze(opts) {
  "use strict"
  var doc = document
  var warnings = []
  var resources = []
  var styles = []
  var resIndex = new Map()

  /** url: absolute, without #fragment; hash: "#fragment" or "" (appended by Node after the asset URL). */
  function resToken(url, kind, ctx, hash) {
    var key = kind + " " + ctx + " " + url + (hash || "")
    var t = resIndex.get(key)
    if (t) return t
    var n = resources.length
    t = (ctx === "css" ? "__loupe_css_" : "__loupe_res_") + n + "__"
    resources.push({ token: t, url: url, kind: kind, ctx: ctx, hash: hash || "" })
    resIndex.set(key, t)
    return t
  }

  function absUrl(raw) {
    try {
      return new URL(raw, doc.baseURI).href
    } catch (e) {
      return null
    }
  }

  function fetchable(url) {
    return !!url && /^https?:/i.test(url)
  }

  /** Splits "https://x/a.svg#icon" → ["https://x/a.svg", "#icon"]. */
  function splitHash(url) {
    var i = url.indexOf("#")
    return i < 0 ? [url, ""] : [url.slice(0, i), url.slice(i)]
  }

  // ── viewport units → calc(var(--loupe-vh) * N) (same rule as resources.ts pinViewportUnits) ──
  var VU = /(?<![\w.\-#\\])([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)([sld]?(?:vh|vb|vmin|vmax))(?![\w\\-])/gi
  function pinVU(s) {
    return s.replace(VU, function (m, num, unit) {
      var u = unit.toLowerCase()
      if (u.length > 2 && /^[sld]/.test(u) && u !== "vmin" && u !== "vmax") u = u.slice(1)
      if (u === "dvmin" || u === "svmin" || u === "lvmin") u = "vmin"
      if (u === "dvmax" || u === "svmax" || u === "lvmax") u = "vmax"
      if (u === "vh" || u === "vb") return "calc(var(--loupe-vh) * " + num + ")"
      if (u === "vmin") return "calc(min(1vw, var(--loupe-vh)) * " + num + ")"
      if (u === "vmax") return "calc(max(1vw, var(--loupe-vh)) * " + num + ")"
      return m
    })
  }

  /** Inline style attribute: url() → tokens, viewport units pinned (outside strings and urls). */
  function rewriteInlineStyle(text) {
    var out = ""
    var re = /url\(\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([^)]*?))\s*\)|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/gi
    var last = 0
    var m
    while ((m = re.exec(text))) {
      out += pinVU(text.slice(last, m.index))
      if (/^url\(/i.test(m[0])) {
        var raw = (m[1] != null ? m[1] : m[2] != null ? m[2] : m[3] || "").trim()
        var abs = raw && !/^(data:|#|about:|blob:)/i.test(raw) ? absUrl(raw) : null
        if (abs && fetchable(abs)) {
          var parts = splitHash(abs)
          out += "url(" + resToken(parts[0], "bin", "css", parts[1]) + ")"
        } else out += m[0]
      } else out += m[0]
      last = re.lastIndex
    }
    return out + pinVU(text.slice(last))
  }

  // media="" attributes that test device features (hover, pointer, prefers-*, height …) are decided
  // here, like the @media rules in Node: the board's iframe is not the capture device
  var FROZEN_FEATURE = /(?<![\w-])(?:(?:any-)?(?:hover|pointer)|prefers-(?:color-scheme|reduced-motion|reduced-transparency|reduced-data|contrast)|forced-colors|inverted-colors|orientation|(?:min-|max-)?(?:device-)?(?:height|aspect-ratio))(?![\w-])/i
  function bakeMediaAttr(el, copy) {
    var m = el.getAttribute("media")
    if (!m || !FROZEN_FEATURE.test(m)) return
    try {
      copy.setAttribute("media", window.matchMedia(m).matches ? "all" : "not all")
    } catch (e) {}
  }

  var TRANSPARENT_GIF = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"

  // ── 1. inert deep copy, walked in parallel with the live tree ────────────────────────────────
  var liveRoot = doc.documentElement
  var live = [liveRoot]
  var allLive = liveRoot.querySelectorAll("*")
  for (var a = 0; a < allLive.length; a++) live.push(allLive[a])
  var inert = doc.implementation.createHTMLDocument("")
  var cloneRoot = inert.importNode(liveRoot, true)
  var clone = [cloneRoot]
  var allClone = cloneRoot.querySelectorAll("*")
  for (var b = 0; b < allClone.length; b++) clone.push(allClone[b])
  if (clone.length !== live.length) throw new Error("loupe freeze: copy mismatch " + live.length + " vs " + clone.length)

  // ── 2. what goes away ────────────────────────────────────────────────────────────────────────
  var hidden = new Set()
  var hide = (opts.hide || []).slice()
  for (var h = 0; h < hide.length; h++) {
    try {
      var found = doc.querySelectorAll(hide[h])
      for (var f = 0; f < found.length; f++) hidden.add(found[f])
    } catch (e) {
      warnings.push("invalid hide selector: " + hide[h])
    }
  }
  var liveHide = doc.getElementById("loupe-live-hide")
  if (liveHide) hidden.add(liveHide)

  var DROP_REL = ["preload", "modulepreload", "prefetch", "dns-prefetch", "preconnect", "manifest", "icon", "apple-touch-icon", "apple-touch-icon-precomposed", "mask-icon", "prerender", "pingback"]
  // telemetry / session meta (Sentry trace ids and public key, CSRF tokens) never belongs in a frame
  // that may be committed as a proposal; neither does dev-only chrome (route announcer, dev overlay fonts)
  var DROP_META = { "sentry-trace": 1, baggage: 1, "csrf-token": 1, "csrf-param": 1, "_csrf": 1, "xsrf-token": 1 }
  var DROP_TAGS = { "next-route-announcer": 1, "nextjs-portal": 1 }
  function shouldDrop(el) {
    if (hidden.has(el)) return true
    var tag = el.localName
    if (tag === "script" || tag === "noscript" || tag === "base") return true
    if (DROP_TAGS[tag]) return true
    if (tag === "meta") {
      var he = (el.getAttribute("http-equiv") || "").toLowerCase()
      if (he === "refresh" || he === "content-security-policy") return true
      if (DROP_META[(el.getAttribute("name") || "").toLowerCase()]) return true
    }
    if (tag === "style") {
      var head0 = (el.textContent || "").slice(0, 120).replace(/\s+/g, "")
      if (/^@font-face\{font-family:["']?__nextjs-/.test(head0)) return true
    }
    if (tag === "link") {
      var rl = el.relList
      for (var r = 0; r < DROP_REL.length; r++) if (rl && rl.contains(DROP_REL[r])) return true
      if (/\bicon\b/i.test(el.getAttribute("rel") || "")) return true
    }
    if (tag === "source" && el.parentElement && el.parentElement.localName === "picture") {
      var pimg = el.parentElement.querySelector("img")
      if (pimg && pimg.currentSrc) return true
    }
    return false
  }
  // replaced elements: the element stays (transformed), its children go
  var LEAF = { canvas: 1, iframe: 1, frame: 1, video: 1 }

  var keep = new Array(live.length)
  var ids = new Array(live.length)
  var counter = 0
  for (var i = 0; i < live.length; i++) {
    var el = live[i]
    if (shouldDrop(el)) {
      var n1 = el.getElementsByTagName("*").length
      if (clone[i].parentNode) clone[i].parentNode.removeChild(clone[i])
      i += n1
      continue
    }
    keep[i] = true
    ids[i] = (counter++).toString(36)
    if (LEAF[el.localName]) {
      var n2 = el.getElementsByTagName("*").length
      i += n2
    }
  }

  // ── 3. React fibers → project component instances ──────────────────────────────────────────
  // A fiber counts as a project component when its name was found by the source scan AND — in dev
  // builds, where jsxDEV embeds `fileName: "…"` in every compiled component — its function's source
  // points at one of the scanned files (Radix's own `DropdownMenu` is not the project's wrapper).
  var compFiles = opts.componentFiles || {}
  var exclude = new Set(opts.exclude || [])
  var fiberKey = null
  function fiberOf(e) {
    if (fiberKey) {
      var fx = e[fiberKey]
      if (fx) return fx
    }
    var keys = Object.keys(e)
    for (var k = 0; k < keys.length; k++) {
      if (keys[k].indexOf("__reactFiber$") === 0) {
        fiberKey = keys[k]
        return e[keys[k]]
      }
    }
    return null
  }
  var COMP = { 0: 1, 1: 1, 11: 1, 14: 1, 15: 1 }
  var HOST = { 3: 1, 5: 1, 26: 1, 27: 1 }
  function nameOf(fb) {
    var t = fb.type
    var n = null
    try {
      switch (fb.tag) {
        case 0:
        case 1:
          n = t && (t.displayName || t.name)
          break
        case 15:
          n = (fb.elementType && fb.elementType.displayName) || (t && (t.displayName || t.name))
          break
        case 11:
          n = t && (t.displayName || (t.render && (t.render.displayName || t.render.name)))
          break
        case 14:
          var inner = t && t.type
          n = (t && t.displayName) || (inner && (inner.displayName || inner.name || (inner.render && (inner.render.displayName || inner.render.name))))
          break
      }
    } catch (e) {}
    return n || null
  }
  function fnOf(fb) {
    var t = fb.type
    if (!t) return null
    if (fb.tag === 11) return t.render || null
    if (fb.tag === 14) return (t.type && (t.type.render || t.type)) || null
    return t
  }
  var srcMemo = new WeakMap()
  var FILE_RE = /fileName:\s*"((?:[^"\\]|\\.)*)"/g
  /** jsxDEV source files named in a component function's compiled text. */
  function sourceFiles(fn) {
    if (typeof fn !== "function") return []
    var v = srcMemo.get(fn)
    if (v) return v
    var text = ""
    try {
      text = Function.prototype.toString.call(fn)
    } catch (e) {}
    v = []
    var m
    FILE_RE.lastIndex = 0
    while ((m = FILE_RE.exec(text))) if (v.indexOf(m[1]) < 0) v.push(m[1])
    srcMemo.set(fn, v)
    return v
  }
  /** The scanned file (relative to projectRoot) that one of the jsxDEV file names points at, or null. */
  function fileMatch(files, name) {
    var scanned = compFiles[name] || []
    for (var a1 = 0; a1 < files.length; a1++) {
      var f1 = files[a1].replace(/\\/g, "/")
      if (/(^|\/)node_modules\//.test(f1)) continue
      for (var b1 = 0; b1 < scanned.length; b1++) if (f1 === scanned[b1] || f1.slice(-scanned[b1].length - 1) === "/" + scanned[b1]) return scanned[b1]
    }
    return null
  }
  function scannedName(fb) {
    if (!COMP[fb.tag]) return null
    // a memo wrapper around a component fiber: the inner fiber carries the name
    if (fb.tag === 14 && fb.child && COMP[fb.child.tag]) return null
    var n = nameOf(fb)
    return n && Object.prototype.hasOwnProperty.call(compFiles, n) && !exclude.has(n) ? n : null
  }
  // does this build embed jsxDEV source info? (any scanned-name component whose source names a file)
  var devSource = false
  ;(function decideDevSource() {
    var visited = new WeakSet()
    var bodyEls = doc.body ? doc.body.getElementsByTagName("*") : []
    for (var d1 = 0; d1 < bodyEls.length && !devSource; d1++) {
      var fx = fiberOf(bodyEls[d1])
      var guard = 0
      while (fx && !visited.has(fx) && guard++ < 5000) {
        visited.add(fx)
        if (scannedName(fx) && sourceFiles(fnOf(fx)).length) {
          devSource = true
          break
        }
        fx = fx.return
      }
    }
  })()
  /** { name, file } of a project component fiber (file = the scanned file it was compiled from), or null. */
  var entryMemo = new WeakMap()
  function projEntry(fb) {
    var hit = entryMemo.get(fb)
    if (hit !== undefined) return hit
    var n = scannedName(fb)
    var out = null
    if (n) {
      if (!devSource) out = { name: n, file: (compFiles[n] || []).length === 1 ? compFiles[n][0] : null }
      else {
        var file = fileMatch(sourceFiles(fnOf(fb)), n)
        out = file ? { name: n, file: file } : null
      }
    }
    entryMemo.set(fb, out)
    return out
  }
  function projName(fb) {
    var e = projEntry(fb)
    return e ? e.name : null
  }
  /** Server Components exist only as ReactComponentInfo objects ({ name, env: "Server", owner }) in the
   *  owner chain of the elements they created (React 19 dev builds). Matched by name. */
  function infoEntry(info) {
    var n = info && typeof info.name === "string" ? info.name : null
    if (!n || !Object.prototype.hasOwnProperty.call(compFiles, n) || exclude.has(n)) return null
    return { name: n, file: compFiles[n].length === 1 ? compFiles[n][0] : null, server: true }
  }
  function isFiber(x) {
    return !!x && typeof x === "object" && typeof x.tag === "number" && "return" in x
  }
  // one id per component instance: both fiber buffers (current/alternate) map to it; a Server
  // Component's info object is its own identity
  var instNum = new WeakMap()
  var nextInst = 0
  function instKey(fb) {
    var v = instNum.get(fb)
    if (v === undefined && fb.alternate) v = instNum.get(fb.alternate)
    if (v === undefined) {
      v = nextInst++
      instNum.set(fb, v)
      if (fb.alternate) instNum.set(fb.alternate, v)
    }
    return v
  }
  // project components at or above a fiber (tree ancestry), inner → outer (max 12), memoised per fiber
  var chainMemo = new WeakMap()
  var EMPTY = []
  function chainOf(fb) {
    var path = []
    var cur = fb
    var acc = null
    var guard = 0
    while (cur && guard++ < 5000) {
      var m = chainMemo.get(cur)
      if (m) {
        acc = m
        break
      }
      path.push(cur)
      cur = cur.return
    }
    if (!acc) acc = EMPTY
    for (var j = path.length - 1; j >= 0; j--) {
      var p = path[j]
      var pe = projEntry(p)
      if (pe) acc = [{ k: instKey(p), name: pe.name, file: pe.file, f: p }].concat(acc.length >= 12 ? acc.slice(0, 11) : acc)
      chainMemo.set(p, acc)
    }
    return acc
  }
  // project components that CREATED an element (React's owner chain: _debugOwner on fibers, .owner on
  // Server Component infos), inner → outer. Content a Server Component passes as children belongs to
  // that Server Component — not to the client provider whose subtree it happens to sit in.
  var ownerMemo = new WeakMap()
  function chainFromOwner(o) {
    var path = []
    var cur = o
    var acc = null
    var guard = 0
    while (cur && typeof cur === "object" && guard++ < 2000) {
      var m = ownerMemo.get(cur)
      if (m) {
        acc = m
        break
      }
      path.push(cur)
      cur = isFiber(cur) ? cur._debugOwner : cur.owner
    }
    if (!acc) acc = EMPTY
    for (var j = path.length - 1; j >= 0; j--) {
      var p = path[j]
      var fiber = isFiber(p)
      var pe = fiber ? projEntry(p) : infoEntry(p)
      if (pe) acc = [{ k: fiber ? instKey(p) : infoKey(p), name: pe.name, file: pe.file, f: fiber ? p : null }].concat(acc.length >= 12 ? acc.slice(0, 11) : acc)
      ownerMemo.set(p, acc)
    }
    return acc
  }
  var infoNum = new WeakMap()
  function infoKey(info) {
    var v = infoNum.get(info)
    if (v === undefined) {
      v = nextInst++
      infoNum.set(info, v)
    }
    return v
  }
  var keySets = new WeakMap()
  function keysOf(chain) {
    var s = keySets.get(chain)
    if (!s) {
      s = new Set()
      for (var q = 0; q < chain.length; q++) s.add(chain[q].k)
      keySets.set(chain, s)
    }
    return s
  }

  var instances = new Map()
  var instOrder = []
  var rootOf = new Array(live.length) // innermost instance starting at element i
  var ownerName = new Array(live.length) // owner-mode: innermost owning component where it changes
  var useFibers = false
  var ownerMode = false
  var body = doc.body
  var innerOfEl = new Map()
  var chainOfEl = new Map()

  for (var i2 = 0; i2 < live.length; i2++) {
    if (!keep[i2]) continue
    var e2 = live[i2]
    if (!body || !body.contains(e2) || e2 === body) continue
    var fb2 = fiberOf(e2)
    var parentChain = chainOfEl.get(e2.parentElement) || EMPTY
    if (fb2 && !useFibers) {
      useFibers = true
      ownerMode = "_debugOwner" in fb2
    }
    var I = null
    var starters = []
    if (fb2 && ownerMode) {
      var och = chainFromOwner(fb2._debugOwner)
      chainOfEl.set(e2, och)
      I = och.length ? och[0] : null
      // a root of every owner the parent element was not created by (IconButton → Button → <button>)
      var pkeys = keysOf(parentChain)
      for (var s0 = 0; s0 < och.length; s0++) {
        if (pkeys.has(och[s0].k)) break
        starters.push({ k: och[s0].k, name: och[s0].name, file: och[s0].file, f: och[s0].f, chain: och.slice(s0, s0 + 6) })
      }
      var pIn = parentChain.length ? parentChain[0].name : ""
      if ((I ? I.name : "") !== pIn) ownerName[i2] = I ? I.name : ""
    } else if (fb2) {
      var ch = chainOf(fb2)
      chainOfEl.set(e2, ch)
      I = ch.length ? ch[0] : null
      var parentI = innerOfEl.get(e2.parentElement) || null
      var g = fb2.return
      var guard2 = 0
      while (g && !HOST[g.tag] && guard2++ < 2000) {
        var pe2 = projEntry(g)
        if (pe2) starters.push({ k: instKey(g), name: pe2.name, file: pe2.file, f: g })
        g = g.return
      }
      if (!starters.length && I && (!parentI || parentI.k !== I.k)) starters.push(I)
    } else {
      chainOfEl.set(e2, parentChain)
      I = innerOfEl.get(e2.parentElement) || null
    }
    innerOfEl.set(e2, I)
    for (var s = 0; s < starters.length; s++) {
      var st = starters[s]
      var rec = instances.get(st.k)
      if (!rec) {
        rec = { k: st.k, name: st.name, file: st.file || null, f: st.f, roots: [] }
        if (st.chain) {
          var cn = []
          for (var c0 = st.chain.length - 1; c0 >= 0; c0--) cn.push(st.chain[c0].name)
          rec.chainNames = cn
        }
        instances.set(st.k, rec)
        instOrder.push(rec)
      }
      rec.roots.push(i2)
      if (s === 0) rootOf[i2] = rec
    }
  }

  // tree mode (no owner info): a wrapper whose only DOM is its single child instance's DOM (Radix Root
  // around Trigger) is noise. Owner mode never sees it: Popover did not create the trigger's button.
  if (useFibers && !ownerMode) {
    var byRoots = new Map()
    for (var w0 = 0; w0 < instOrder.length; w0++) {
      var r1 = instOrder[w0]
      var key1 = r1.roots.join(",")
      var arr1 = byRoots.get(key1)
      if (arr1) arr1.push(r1)
      else byRoots.set(key1, [r1])
    }
    var dropInst = new Set()
    byRoots.forEach(function (group) {
      if (group.length < 2) return
      // the outer ones (earlier in the chain of the first root) go; the innermost (rootOf) stays
      var innermost = rootOf[group[0].roots[0]]
      for (var w1 = 0; w1 < group.length; w1++) if (group[w1] !== innermost) dropInst.add(group[w1])
    })
    if (dropInst.size) instOrder = instOrder.filter(function (x) { return !dropInst.has(x) })
  }

  // production builds have no fibers: shadcn's data-slot is the identity
  if (!useFibers) {
    var slotChain = new Map()
    for (var i3 = 0; i3 < live.length; i3++) {
      if (!keep[i3]) continue
      var e3 = live[i3]
      if (!body || !body.contains(e3) || e3 === body) continue
      var parentChain = slotChain.get(e3.parentElement) || EMPTY
      var slot = e3.getAttribute("data-slot")
      if (!slot) {
        slotChain.set(e3, parentChain)
        continue
      }
      var nm3 = slot
        .split(/[-_\s]+/)
        .filter(Boolean)
        .map(function (w) {
          return w.charAt(0).toUpperCase() + w.slice(1)
        })
        .join("")
      if (exclude.has(nm3)) {
        slotChain.set(e3, parentChain)
        continue
      }
      var rec3 = { k: "s" + i3, name: nm3, f: null, roots: [i3], chainNames: parentChain.concat([nm3]).slice(-6) }
      slotChain.set(e3, parentChain.concat([nm3]))
      instOrder.push(rec3)
      rootOf[i3] = rec3
    }
  }

  function fnv(str) {
    var hsh = 0x811c9dc5
    for (var q = 0; q < str.length; q++) {
      hsh ^= str.charCodeAt(q)
      hsh = Math.imul(hsh, 0x01000193)
    }
    return (hsh >>> 0).toString(36)
  }
  function collapse(t) {
    return (t || "").replace(/\s+/g, " ").trim()
  }
  var NO_TEXT = { style: 1, script: 1, noscript: 1, template: 1, title: 1 }
  /** Readable text of an element (no <style>/<script> content), up to `max` chars. */
  function textOf(root, max) {
    var out = ""
    var walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    var n
    while ((n = walker.nextNode())) {
      var pe = n.parentElement
      if (pe && (NO_TEXT[pe.localName] || (pe !== root && pe.closest && pe.closest("style,script,noscript,template")))) continue
      out += " " + n.data
      if (out.length > max * 2) break
    }
    return collapse(out).slice(0, max)
  }

  var instanceDrafts = []
  for (var o = 0; o < instOrder.length; o++) {
    var r0 = instOrder[o]
    r0.id = "i" + o
    var chainNames
    if (r0.chainNames) chainNames = r0.chainNames
    else {
      var cc = chainOf(r0.f).slice(0, 6)
      chainNames = []
      for (var c1 = cc.length - 1; c1 >= 0; c1--) chainNames.push(cc[c1].name)
    }
    r0.chainNames = chainNames
    var sigParts = []
    var text = ""
    for (var rr = 0; rr < r0.roots.length; rr++) {
      var re0 = live[r0.roots[rr]]
      var cls = (re0.getAttribute("class") || "").split(/\s+/).filter(Boolean).sort().join(" ")
      sigParts.push(re0.localName + "|" + cls + "|" + ["data-slot", "data-variant", "data-size", "data-state"].map(function (an) {
        return re0.getAttribute(an) || ""
      }).join("|"))
      if (text.length < 80) text = collapse(text + " " + textOf(re0, 120))
    }
    var first = live[r0.roots[0]]
    var spec = first.closest ? first.closest("[data-loupe-specimen]") : null
    var draft = {
      id: r0.id,
      frame: opts.frameId,
      cmp: r0.name,
      chain: chainNames,
      root: ids[r0.roots[0]],
      roots: r0.roots.map(function (x) {
        return ids[x]
      }),
      rect: { x: 0, y: 0, w: 0, h: 0 },
      sig: fnv(sigParts.join("||")),
    }
    var slotAttr = first.getAttribute("data-slot")
    if (slotAttr) draft.slot = slotAttr
    if (spec) draft.specimen = spec.getAttribute("data-loupe-specimen") || ""
    if (text) draft.text = text.slice(0, 80)
    if (r0.file) draft.file = r0.file
    instanceDrafts.push(draft)
  }

  // ── 4. per-element transforms on the copy ──────────────────────────────────────────────────
  function isOnAttr(name) {
    return name.length > 2 && name.charCodeAt(0) === 111 && name.charCodeAt(1) === 110 // "on…"
  }
  function serializeRules(sheet) {
    var out = []
    for (var q = 0; q < sheet.cssRules.length; q++) out.push(sheet.cssRules[q].cssText)
    return out.join("\n")
  }
  function sheetDisabled(el) {
    try {
      return !!(el.sheet && el.sheet.disabled)
    } catch (e) {
      return false
    }
  }
  function styleText(el) {
    var text = el.textContent || ""
    var sheet = null
    try {
      sheet = el.sheet
    } catch (e) {}
    if (!sheet) return text
    var rules = null
    try {
      rules = sheet.cssRules
    } catch (e) {}
    if (!rules || !rules.length) return text
    if (!text.trim()) return serializeRules(sheet) // CSS-in-JS insertRule: the text is empty
    try {
      var imports = 0
      for (var q = 0; q < rules.length; q++) if (rules[q].type === 3) imports++
      var probe = new CSSStyleSheet()
      probe.replaceSync(text)
      if (probe.cssRules.length + imports !== rules.length) return serializeRules(sheet) // stale text
    } catch (e) {}
    return text
  }

  for (var k2 = 0; k2 < live.length; k2++) {
    if (!keep[k2]) continue
    var L = live[k2]
    var C = clone[k2]
    var tag = L.localName
    C.setAttribute("data-loupe-id", ids[k2])

    // scripts are gone; so are inline handlers, autofocus and javascript: URLs
    var attrs = C.attributes
    for (var at = attrs.length - 1; at >= 0; at--) {
      var an = attrs[at].name
      if (isOnAttr(an.toLowerCase()) || an === "autofocus" || an === "nonce") C.removeAttribute(an)
    }
    if ((tag === "a" || tag === "area") && /^\s*javascript:/i.test(C.getAttribute("href") || "")) C.setAttribute("href", "#")

    // scroll offsets (the board restores them)
    var sl = L.scrollLeft
    var stp = L.scrollTop
    if (sl || stp) C.setAttribute("data-loupe-scroll", Math.round(sl) + "," + Math.round(stp))

    switch (tag) {
      case "img": {
        var src = L.currentSrc || L.src || ""
        if (/^blob:/i.test(src)) {
          try {
            var cv = doc.createElement("canvas")
            cv.width = L.naturalWidth
            cv.height = L.naturalHeight
            cv.getContext("2d").drawImage(L, 0, 0)
            src = cv.toDataURL("image/png")
          } catch (e) {
            warnings.push("blob image could not be copied")
          }
        }
        if (fetchable(src)) C.setAttribute("src", resToken(src, "bin", "attr"))
        else if (src) C.setAttribute("src", src)
        C.removeAttribute("srcset")
        C.removeAttribute("sizes")
        C.removeAttribute("loading")
        C.removeAttribute("decoding")
        C.removeAttribute("fetchpriority")
        C.removeAttribute("crossorigin")
        break
      }
      case "source": {
        // <picture> sources without a loaded <img> stay, with absolute URLs
        var ss = C.getAttribute("srcset")
        if (ss)
          C.setAttribute(
            "srcset",
            ss
              .split(",")
              .map(function (part) {
                var bits = part.trim().split(/\s+/)
                var u0 = absUrl(bits[0])
                if (u0) bits[0] = u0
                return bits.join(" ")
              })
              .join(", "),
          )
        break
      }
      case "link": {
        if (L.relList && L.relList.contains("stylesheet") && L.href) {
          C.setAttribute("href", resToken(L.href, "css", "attr"))
          C.setAttribute("data-loupe-asset", "")
          C.removeAttribute("integrity")
          C.removeAttribute("crossorigin")
          C.removeAttribute("blocking")
          bakeMediaAttr(L, C)
          if (sheetDisabled(L)) C.setAttribute("media", "not all")
        }
        break
      }
      case "style": {
        var css = styleText(L)
        var tok = "__loupe_sty_" + styles.length + "__"
        styles.push({ token: tok, css: css, svg: L.namespaceURI === "http://www.w3.org/2000/svg" })
        C.textContent = tok
        bakeMediaAttr(L, C)
        if (sheetDisabled(L)) C.setAttribute("media", "not all")
        break
      }
      case "canvas": {
        var data = null
        try {
          data = L.toDataURL("image/png")
        } catch (e) {
          warnings.push("a canvas could not be read (tainted)")
        }
        var img = inert.createElement("img")
        for (var ca = 0; ca < C.attributes.length; ca++) img.setAttribute(C.attributes[ca].name, C.attributes[ca].value)
        img.setAttribute("src", data || TRANSPARENT_GIF)
        img.setAttribute("alt", "")
        var cst = (img.getAttribute("style") || "").trim()
        img.setAttribute("style", (cst && !/;\s*$/.test(cst) ? cst + ";" : cst) + "width:" + L.offsetWidth + "px;height:" + L.offsetHeight + "px")
        C.parentNode.replaceChild(img, C)
        clone[k2] = C = img
        break
      }
      case "iframe":
      case "frame": {
        var ph = inert.createElement("div")
        for (var ia = 0; ia < C.attributes.length; ia++) {
          var ian = C.attributes[ia].name
          if (ian === "class" || ian === "style" || ian === "id" || ian.indexOf("data-") === 0 || ian.indexOf("aria-") === 0) ph.setAttribute(ian, C.attributes[ia].value)
        }
        ph.setAttribute("data-loupe-iframe", L.getAttribute("src") ? String(absUrl(L.getAttribute("src")) || "") : "")
        var pst = (ph.getAttribute("style") || "").trim()
        ph.setAttribute(
          "style",
          (pst && !/;\s*$/.test(pst) ? pst + ";" : pst) +
            "display:block;box-sizing:border-box;width:" +
            L.offsetWidth +
            "px;height:" +
            L.offsetHeight +
            "px;background:repeating-linear-gradient(135deg,rgba(128,128,128,.10) 0 10px,rgba(128,128,128,.18) 10px 20px);border:1px dashed rgba(128,128,128,.45)",
        )
        C.parentNode.replaceChild(ph, C)
        clone[k2] = C = ph
        break
      }
      case "video": {
        while (C.firstChild) C.removeChild(C.firstChild)
        C.removeAttribute("src")
        C.removeAttribute("autoplay")
        C.setAttribute("preload", "none")
        var poster = L.getAttribute("poster") ? absUrl(L.getAttribute("poster")) : null
        if (!poster && L.readyState >= 2 && L.videoWidth) {
          try {
            var vc = doc.createElement("canvas")
            vc.width = L.videoWidth
            vc.height = L.videoHeight
            vc.getContext("2d").drawImage(L, 0, 0)
            C.setAttribute("poster", vc.toDataURL("image/jpeg", 0.85))
          } catch (e) {}
        } else if (fetchable(poster)) C.setAttribute("poster", resToken(poster, "bin", "attr"))
        break
      }
      case "input": {
        var type = (L.type || "").toLowerCase()
        if (type === "checkbox" || type === "radio") {
          if (L.checked) C.setAttribute("checked", "")
          else C.removeAttribute("checked")
        } else if (type === "password") {
          if (L.value) C.setAttribute("value", "xxxxxxxxxxxxxxxxxxxxxxxx".slice(0, Math.min(L.value.length, 24)))
          else C.removeAttribute("value")
        } else if (type === "image") {
          var isrc = L.src
          if (fetchable(isrc)) C.setAttribute("src", resToken(isrc, "bin", "attr"))
        } else if (type !== "file") {
          C.setAttribute("value", L.value)
        }
        break
      }
      case "textarea": {
        C.textContent = L.value
        break
      }
      case "option": {
        if (L.selected) C.setAttribute("selected", "")
        else C.removeAttribute("selected")
        break
      }
      case "image":
      case "use":
      case "feimage": {
        var hrefAttr = C.getAttribute("href") != null ? "href" : C.getAttribute("xlink:href") != null ? "xlink:href" : null
        if (hrefAttr) {
          var hv = C.getAttribute(hrefAttr) || ""
          if (hv && hv.charAt(0) !== "#" && !/^data:/i.test(hv)) {
            var habs = absUrl(hv)
            if (fetchable(habs)) {
              var hp = splitHash(habs)
              C.setAttribute(hrefAttr, resToken(hp[0], "bin", "attr", hp[1]))
            }
          }
        }
        break
      }
    }

    // inline style: url() → tokens, viewport units pinned
    var sa = C.getAttribute("style")
    if (sa && (/url\(/i.test(sa) || /v(h|b|min|max)/i.test(sa))) C.setAttribute("style", rewriteInlineStyle(sa))

    // an open popover (top layer) keeps showing without the popover API
    if (L.hasAttribute && L.hasAttribute("popover")) {
      try {
        if (L.matches(":popover-open")) {
          var pps = (C.getAttribute("style") || "").trim()
          C.setAttribute("style", (pps && !/;\s*$/.test(pps) ? pps + ";" : pps) + "display:" + getComputedStyle(L).display + " !important")
        }
      } catch (e) {}
    }

    // component instance roots
    var ri = rootOf[k2]
    if (ri && ri.id) {
      C.setAttribute("data-loupe-inst", ri.id)
      C.setAttribute("data-loupe-cmp", ri.name)
      C.setAttribute("data-loupe-chain", ri.chainNames.join(">"))
      if (ri.file) C.setAttribute("data-loupe-file", ri.file)
    }
    // owner mode: the component that created this element, where it changes (census attribution)
    if (ownerName[k2] !== undefined) C.setAttribute("data-loupe-own", ownerName[k2])
  }

  // ── 4b. open shadow roots → declarative shadow DOM (no scripts, no handlers) ──────────────────
  var shadowHosts = []
  for (var sh = 0; sh < live.length; sh++) {
    if (!keep[sh]) continue
    var host = live[sh]
    var sroot = host.shadowRoot
    if (!sroot || LEAF[host.localName]) continue
    var hr = host.getBoundingClientRect()
    if (!(hr.width > 0 && hr.height > 0)) continue
    try {
      var tpl = inert.createElement("template")
      tpl.setAttribute("shadowrootmode", "open")
      var scss = ""
      var ads = sroot.adoptedStyleSheets || []
      for (var q2 = 0; q2 < ads.length; q2++) {
        try {
          scss += serializeRules(ads[q2]) + "\n"
        } catch (e) {}
      }
      tpl.innerHTML = (scss ? "<style>" + scss.replace(/<\/style/gi, "<\\/style") + "</style>" : "") + sroot.innerHTML
      var activeEls = tpl.content.querySelectorAll("script,noscript,iframe,object,embed,base")
      for (var q3 = 0; q3 < activeEls.length; q3++) activeEls[q3].remove()
      var inShadow = tpl.content.querySelectorAll("*")
      for (var q4 = 0; q4 < inShadow.length; q4++) {
        var sat = inShadow[q4].attributes
        for (var q5 = sat.length - 1; q5 >= 0; q5--) {
          var sn = sat[q5].name.toLowerCase()
          if (isOnAttr(sn) || (/href$|src$|action$/.test(sn) && /^\s*javascript:/i.test(sat[q5].value))) inShadow[q4].removeAttribute(sat[q5].name)
        }
      }
      clone[sh].insertBefore(tpl, clone[sh].firstChild)
      shadowHosts.push(host.localName)
    } catch (e) {
      warnings.push("a shadow root could not be copied (<" + host.localName + ">)")
    }
  }
  if (shadowHosts.length) warnings.push("copied " + shadowHosts.length + " shadow root(s) as-is (<" + shadowHosts.slice(0, 3).join(">, <") + ">): URLs inside were not rewritten")

  var liveIndex = new Map()
  for (var li = 0; li < live.length; li++) liveIndex.set(live[li], li)

  // focus cannot be frozen: mark the focused element (and its ancestors, for :focus-within); the CSS
  // gets [data-loupe-focus…] alternatives of every :focus / :focus-visible / :focus-within selector
  var active = doc.activeElement
  if (active && active !== doc.body && active !== doc.documentElement) {
    var ai = liveIndex.get(active)
    if (ai !== undefined && keep[ai]) {
      var visible = false
      try {
        visible = active.matches(":focus-visible")
      } catch (e) {}
      clone[ai].setAttribute("data-loupe-focus", visible ? "visible" : "")
      for (var anc = active; anc; anc = anc.parentElement) {
        var ancI = liveIndex.get(anc)
        if (ancI !== undefined && keep[ancI]) clone[ancI].setAttribute("data-loupe-focus-within", "")
      }
    }
  }

  // ── 5. adopted stylesheets, freeze style, frame attributes ───────────────────────────────────
  var head = cloneRoot.querySelector("head")
  if (!head) {
    head = inert.createElement("head")
    cloneRoot.insertBefore(head, cloneRoot.firstChild)
  }
  if (!head.querySelector("meta[charset]")) {
    var mc = inert.createElement("meta")
    mc.setAttribute("charset", "utf-8")
    head.insertBefore(mc, head.firstChild)
  }
  var adopted = doc.adoptedStyleSheets || []
  for (var ad = 0; ad < adopted.length; ad++) {
    try {
      var atok = "__loupe_sty_" + styles.length + "__"
      styles.push({ token: atok, css: serializeRules(adopted[ad]) })
      var ast = inert.createElement("style")
      ast.setAttribute("data-loupe-adopted", "")
      ast.textContent = atok
      head.appendChild(ast)
    } catch (e) {
      warnings.push("an adopted stylesheet could not be read")
    }
  }

  var vhPx = opts.viewportHeight / 100
  var freeze = inert.createElement("style")
  freeze.id = "loupe-freeze"
  freeze.textContent =
    ":root{--loupe-vh:" +
    vhPx +
    "px}\n" +
    "*,*::before,*::after{animation-duration:0s!important;animation-delay:0s!important;transition:none!important;caret-color:transparent!important}\n" +
    "html,body,*{scroll-behavior:auto!important}\n" +
    // captured with hidden scrollbars (headless): no classic-scrollbar gutters in the board either
    "*{scrollbar-width:none!important}*::-webkit-scrollbar{display:none!important}\n" +
    (opts.freezeCss || "")
  head.appendChild(freeze)

  cloneRoot.setAttribute("data-loupe-frame", opts.frameId)
  cloneRoot.setAttribute("data-loupe-vh", String(opts.viewportHeight))

  // ── 6. frame shape: full page, viewport, or an expanded inner scroller ───────────────────────
  // A full-page frame is rendered with the viewport set to the whole frame height while vh units stay
  // pinned to the capture viewport. So: a fixed overlay that covers the viewport (a sheet + scrim on a
  // page that still scrolls) makes a viewport frame — stretched over a tall frame it would show a state
  // the app never shows; a page whose content scrolls inside an overlay/panel (body locked) grows by
  // that scroller's hidden height; viewport-tall sticky/fixed rails are stretched to the frame height.
  var se = doc.scrollingElement || doc.documentElement
  var ih = window.innerHeight
  var iw = window.innerWidth
  // mobile emulation widens the layout viewport when the page is wider than the screen (and phones
  // then zoom the whole page out): a real layout bug, worth saying out loud
  if (opts.viewportWidth && iw > opts.viewportWidth + 1) {
    warnings.push("the page is wider than the " + opts.viewportWidth + " px viewport (layout viewport " + iw + " × " + ih + "): horizontal overflow — phones zoom the page out")
  }
  var ovH = getComputedStyle(doc.documentElement).overflowY
  var ovB = doc.body ? getComputedStyle(doc.body).overflowY : "visible"
  var vpOverflow = ovH !== "visible" ? ovH : ovB
  var scrolls = se.scrollHeight > ih + 4 && vpOverflow !== "hidden" && vpOverflow !== "clip"
  var mode = opts.fullPage === true || opts.fullPage === false || opts.fullPage === "inner" ? opts.fullPage : null
  var overlayCase = mode === null && scrolls && !!opts.overlay
  var fullPage = false
  var contentHeight = ih
  if (mode === true) {
    fullPage = true
    contentHeight = Math.max(se.scrollHeight, ih)
  } else if (mode === null && scrolls && !overlayCase) {
    fullPage = true
    contentHeight = se.scrollHeight
  }

  function describe(el) {
    var cls = (el.getAttribute("class") || "").split(/\s+/).filter(Boolean).slice(0, 3)
    return el.localName + (cls.length ? "." + cls.join(".") : "")
  }

  /** The visible scroll container with the most hidden content (≥ half the viewport tall). */
  function innerScroller(force) {
    var pool = null
    if (opts.scroller) {
      try {
        var pick = doc.querySelector(opts.scroller)
        if (pick) pool = [pick]
        else warnings.push("scroller \"" + opts.scroller + "\" not found")
      } catch (e) {
        warnings.push("invalid scroller selector: " + opts.scroller)
      }
    }
    var best = null
    var bestExtra = 24
    var list = pool || live
    for (var x = 0; x < list.length; x++) {
      var el = list[x]
      var ix = pool ? liveIndex.get(el) : x
      if (ix === undefined || !keep[ix] || el === doc.documentElement || el === doc.body) continue
      var extra = el.scrollHeight - el.clientHeight
      if (extra <= bestExtra || el.clientHeight < ih * 0.5) continue
      var cs = getComputedStyle(el)
      if (!/(auto|scroll|overlay)/.test(cs.overflowY) || cs.visibility === "hidden") continue
      var r = el.getBoundingClientRect()
      if (r.width < iw * 0.4 || r.bottom <= 0 || r.top >= ih) continue
      // a state that scrolled the list on purpose wants that viewport, not the expanded list
      if (!force && el.scrollTop > 1) continue
      best = { i: ix, el: el, extra: extra }
      bestExtra = extra
    }
    return best
  }

  var expanded = null
  if (!fullPage && mode !== false && (mode === "inner" || !scrolls || overlayCase)) {
    expanded = innerScroller(mode === "inner")
    if (expanded) {
      fullPage = true
      contentHeight = ih + expanded.extra
      clone[expanded.i].setAttribute("data-loupe-expand", String(Math.round(expanded.extra)))
      clone[expanded.i].removeAttribute("data-loupe-scroll") // the expanded list starts at its top
      warnings.push("expanded an inner scroller by " + Math.round(expanded.extra) + " px (" + describe(expanded.el) + ")")
    } else if (mode === "inner") warnings.push("fullPage \"inner\": no scroll container with hidden content was found")
  }
  if (overlayCase) {
    warnings.push(
      expanded
        ? "a fixed overlay covers the viewport (" + opts.overlay + "): its scroller was expanded instead of the page"
        : "a fixed overlay covers the viewport (" + opts.overlay + "): captured as a viewport frame (fullPage: true overrides)",
    )
  }
  var height = fullPage ? Math.min(Math.max(contentHeight, ih), opts.maxFrameHeight) : ih

  // rails and other fixed boxes in a frame taller than the viewport
  if (height > ih + 4) {
    var rails = []
    var fixedBoxes = []
    for (var rx = 0; rx < live.length; rx++) {
      if (!keep[rx]) continue
      var rel = live[rx]
      if (rel === doc.documentElement || rel === doc.body || !body || !body.contains(rel)) continue
      var rcs = getComputedStyle(rel)
      var pos = rcs.position
      if (pos !== "fixed" && pos !== "sticky") continue
      if (rcs.display === "none" || rcs.visibility === "hidden") continue
      var rr = rel.getBoundingClientRect()
      if (rr.width < 1 || rr.height < 1) continue
      var tall = rr.top <= 1 && rr.height >= ih - 2 && rr.height <= ih + 2
      if (tall && (pos === "fixed" || rr.width < iw * 0.6) && opts.stretchRails !== false) {
        var rst = (clone[rx].getAttribute("style") || "").trim()
        clone[rx].setAttribute("style", (rst && !/;\s*$/.test(rst) ? rst + ";" : rst) + "height:" + height + "px !important;max-height:none !important")
        rails.push(describe(rel))
      } else if (pos === "fixed" && rr.bottom > 0 && rr.top < ih) fixedBoxes.push(describe(rel))
    }
    if (rails.length) warnings.push("stretched " + rails.length + " viewport-tall rail" + (rails.length > 1 ? "s" : "") + " to the frame height (" + rails.slice(0, 2).join(", ") + ")")
    if (fixedBoxes.length && !expanded) warnings.push(fixedBoxes.length + " fixed element" + (fixedBoxes.length > 1 ? "s" : "") + " laid out against the full frame height, not the viewport (" + fixedBoxes.slice(0, 3).join(", ") + ")")
  }

  var dt = doc.doctype
  var doctype = dt ? "<!DOCTYPE " + dt.name + (dt.publicId ? ' PUBLIC "' + dt.publicId + '"' : "") + (dt.systemId ? (dt.publicId ? "" : " SYSTEM") + ' "' + dt.systemId + '"' : "") + ">" : "<!DOCTYPE html>"

  return {
    html: doctype + "\n" + cloneRoot.outerHTML,
    baseURL: doc.baseURI,
    resources: resources,
    styles: styles,
    instances: instanceDrafts,
    fullPage: fullPage,
    scrolls: scrolls,
    height: Math.round(height),
    /** the height the content needs (uncapped): document or expanded scroller */
    contentHeight: Math.round(Math.max(contentHeight, ih)),
    expanded: !!expanded,
    documentTitle: doc.title || "",
    elements: counter,
    fibers: useFibers,
    ownerMode: ownerMode,
    devSource: devSource,
    warnings: warnings,
  }
})
