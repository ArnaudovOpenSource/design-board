/**
 * Colour ROLES of the Tweak panel: curated, grouped handles over the tokens a person would otherwise
 * have to find one by one. A role has a base token (the swatch), tokens that take the same value, and
 * derived tokens whose value follows the base.
 *
 * Derived shades keep the SHIPPED relationship: a derived token keeps its captured lightness offset,
 * chroma ratio and hue offset from the base (OKLCH). The rail's hover stays "one step up the rail"
 * whatever colour the rail becomes, in light and dark alike, without hand-tuned formulas. A derived value
 * set by hand is "pinned" (TokenSet.tweak.pinned) and base changes leave it alone.
 *
 * The mapping follows the usual shadcn/ui token names. Tokens a project does not have are skipped, and a
 * role whose base is missing is hidden.
 */
import type { TokensFile, TokenSet } from "../../shared/types"
import { normalizeColor, parseColor, toOklch } from "../../shared/color"
import { resolveToken, tokenMap } from "../lib/overrides"

export interface RoleDef {
  id: string
  group: string
  label: string
  /** what it paints, in plain words */
  hint: string
  base: string
  /** take the base value as is */
  same?: string[]
  /** follow the base, keeping the shipped offset */
  derived?: { name: string; label: string }[]
}

export const ROLE_GROUPS = ["Sidebar", "Page", "Surfaces", "Brand", "Text"] as const

export const ROLES: RoleDef[] = [
  // Sidebar
  {
    id: "sidebar-base",
    group: "Sidebar",
    label: "Base",
    hint: "The rail behind the navigation",
    base: "--sidebar",
    derived: [
      { name: "--sidebar-accent", label: "Hover" },
      { name: "--sidebar-border", label: "Border" },
    ],
  },
  { id: "sidebar-active", group: "Sidebar", label: "Active plate", hint: "The plate behind the current page", base: "--sidebar-primary", derived: [{ name: "--sidebar-primary-foreground", label: "Text on plate" }] },
  {
    id: "sidebar-text",
    group: "Sidebar",
    label: "Text",
    hint: "Labels and icons on the rail",
    base: "--sidebar-foreground",
    same: ["--sidebar-accent-foreground", "--sidebar-ring"],
  },

  // Page
  { id: "page-bg", group: "Page", label: "Background", hint: "The page behind everything", base: "--background" },
  { id: "page-muted", group: "Page", label: "Sub-background", hint: "Muted bands, inputs at rest, quiet fills", base: "--muted" },
  { id: "page-secondary", group: "Page", label: "Secondary", hint: "Secondary buttons, chips, tracks", base: "--secondary", derived: [{ name: "--secondary-foreground", label: "Text" }] },

  // Surfaces
  { id: "surface-card", group: "Surfaces", label: "Cards", hint: "Cards and panels", base: "--card" },
  { id: "surface-popover", group: "Surfaces", label: "Popovers", hint: "Menus, dialogs and popovers", base: "--popover" },
  { id: "surface-border", group: "Surfaces", label: "Borders", hint: "Hairlines around cards, fields and dividers", base: "--border", derived: [{ name: "--input", label: "Field edge" }] },

  // Brand
  { id: "brand-primary", group: "Brand", label: "Primary", hint: "Main buttons, links, selected states", base: "--primary", same: ["--brand"], derived: [{ name: "--ring", label: "Focus ring" }] },
  { id: "brand-accent", group: "Brand", label: "Accent", hint: "Highlights, hovers, the second colour", base: "--accent", derived: [{ name: "--accent-foreground", label: "Text" }] },

  // Text
  { id: "text-ink", group: "Text", label: "Ink", hint: "Headings and body text", base: "--foreground", same: ["--card-foreground", "--popover-foreground"] },
  { id: "text-secondary", group: "Text", label: "Secondary", hint: "Descriptions and secondary labels", base: "--muted-foreground" },
]

/** The roles a project's tokens support (base present; missing same/derived tokens dropped). */
export function rolesFor(tokens: TokensFile | null): RoleDef[] {
  if (!tokens) return []
  const map = tokenMap(tokens)
  return ROLES.filter((r) => map.has(r.base)).map((r) => ({
    ...r,
    same: r.same?.filter((n) => map.has(n)),
    derived: r.derived?.filter((d) => map.has(d.name)),
  }))
}

export function roleTokens(r: RoleDef): string[] {
  return [r.base, ...(r.same ?? []), ...(r.derived ?? []).map((d) => d.name)]
}

// ── values ───────────────────────────────────────────────────────────────────────────────────────

/** The captured (shipped) value of a token for a theme, as a hex colour when it is one. */
export function shippedValue(name: string, theme: string, tokens: TokensFile | null): string {
  const v = resolveToken(name, theme, tokens, null).value
  return normalizeColor(v) ?? v
}

/** The value under the set (override, else shipped). */
export function setValue(name: string, theme: string, tokens: TokensFile | null, set: TokenSet | null): string {
  const o = set?.overrides?.[theme]?.[name]
  if (o != null && o !== "") return normalizeColor(o) ?? o
  return shippedValue(name, theme, tokens)
}

export function isSet(name: string, theme: string, set: TokenSet | null): boolean {
  const o = set?.overrides?.[theme]?.[name]
  return o != null && o !== ""
}

const finite = (v: number) => (Number.isFinite(v) ? v : 0)

/**
 * The value `derivedName` takes for a new base: the shipped derived colour moved by how the base moved
 * (OKLCH lightness offset, chroma ratio, hue offset), alpha kept. Falls back to the new base.
 */
export function deriveValue(baseName: string, derivedName: string, newBase: string, theme: string, tokens: TokensFile | null): string {
  const b0 = toOklch(shippedValue(baseName, theme, tokens))
  const d0css = shippedValue(derivedName, theme, tokens)
  const d0 = toOklch(d0css)
  const nb = toOklch(newBase)
  if (!b0 || !d0 || !nb) return newBase
  const alpha = parseColor(d0css)?.a ?? 1
  const l = Math.min(0.995, Math.max(0.005, nb[0] + (d0[0] - b0[0])))
  const c = b0[1] > 0.012 ? d0[1] * (nb[1] / b0[1]) : nb[1] > 0.012 ? Math.max(d0[1], nb[1] * 0.6) : d0[1]
  // hue: a grey base gives no direction — take the new base's hue (or keep the derived one's)
  const h = b0[1] > 0.012 && d0[1] > 0.012 ? d0[2] + (nb[2] - b0[2]) : nb[1] > 0.012 ? nb[2] : d0[2]
  const css = `oklch(${finite(l)} ${Math.max(0, Math.min(0.37, finite(c)))} ${((finite(h) % 360) + 360) % 360}${alpha < 1 ? ` / ${alpha}` : ""})`
  return normalizeColor(css) ?? newBase
}

export function isHexColor(v: string): boolean {
  return /^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(v.trim())
}
