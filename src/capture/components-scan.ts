/**
 * Scan the project's source for React component definitions.
 * Returns component name → source files (relative to projectRoot), e.g. "TaskCard" → ["components/task-card.tsx"].
 * Recognises: function declarations, arrow/function const assignments, forwardRef/memo wrappers,
 * default exports, class components — for PascalCase names only.
 */
import { readFile } from "node:fs/promises"
import { join, sep } from "node:path"
import { glob } from "tinyglobby"
import type { ResolvedConfig } from "../shared/types"

const PATTERNS: RegExp[] = [
  // export default function X(  /  export default async function X<T>(
  /\bexport\s+default\s+(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*[<(]/g,
  // function X(  /  export function X<T>(
  /\bfunction\s*\*?\s+([A-Za-z_$][\w$]*)\s*[<(]/g,
  // const X = forwardRef(  /  const X = React.memo<Props>(
  /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=;]{1,200})?=\s*(?:React\.)?(?:forwardRef|memo)\s*(?:<[^()]*>)?\s*\(/g,
  // const X = (props) => …  /  const X: FC<P> = async ({…}) =>  /  const X = function (…)  /  const X = props =>
  /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=;]{1,200})?=\s*(?:async\s+)?(?:\(|function\b|[A-Za-z_$][\w$]*\s*=>)/g,
  // class X extends React.PureComponent
  /\bclass\s+([A-Za-z_$][\w$]*)\s+extends\s+(?:React\.)?(?:Pure)?Component\b/g,
]

/** PascalCase with at least one lowercase letter (not a CONSTANT). */
function isComponentName(n: string): boolean {
  return /^[A-Z][A-Za-z0-9]*$/.test(n) && /[a-z]/.test(n)
}

/** Component names defined in one source text. */
export function componentNames(source: string): Set<string> {
  // strip comments so commented-out code does not count
  const src = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:\\])\/\/.*$/gm, "$1")
  const out = new Set<string>()
  for (const re of PATTERNS) {
    re.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = re.exec(src))) if (isComponentName(m[1])) out.add(m[1])
  }
  return out
}

export async function scanComponents(config: ResolvedConfig): Promise<Map<string, string[]>> {
  const spec = config.components
  const result = new Map<string, string[]>()
  if (!spec?.scan?.length) return result
  const files = await glob(spec.scan, {
    cwd: config.projectRoot,
    ignore: [...(spec.ignore ?? []), "**/node_modules/**", "**/.next/**", "**/dist/**", "**/.loupe/**"],
    onlyFiles: true,
    absolute: false,
  })
  const byName = new Map<string, Set<string>>()
  await Promise.all(
    files.map(async (rel) => {
      let text: string
      try {
        text = await readFile(join(config.projectRoot, rel), "utf8")
      } catch {
        return
      }
      const file = rel.split(sep).join("/")
      for (const name of componentNames(text)) {
        let set = byName.get(name)
        if (!set) byName.set(name, (set = new Set()))
        set.add(file)
      }
    }),
  )
  for (const name of [...byName.keys()].sort()) result.set(name, [...byName.get(name)!].sort())
  return result
}
