/** `model` on a partnership alert target is a comma-joined multi-select (e.g.
 *  "172,182"), same shape `/partnerships`'s own filter uses — split it into
 *  clean, trimmed tokens. Exported so alert matching (`alertMatchCounts.ts`,
 *  the digest cron) and the browse page's own filter share one definition,
 *  and so it's unit-testable without pulling in Supabase/Next imports. */
export function parsePartnershipModelList(model: string | undefined): string[] {
  if (!model) return []
  return model.split(',').map((m) => m.trim()).filter(Boolean)
}

/** Applies a partnership target's `model` field to a query with the exact same
 *  exact-match OR semantics `/partnerships`'s own filter uses (single `.eq`,
 *  multiple `.in`) — `partnerships.model` is a plain column, unlike aircraft's
 *  `avionics text[]`, so no async classify/narrowing pass is needed here.
 *  Aircraft alerts use it too: `/aircraft`'s model filter has the same shape. */
export function applyModelFilter(q: any, model: string | undefined): any {
  const models = parsePartnershipModelList(model)
  if (models.length === 1) return q.eq('model', models[0])
  if (models.length > 1) return q.in('model', models)
  return q
}

/** The rest of `/partnerships`' own filters that an alert's `source_path` can carry. */
export type PartnershipAlertExtras = {
  /** Comma-joined multi-airport search; wins over a single `airport`. */
  icaos?: string[]
  /** Set instead of `icaos` when `airports` names one airport, so a radius still applies. */
  icao?: string
  shareType?: string
  maxBuyIn?: number
  maxMonthly?: number
}

export function parsePartnershipAlertExtras(params: URLSearchParams): PartnershipAlertExtras {
  const dollars = (key: string) => {
    const n = parseInt(params.get(key) ?? '', 10)
    return Number.isFinite(n) ? n : undefined
  }
  const icaos = [...new Set(parsePartnershipModelList(params.get('airports')?.toUpperCase()))]
  return {
    ...(icaos.length === 1 ? { icao: icaos[0] } : icaos.length ? { icaos } : {}),
    shareType: params.get('share_type')?.trim() || undefined,
    maxBuyIn: dollars('max_buyin'),
    maxMonthly: dollars('max_monthly'),
  }
}

/** Model, share size and budget, exactly as `partnershipsQuery.ts` applies them,
 *  so an alert only emails what its own search shows. Airports are resolved by the caller. */
export function applyPartnershipAlertFilters(q: any, target: PartnershipAlertExtras & { model?: string }): any {
  q = applyModelFilter(q, target.model)
  if (target.shareType) q = q.eq('share_type', target.shareType)
  if (target.maxMonthly !== undefined) q = q.lte('monthly_fixed', target.maxMonthly)
  if (target.maxBuyIn !== undefined) q = q.lte('buy_in_price', target.maxBuyIn)
  return q
}
