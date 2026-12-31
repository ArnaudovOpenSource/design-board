// Design Board — census of a frozen frame (render pass): computed styles of every visible element, keyed by
// data-loupe-id. Plain JS (runs in the render page). Output rows follow the CensusRow contract.
(function loupeCensus(opts) {
  "use strict"
  var W = opts.width
  var H = opts.height

  // ── colors → lowercase #rrggbb / #rrggbbaa (Chrome may return rgb(), oklch(), oklab(), color(srgb …)) ──
  var cv = document.createElement("canvas")
  cv.width = cv.height = 1
  var cx = cv.getContext("2d", { willReadFrequently: true })
  var cache = new Map()
  function hex2(n) {
    n = Math.max(0, Math.min(255, Math.round(n)))
    return (n < 16 ? "0" : "") + n.toString(16)
  }
  function alphaOf(s) {
    return s.slice(-1) === "%" ? parseFloat(s) / 100 : parseFloat(s)
  }
  function norm(v) {
    if (!v) return null
    var hit = cache.get(v)
    if (hit !== undefined) return hit
    var out = null
    var low = v.trim().toLowerCase()
    if (low === "transparent" || low === "none" || low.indexOf("url(") === 0 || low.indexOf("context-") === 0 || low === "currentcolor") {
      cache.set(v, null)
      return null
    }
    var r, g, b, a = 1
    var m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/.exec(low)
    if (m) {
      r = +m[1]
      g = +m[2]
      b = +m[3]
      if (m[4] != null) a = alphaOf(m[4])
    } else {
      var am = /\/\s*([\d.]+%?)\s*\)\s*$/.exec(low)
      if (am) a = alphaOf(am[1])
      var opaque = am ? low.replace(/\s*\/\s*[\d.]+%?\s*\)\s*$/, ")") : low
      cx.clearRect(0, 0, 1, 1)
      cx.fillStyle = "#000"
      cx.fillStyle = opaque
      cx.fillRect(0, 0, 1, 1)
      var d = cx.getImageData(0, 0, 1, 1).data
      r = d[0]
      g = d[1]
      b = d[2]
      if (d[3] < 255) a = a * (d[3] / 255)
    }
    if (!(a > 0)) out = null
    else out = "#" + hex2(r) + hex2(g) + hex2(b) + (a < 0.999 ? hex2(a * 255) : "")
    cache.set(v, out)
    return out
  }
  var COLOR_FN = /(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\([^()]*\)|#[0-9a-f]{3,8}\b/gi
  /** box-shadow with colors normalized; fully transparent layers (Tailwind's ring/inset defaults) dropped. */
  function normShadow(s) {
    var layers = s.replace(COLOR_FN, function (c) {
      return norm(c) || "#00000000"
    })
    var kept = []
    var parts = layers.split(/,(?![^(]*\))/)
    for (var q = 0; q < parts.length; q++) {
      var layer = parts[q].trim()
      if (!layer || /#[0-9a-f]{6}00\b/.test(layer)) continue
      // a layer without blur, spread or offset paints nothing
      var lens = layer.replace(/#[0-9a-f]{6,8}/g, "").replace(/inset/g, "").trim().split(/\s+/)
      var any = false
      for (var z = 0; z < lens.length; z++) if (parseFloat(lens[z])) any = true
      if (!any) continue
      kept.push(layer)
    }
    return kept.join(", ")
  }

  function px(v) {
    var n = parseFloat(v)
    return isFinite(n) ? n : 0
  }
  function num(n) {
    if (n >= 9999) return 9999
    return Math.round(n * 100) / 100
  }
  function corner(v, w, h) {
    if (!v || v === "0px") return 0
    var first = v.split(" ")[0]
    if (first.slice(-1) === "%") return num((parseFloat(first) / 100) * w)
    return num(px(first))
  }

  var SVG_SHAPES = { path: 1, circle: 1, ellipse: 1, line: 1, polygon: 1, polyline: 1, rect: 1, text: 1, tspan: 1, use: 1, textpath: 1 }
  var FORM = { input: 1, textarea: 1, select: 1 }

  // ── which custom properties an element paints from (token usage) ─────────────────────────────
  // Rules are indexed by the first class of their rightmost compound (Tailwind utilities), the rest go
  // to a generic bucket; an element tests the rules of its own classes + the generic ones. Per property
  // the cascade winner counts (!important, then layer, specificity, source order); color and font
  // properties inherit from the nearest ancestor that sets them. A reference only counts where the
  // property paints (shadcn's `* { border-color: var(--border) }` does not make every element a user of
  // --border), and rules on ::selection / scrollbars / ::backdrop never do.
  var t0 = Date.now()
  var byClass = new Map()
  var generic = []
  var ruleOrder = 0
  var layerOrder = []
  var INHERITED = { color: 1, "-webkit-text-fill-color": 1, "font-family": 1, "font-size": 1, "font-weight": 1, "line-height": 1, "letter-spacing": 1 }
  var KEEP_PSEUDO = /::?(?:before|after|marker|placeholder|file-selector-button|first-line|first-letter)\b/g
  var NEVER_PAINTS = /::(?:selection|-moz-selection|backdrop|-webkit-scrollbar[\w-]*|highlight|spelling-error|grammar-error|target-text|cue)\b/
  function group(prop) {
    if (prop.indexOf("--tw-") === 0) return "any"
    if (prop === "color" || prop === "-webkit-text-fill-color" || prop === "text-decoration-color" || prop === "text-decoration") return "text"
    if (prop.indexOf("background") === 0) return "bg"
    if (/radius/.test(prop)) return "radius"
    if (prop.indexOf("border") === 0 && /color|^border(-top|-right|-bottom|-left|-inline|-block)?(-start|-end)?$/.test(prop)) return "border"
    if (prop.indexOf("outline") === 0) return "outline"
    if (prop.indexOf("scrollbar") === 0) return "scroll"
    if (prop === "box-shadow") return "shadow"
    if (prop === "fill" || prop === "stroke") return prop
    if (prop.indexOf("font") === 0 || prop === "letter-spacing" || prop === "line-height") return "text"
    return "any"
  }
  /** Declarations that may reference tokens. Paint/inherited properties without a var() are kept too
   *  (names []): a literal `color: #123` must still win the cascade / stop inheritance. */
  function declVars(style) {
    var text = style.cssText
    if (!text) return null
    var out = []
    var anyVar = false
    var decls = text.split(/;(?![^(]*\))/)
    for (var d = 0; d < decls.length; d++) {
      var decl = decls[d]
      var c = decl.indexOf(":")
      if (c < 0) continue
      var prop = decl.slice(0, c).trim().toLowerCase()
      if (prop.indexOf("--") === 0 && prop.indexOf("--tw-") !== 0) continue // a token alias, not a use
      var val = decl.slice(c + 1)
      var g = group(prop)
      var names = []
      if (val.indexOf("var(") >= 0) {
        var re = /var\(\s*(--[\w-]+)/g
        var mm
        while ((mm = re.exec(val))) if (mm[1].indexOf("--tw-") !== 0 && mm[1].indexOf("--loupe-") !== 0 && names.indexOf(mm[1]) < 0) names.push(mm[1])
      }
      if (!names.length) {
        // inherit / unset … are transparent; other literals only matter for paint and inherited properties
        if (g === "any" || prop.indexOf("--") === 0 || /^\s*(inherit|unset|revert|revert-layer)\s*(!\s*important)?\s*$/i.test(val)) continue
      } else anyVar = true
      out.push({ p: prop, g: g, names: names, imp: /!\s*important/i.test(val) ? 1 : 0 })
    }
    return out.length && (anyVar || out.length) ? out : null
  }
  function splitTop(s) {
    var parts = []
    var depth = 0
    var last = 0
    for (var q = 0; q < s.length; q++) {
      var ch = s[q]
      if (ch === "\\") {
        q++
        continue
      }
      if (ch === "(" || ch === "[") depth++
      else if (ch === ")" || ch === "]") depth--
      else if (ch === "," && depth === 0) {
        parts.push(s.slice(last, q))
        last = q + 1
      }
    }
    parts.push(s.slice(last))
    return parts.map(function (p) {
      return p.trim()
    })
  }
  function lastClass(sel) {
    // rightmost compound: after the last combinator outside () and []
    var depth = 0
    var start = 0
    for (var q = 0; q < sel.length; q++) {
      var ch = sel[q]
      if (ch === "\\") {
        q++
        continue
      }
      if (ch === "(" || ch === "[") depth++
      else if (ch === ")" || ch === "]") depth--
      else if (depth === 0 && (ch === " " || ch === ">" || ch === "+" || ch === "~")) start = q + 1
    }
    var m = /\.((?:\\.|[\w-])+)/.exec(sel.slice(start))
    return m ? m[1].replace(/\\(.)/g, "$1") : null
  }
  /** a rough specificity: ids, classes/attributes/pseudo-classes, types (:where() counts nothing) */
  function specificity(sel) {
    var s = sel.replace(/:where\((?:[^()]|\([^()]*\))*\)/g, "").replace(/\\./g, "x")
    var a = (s.match(/#[\w-]+/g) || []).length
    var b = (s.match(/\.[\w-]+|\[[^\]]*\]|:(?!:)(?!is\(|not\(|has\(|where\()[\w-]+/g) || []).length
    var c = (s.replace(/\[[^\]]*\]/g, "").match(/(?:^|[\s>+~(,])[a-z][\w-]*/gi) || []).length
    return a * 10000 + b * 100 + c
  }
  function addRule(sel, decls, layer) {
    var parts = splitTop(sel)
    for (var p = 0; p < parts.length; p++) {
      if (NEVER_PAINTS.test(parts[p])) continue
      var s1 = parts[p].replace(KEEP_PSEUDO, "").trim() || "*"
      var entry = { sel: s1, decls: decls, layer: layer, spec: specificity(s1), order: ruleOrder++, bad: false }
      var cls = lastClass(s1)
      if (cls) {
        var arr = byClass.get(cls)
        if (arr) arr.push(entry)
        else byClass.set(cls, [entry])
      } else generic.push(entry)
    }
  }
  function nested(sel, parent) {
    return splitTop(sel)
      .map(function (s) {
        return s.indexOf("&") >= 0 ? s.replace(/&/g, ":is(" + parent + ")") : ":is(" + parent + ") " + s
      })
      .join(", ")
  }
  function layerRank(name) {
    var top = String(name || "").split(".")[0]
    var i = layerOrder.indexOf(top)
    if (i < 0) {
      layerOrder.push(top)
      i = layerOrder.length - 1
    }
    return i
  }
  var UNLAYERED = 1e6
  function walk(rules, parent, layer, depth) {
    if (!rules || depth > 12) return
    for (var r = 0; r < rules.length; r++) {
      var rule = rules[r]
      try {
        var kind = rule.constructor && rule.constructor.name
        if (rule.type === 1) {
          var sel = parent ? nested(rule.selectorText, parent) : rule.selectorText
          var v = declVars(rule.style)
          if (v) addRule(sel, v, layer)
          if (rule.cssRules && rule.cssRules.length) walk(rule.cssRules, sel, layer, depth + 1)
        } else if (rule.type === 4) {
          if (window.matchMedia(rule.media.mediaText).matches) walk(rule.cssRules, parent, layer, depth + 1)
        } else if (rule.type === 12) {
          if (CSS.supports(rule.conditionText)) walk(rule.cssRules, parent, layer, depth + 1)
        } else if (kind === "CSSLayerStatementRule") {
          for (var ln = 0; ln < rule.nameList.length; ln++) layerRank(rule.nameList[ln])
        } else if (kind === "CSSLayerBlockRule") {
          walk(rule.cssRules, parent, layer === UNLAYERED ? layerRank(rule.name) : layer, depth + 1)
        } else if (rule.cssRules) walk(rule.cssRules, parent, layer, depth + 1) // @container, @scope …
      } catch (e) {}
    }
  }
  for (var sh = 0; sh < document.styleSheets.length; sh++) {
    var sheet = document.styleSheets[sh]
    try {
      if (sheet.disabled || (sheet.media && sheet.media.mediaText && !window.matchMedia(sheet.media.mediaText).matches)) continue
      walk(sheet.cssRules, null, UNLAYERED, 0)
    } catch (e) {}
  }
  /** a beats b in the cascade (both set the same property) */
  function wins(a, b) {
    if (a.imp !== b.imp) return a.imp > b.imp
    if (a.layer !== b.layer) return a.imp ? a.layer < b.layer : a.layer > b.layer
    if (a.spec !== b.spec) return a.spec > b.spec
    return a.order > b.order
  }
  var tokenBudget = Date.now() + 2500
  var winnersMemo = new WeakMap()
  /** property → { names, imp, layer, spec, order } of the declarations that win on this element */
  function winners(el) {
    var hit = winnersMemo.get(el)
    if (hit) return hit
    var out = {}
    var cand = generic
    var list = el.classList
    if (list && list.length) {
      cand = generic.slice()
      for (var q = 0; q < list.length; q++) {
        var arr = byClass.get(list[q])
        if (arr) for (var a = 0; a < arr.length; a++) cand.push(arr[a])
      }
    }
    for (var k = 0; k < cand.length; k++) {
      var e = cand[k]
      if (e.bad) continue
      var m = false
      try {
        m = el.matches(e.sel)
      } catch (x) {
        e.bad = true
      }
      if (!m) continue
      for (var d = 0; d < e.decls.length; d++) {
        var dc = e.decls[d]
        var w = { names: dc.names, g: dc.g, imp: dc.imp, layer: e.layer, spec: e.spec, order: e.order }
        if (!out[dc.p] || wins(w, out[dc.p])) out[dc.p] = w
      }
    }
    winnersMemo.set(el, out)
    return out
  }
  var inheritMemo = new WeakMap()
  /** inherited property → names, from the element or its nearest ancestor that sets it */
  function inherited(el) {
    if (!el || el.nodeType !== 1) return {}
    var hit = inheritMemo.get(el)
    if (hit) return hit
    var own = winners(el)
    var base = inherited(el.parentElement)
    var out = null
    for (var p in INHERITED) {
      if (own[p]) {
        if (!out) out = Object.assign({}, base)
        out[p] = own[p].names
      }
    }
    out = out || base
    inheritMemo.set(el, out)
    return out
  }
  function tokenRefs(el, row, cs) {
    if (Date.now() > tokenBudget) return null
    var own = winners(el)
    var inh = inherited(el)
    var out = []
    var add = function (names) {
      for (var n = 0; n < names.length; n++) if (out.indexOf(names[n]) < 0) out.push(names[n])
    }
    var textual = !!row.t || FORM[row.tag] === 1
    // lucide-style icons paint with currentColor: the inherited text color is their stroke/fill
    var svgEl = el instanceof SVGElement
    var currentColorIcon = svgEl && (row.fill || row.stroke) && !!el.closest('[stroke="currentColor"], [fill="currentColor"]')
    var scrolls = /(auto|scroll)/.test(cs.overflowY + " " + cs.overflowX) && (el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1)
    for (var p in own) {
      if (INHERITED[p]) continue
      var g = own[p].g
      var paints =
        g === "any" ||
        (g === "text" && textual) ||
        (g === "bg" && (!!row.bg || (cs.backgroundImage && cs.backgroundImage !== "none"))) ||
        (g === "border" && (row.bw || 0) > 0) ||
        (g === "radius" && !!row.rad) ||
        (g === "outline" && cs.outlineStyle !== "none" && parseFloat(cs.outlineWidth) > 0) ||
        (g === "scroll" && scrolls) ||
        (g === "shadow" && !!row.sh) ||
        (g === "fill" && !!row.fill) ||
        (g === "stroke" && !!row.stroke)
      if (paints) add(own[p].names)
    }
    for (var ip in INHERITED) {
      var names = inh[ip]
      if (!names) continue
      var isColor = ip === "color" || ip === "-webkit-text-fill-color"
      if (textual || (isColor && currentColorIcon)) add(names)
    }
    return out.length ? out : null
  }
  var indexMs = Date.now() - t0

  var rows = []
  var effOpacity = new Map()
  var all = document.querySelectorAll("[data-loupe-id]")
  for (var i = 0; i < all.length; i++) {
    var el = all[i]
    var parent = el.parentElement
    var cs = getComputedStyle(el)
    var op = px(cs.opacity)
    if (cs.opacity === "") op = 1
    var eo = (parent && effOpacity.has(parent) ? effOpacity.get(parent) : 1) * op
    effOpacity.set(el, eo)
    if (cs.display === "none" || eo <= 0) continue
    if (cs.visibility === "hidden" || cs.visibility === "collapse") continue
    var rc = el.getBoundingClientRect()
    if (!(rc.width > 0 && rc.height > 0)) continue
    if (rc.right <= 0 || rc.bottom <= 0 || rc.left >= W || rc.top >= H) continue

    var tag = el.localName
    var row = {
      id: el.getAttribute("data-loupe-id"),
      p: parent && parent.getAttribute("data-loupe-id") != null ? parent.getAttribute("data-loupe-id") : null,
      tag: tag,
    }
    // the component that created the element (owner chain, Server Components included) when the frame
    // has that information; else the innermost instance root around it
    var ownEl = el.closest("[data-loupe-own]")
    if (ownEl) {
      var on = ownEl.getAttribute("data-loupe-own")
      if (on) row.cmp = on
    } else {
      var owner = el.closest("[data-loupe-cmp]")
      if (owner) row.cmp = owner.getAttribute("data-loupe-cmp")
    }
    row.r = [Math.round(rc.left * 10) / 10, Math.round(rc.top * 10) / 10, Math.round(rc.width * 10) / 10, Math.round(rc.height * 10) / 10]

    var own = ""
    for (var c = el.firstChild; c; c = c.nextSibling) if (c.nodeType === 3) own += c.data
    own = own.replace(/\s+/g, " ").trim()
    if (own) {
      row.t = 1
      row.tx = own.slice(0, 60)
    }
    var isSvg = el instanceof SVGElement
    var textual = !!own || FORM[tag] === 1
    if (textual) {
      var col = norm(cs.color)
      if (col) row.c = col
    }
    var bg = norm(cs.backgroundColor)
    if (bg) row.bg = bg

    var sides = ["Top", "Right", "Bottom", "Left"]
    var bw = 0
    var bc = null
    for (var s = 0; s < 4; s++) {
      var w = px(cs["border" + sides[s] + "Width"])
      var bs = cs["border" + sides[s] + "Style"]
      if (w > 0 && bs !== "none" && bs !== "hidden") {
        var sc = norm(cs["border" + sides[s] + "Color"])
        if (sc) {
          if (!bc) bc = sc
          if (w > bw) bw = w
        }
      }
    }
    if (bc) {
      row.bc = bc
      row.bw = num(bw)
    }

    if (isSvg && SVG_SHAPES[tag]) {
      var fill = norm(cs.fill)
      if (fill && px(cs.fillOpacity === "" ? "1" : cs.fillOpacity) > 0) row.fill = fill
      var stroke = norm(cs.stroke)
      if (stroke && px(cs.strokeWidth) > 0) row.stroke = stroke
    }

    if (textual) {
      row.ff = (cs.fontFamily.split(",")[0] || "").trim().replace(/^["']|["']$/g, "")
      row.fs = num(px(cs.fontSize))
      row.fw = parseInt(cs.fontWeight, 10) || 400
      row.lh = cs.lineHeight === "normal" ? null : num(px(cs.lineHeight))
      row.ls = cs.letterSpacing === "normal" ? 0 : num(px(cs.letterSpacing))
    }

    var rw = rc.width
    var rh = rc.height
    var rad = [corner(cs.borderTopLeftRadius, rw, rh), corner(cs.borderTopRightRadius, rw, rh), corner(cs.borderBottomRightRadius, rw, rh), corner(cs.borderBottomLeftRadius, rw, rh)]
    if (rad[0] || rad[1] || rad[2] || rad[3]) row.rad = rad.join(" ")

    if (cs.boxShadow && cs.boxShadow !== "none") {
      var shadow = normShadow(cs.boxShadow)
      if (shadow) row.sh = shadow
    }

    var pad = [px(cs.paddingTop), px(cs.paddingRight), px(cs.paddingBottom), px(cs.paddingLeft)]
    if (pad[0] || pad[1] || pad[2] || pad[3]) row.pad = pad.map(num).join(" ")

    var disp = cs.display
    if (/flex|grid/.test(disp)) {
      var rg = cs.rowGap === "normal" ? 0 : px(cs.rowGap)
      var cg = cs.columnGap === "normal" ? 0 : px(cs.columnGap)
      if (rg || cg) row.gap = num(rg) + " " + num(cg)
    }

    if (op < 1) row.op = num(op)

    var cls = el.getAttribute("class")
    if (cls) {
      cls = cls.trim()
      if (cls) row.cls = cls.length > 300 ? cls.slice(0, 300) : cls
    }

    var st = el.getAttribute("style")
    if (st && st.indexOf("var(") >= 0) {
      var vars = []
      var re = /var\(\s*(--[\w-]+)/g
      var mm
      while ((mm = re.exec(st))) if (vars.indexOf(mm[1]) < 0 && mm[1].indexOf("--loupe-") !== 0) vars.push(mm[1])
      if (vars.length) row.iv = vars
    }
    var tv = tokenRefs(el, row, cs)
    if (tv) row.tv = tv
    rows.push(row)
  }
  if (Date.now() > tokenBudget) console.warn("[loupe census] token references cut short after 2.5 s (index " + indexMs + " ms)")
  return rows
})
