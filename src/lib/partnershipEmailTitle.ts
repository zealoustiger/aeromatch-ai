/**
 * Heading for a partnership card in an alert email. Aggregated posts often
 * carry the literal make/model "Unknown", which used to print as "Unknown
 * Unknown" — fall back to the post's own headline, then to an honest generic.
 */
export function partnershipEmailTitle(row: {
  title?: string | null
  make: string | null
  model: string | null
  year: number | null
}): string {
  const known = (v: string | null) => (v && !/^unknown$/i.test(v.trim()) ? v.trim() : null)
  const make = known(row.make)
  const model = known(row.model)
  if (make || model) return [row.year, make, model].filter(Boolean).join(' ')
  return row.title?.trim() || 'Aircraft partnership'
}
