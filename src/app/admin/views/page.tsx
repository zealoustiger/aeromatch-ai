import Link from 'next/link'
import { Eye } from 'lucide-react'
import { getAdminEmail } from '@/lib/admin-auth'
import { createAdminClient } from '@/lib/supabase-admin'
import { listingPath, type ListingType, type ListingViewTotals } from '@/lib/listingViews'
import { rankMemberFirst } from '@/lib/memberFirst'
import { isSeedProfile } from '@/lib/seedProfiles'

export const metadata = { title: 'Listing Views', robots: { index: false } }
export const dynamic = 'force-dynamic'

type Row = ListingViewTotals & {
  type: ListingType
  id: string
  title: string
  status: string
  member: boolean
}
type TotalsRow = ListingViewTotals & { listing_type: ListingType; listing_id: string }
type ListingRow = {
  id: string
  title: string | null
  status: string
  poster_id: string | null
  contact_email?: string | null
  source_url?: string | null
}

const TYPE_LABEL: Record<ListingType, string> = {
  partnership: 'Partnership',
  seeker: 'Pilot',
  aircraft: 'Plane',
}
const TABLES: { type: ListingType; table: string; cols: string }[] = [
  { type: 'partnership', table: 'partnerships', cols: 'id, title, status, poster_id, contact_email, source_url' },
  { type: 'seeker', table: 'partnership_seekers', cols: 'id, title, status, poster_id' },
  { type: 'aircraft', table: 'aircraft_for_sale', cols: 'id, title, status, poster_id' },
]
const TOP = 100

/** The most viewed listings of the last 30 days, plus every member post even at zero views. */
async function getRows(): Promise<Row[] | null> {
  const admin = createAdminClient()
  const { data: top, error } = await admin
    .from('listing_view_totals')
    .select('listing_type, listing_id, total, last7, last30')
    .order('last30', { ascending: false })
    .order('total', { ascending: false })
    .limit(TOP)
  if (error) return null

  const perType = await Promise.all(
    TABLES.map(async ({ type, table, cols }) => {
      const totals = new Map<string, ListingViewTotals>()
      for (const t of (top ?? []) as TotalsRow[]) if (t.listing_type === type) totals.set(t.listing_id, t)

      const [members, viewed] = await Promise.all([
        admin.from(table).select(cols).not('poster_id', 'is', null).eq('status', 'active').limit(200),
        totals.size
          ? admin.from(table).select(cols).in('id', [...totals.keys()])
          : Promise.resolve({ data: [] }),
      ])
      const listings = new Map<string, ListingRow>()
      for (const l of [...(members.data ?? []), ...(viewed.data ?? [])] as unknown as ListingRow[]) listings.set(l.id, l)

      // Member posts outside the top list still need their own totals.
      const missing = [...listings.keys()].filter((id) => !totals.has(id))
      if (missing.length) {
        const { data } = await admin
          .from('listing_view_totals')
          .select('listing_type, listing_id, total, last7, last30')
          .eq('listing_type', type)
          .in('listing_id', missing)
        for (const t of (data ?? []) as TotalsRow[]) totals.set(t.listing_id, t)
      }

      return [...listings.values()].map((l): Row => {
        const t = totals.get(l.id)
        const seed =
          type === 'partnership' &&
          isSeedProfile({ contact_email: l.contact_email ?? null, source_url: l.source_url ?? null } as Parameters<typeof isSeedProfile>[0])
        return {
          type,
          id: l.id,
          title: l.title || TYPE_LABEL[type],
          status: l.status,
          member: !!l.poster_id && !seed,
          total: t?.total ?? 0,
          last7: t?.last7 ?? 0,
          last30: t?.last30 ?? 0,
        }
      })
    })
  )
  const rows = perType.flat().sort((a, b) => b.last30 - a.last30 || b.total - a.total)
  return rankMemberFirst(rows, (r) => r.member)
}

export default async function ListingViewsTab() {
  if (!(await getAdminEmail())) return null
  // The layout already gates this area; check again so the page never relies on it.
  if (!(await getAdminEmail())) return null
  const rows = await getRows()

  return (
    <section>
      <h1 className="flex items-center gap-2 text-2xl font-bold text-slate-900">
        <Eye className="h-5 w-5 text-sky-500" /> Listing views
      </h1>
      <p className="mb-4 mt-1 text-sm text-slate-500">
        Page views per listing, shown to admins only. Members&apos; own posts come first, then the {TOP} most viewed
        in the last 30 days. Bots, admins, visits from Oakland and people viewing their own post are not counted.
      </p>
      {rows === null ? (
        <p className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
          View counts can&apos;t be read. The listing_views section of supabase/schema.sql may not have been run yet.
        </p>
      ) : rows.length === 0 ? (
        <p className="rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-500">No views counted yet.</p>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
          <table className="w-full min-w-[560px] text-sm">
            <thead>
              <tr className="border-b border-slate-100 text-left text-xs text-slate-400">
                <th className="px-3 py-2 font-semibold">Listing</th>
                <th className="px-3 py-2 font-medium">Type</th>
                <th className="px-3 py-2 text-right font-medium">7 days</th>
                <th className="px-3 py-2 text-right font-medium">30 days</th>
                <th className="px-3 py-2 text-right font-medium">All time</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-50">
              {rows.map((r) => (
                <tr key={`${r.type}-${r.id}`}>
                  <td className="px-3 py-2">
                    <Link href={listingPath(r.type, r.id)} className="font-medium text-slate-700 hover:text-sky-700 hover:underline">
                      {r.title}
                    </Link>
                    {r.member && (
                      <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-700">Member post</span>
                    )}
                    {r.status !== 'active' && <span className="ml-2 text-xs text-slate-400">{r.status}</span>}
                  </td>
                  <td className="px-3 py-2 text-slate-500">{TYPE_LABEL[r.type]}</td>
                  <td className="px-3 py-2 text-right tabular-nums text-slate-600">{r.last7.toLocaleString()}</td>
                  <td className="px-3 py-2 text-right tabular-nums text-slate-600">{r.last30.toLocaleString()}</td>
                  <td className="px-3 py-2 text-right font-semibold tabular-nums text-slate-800">{r.total.toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}
