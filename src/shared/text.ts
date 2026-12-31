/**
 * Text that people type on a shared board reaches other people's screens and the owner's terminal
 * (`design-board inbox`, and through it the agent's context). Control characters there can rewrite terminal
 * lines, plant OSC 8 links or OSC 52 clipboard writes, and bidi overrides can make text read
 * differently from what it is. These helpers strip them; newlines and tabs stay.
 */

/** C0 controls except \t and \n, DEL, C1 controls, and the bidi embedding / override / isolate marks. */
const UNSAFE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f‪-‮⁦-⁩]/g

/** Multi-line text (comments, notes, descriptions): unsafe characters removed, \r\n → \n. */
export function cleanText(s: string): string {
  return s.replace(/\r\n?/g, "\n").replace(UNSAFE, "")
}

/** Single-line text (names, titles): every control character, newlines included, becomes a space. */
export function cleanLine(s: string): string {
  return s.replace(/[\t\n\r]/g, " ").replace(UNSAFE, "")
}

/** For terminal output: anything (including older board.json data) through cleanText. */
export function safeForTerminal(v: unknown): string {
  return cleanText(String(v ?? ""))
}
