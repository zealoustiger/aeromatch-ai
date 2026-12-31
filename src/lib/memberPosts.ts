/**
 * Real members' own posts lead the cards in every alert email, ahead of demo
 * personas and listings imported from other sites (Brian, 2026-12-30:
 * "Feature/highlight real postings whenever you can").
 *
 * Only the order changes. Which listings match, and the counts in the email,
 * stay exactly what the alert's search returns.
 */

/** Contact domains used only by hand-seeded demo listings; keep in step with
 *  `seedProfiles.ts`, whose path-alias imports the test runner can't load. */
const DEMO_DOMAINS = ['@example.com', '@aeromatch-demo.com']

/** Candidates to read before picking cards, so an older member post isn't cut
 *  off by newer imported ones. */
export const MEMBER_POOL = 60

type PostRow = {
  poster_id?: string | null
  source_url?: string | null
  contact_email?: string | null
}

export function isMemberPost(row: PostRow): boolean {
  if (!row.poster_id) return false
  const email = (row.contact_email ?? '').trim().toLowerCase()
  const team = (process.env.ADMIN_EMAILS ?? '').split(',').map((e) => e.trim().toLowerCase())
  if (email && team.includes(email)) return false
  return row.source_url != null || !DEMO_DOMAINS.some((d) => email.endsWith(d))
}

/** Member posts first, newest first within each group. */
export function memberPostsFirst<T extends PostRow>(rows: T[], postedAt: (row: T) => string | null | undefined): T[] {
  const time = (row: T) => Date.parse(postedAt(row) ?? '') || 0
  return [...rows].sort((a, b) => Number(isMemberPost(b)) - Number(isMemberPost(a)) || time(b) - time(a))
}

/** The same rule for finished cards, e.g. aircraft and partnerships together. */
export function memberCardsFirst<T extends { memberPost?: boolean }>(cards: T[]): T[] {
  return [...cards.filter((c) => c.memberPost), ...cards.filter((c) => !c.memberPost)]
}
