/** Turn a paragraph into short bullets. Pure display helper. */
export function toBullets(text: string | null | undefined, max = 4): string[] {
  if (!text) return []
  const lines = text
    .split(/\n+/)
    .map((l) => l.replace(/^\s*(?:[-•*]|\d+[.)])\s+/, '').trim())
    .filter(Boolean)
  // Already written as a list: keep it.
  if (lines.length > 1) return lines.slice(0, max)
  // Split on sentence ends, but not inside numbers ("5.5 SM") or after short abbreviations ("approx. 5").
  const parts = text
    .split(/(?<=[a-z0-9)%"’'][.!?])\s+(?=[A-Z0-9"“(])/)
    .map((s) => s.trim())
    .filter(Boolean)
  return parts.slice(0, max)
}
