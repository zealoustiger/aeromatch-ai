/**
 * Decide what one import run may write for each scraped partnership ad.
 *
 * New and still-hidden ads get the full scraped row. Once someone has published
 * (or closed) an ad, its status and any hand corrections belong to the site, so
 * a run only records that the ad was seen again.
 *
 * @param {Array<{source: string, source_id: string}>} payload scraped rows
 * @param {Array<{id: string, source: string, source_id: string, status: string}>} existing
 */
export function splitReviewed(payload, existing) {
  const reviewed = new Map(
    existing.filter((r) => r.status !== 'admin').map((r) => [`${r.source}:${r.source_id}`, r.id]),
  )
  const write = []
  const seenIds = []
  for (const row of payload) {
    const id = reviewed.get(`${row.source}:${row.source_id}`)
    if (id) seenIds.push(id)
    else write.push(row)
  }
  return { write, seenIds }
}
