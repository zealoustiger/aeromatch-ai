/** The rest of `/partnerships/seeking`'s filters that an alert's `source_path` can carry. */
export type SeekerAlertExtras = {
  ratings?: string[]
  shareType?: string
  minHours?: number
}

const splitList = (raw: string | null | undefined): string[] => [
  ...new Set((raw ?? '').split(',').map((v) => v.trim()).filter(Boolean)),
]

export function parseSeekerAlertExtras(params: URLSearchParams): SeekerAlertExtras {
  const ratings = splitList(params.get('rating'))
  const hours = parseInt(params.get('min_hours') ?? '', 10)
  return {
    ratings: ratings.length ? ratings : undefined,
    shareType: params.get('share_type')?.trim() || undefined,
    minHours: Number.isFinite(hours) && hours > 0 ? hours : undefined,
  }
}

/** Make, rating, share type and hours, exactly as `seekersQuery.ts` applies them, so an
 *  alert only emails pilots its own search shows. Model and airports are matched by the
 *  caller; like the page, a chosen airport replaces the state. */
export function applySeekerAlertFilters(
  q: any,
  target: SeekerAlertExtras & { make?: string; state?: string; icaos?: string[] }
): any {
  const makes = splitList(target.make)
  if (makes.length) q = q.overlaps('preferred_makes', makes)
  if (target.ratings?.length) q = q.overlaps('ratings_held', target.ratings)
  if (target.shareType) q = q.contains('preferred_share_types', [target.shareType])
  if (target.minHours !== undefined) q = q.gte('total_hours', target.minHours)
  if (target.state && !target.icaos?.length) q = q.eq('state', target.state)
  return q
}
