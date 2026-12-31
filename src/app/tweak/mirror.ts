/** Mirror sections (TokenSet.mirror): a token set's own copy of a screens section (no imports: the store
 *  and the page layout both use it). */
import type { TokenSet } from "../../shared/types"

/** Mirror node ids: "<id>~<set id>" (the node's frame id stays the frame's: thumbnails, census, comments). */
export const MIRROR_SEP = "~"

/** Token sets that add sections to screens pages: a relayout is due when this changes. */
export function mirrorSignature(sets: readonly TokenSet[]): string {
  return sets
    .filter((t) => t.mirror)
    .map((t) => `${t.id}\u0000${t.name}\u0000${t.mirror!.page}\u0000${t.mirror!.section}`)
    .join("\u0001")
}
