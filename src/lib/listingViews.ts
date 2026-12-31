import type { SupabaseClient } from '@supabase/supabase-js'

/**
 * Per-listing view counts. Counted server-side in /api/visitor-webhook, where
 * bots are already told apart, and shown to admins only. Table, counting
 * function and totals view: `listing_views` in supabase/schema.sql.
 */
export type ListingType = 'partnership' | 'seeker' | 'aircraft'

export type ListingViewTotals = { total: number; last7: number; last30: number }

const UUID = '([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})'
const ROUTES: [ListingType, RegExp][] = [
  ['seeker', new RegExp(`^/partnerships/seeking/${UUID}/?$`, 'i')],
  ['partnership', new RegExp(`^/partnerships/${UUID}/?$`, 'i')],
  ['aircraft', new RegExp(`^/aircraft/listing/${UUID}/?$`, 'i')],
]

/** The listing a page path belongs to, or null when it is not a listing page. */
export function parseListingPath(path: unknown): { type: ListingType; id: string } | null {
  if (typeof path !== 'string') return null
  for (const [type, re] of ROUTES) {
    const m = path.match(re)
    if (m) return { type, id: m[1].toLowerCase() }
  }
  return null
}

export function listingPath(type: ListingType, id: string): string {
  if (type === 'aircraft') return `/aircraft/listing/${id}`
  return type === 'seeker' ? `/partnerships/seeking/${id}` : `/partnerships/${id}`
}

/**
 * Add one view. The database function ignores unknown listings and a poster
 * looking at their own listing. Never throws: a missing count must not break
 * the visitor beacon.
 */
export async function recordListingView(
  admin: SupabaseClient,
  target: { type: ListingType; id: string },
  viewerId: string | null
): Promise<void> {
  try {
    const { error } = await admin.rpc('record_listing_view', {
      p_type: target.type,
      p_id: target.id,
      p_viewer: viewerId,
    })
    if (error) console.error('[listing-views] not counted:', error.message)
  } catch (e) {
    console.error('[listing-views] not counted:', e instanceof Error ? e.message : 'unknown error')
  }
}

/** Totals for one listing, or null when they can't be read. */
export async function getListingViews(
  admin: SupabaseClient,
  type: ListingType,
  id: string
): Promise<ListingViewTotals | null> {
  const { data, error } = await admin
    .from('listing_view_totals')
    .select('total, last7, last30')
    .eq('listing_type', type)
    .eq('listing_id', id)
    .maybeSingle()
  if (error) return null
  return data ?? { total: 0, last7: 0, last30: 0 }
}
