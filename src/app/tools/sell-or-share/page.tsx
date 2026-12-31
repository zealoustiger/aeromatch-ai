import type { Metadata } from 'next'
import Link from 'next/link'
import { SITE_URL } from '@/lib/seo'
import Breadcrumbs from '@/components/Breadcrumbs'
import SellOrShareCalculator from '@/components/SellOrShareCalculator'
import { getAircraftForSaleById } from '@/lib/aircraftForSale'
import { countMemberSeekersNear } from '@/lib/nearbySeekers'
import { aircraftLabel } from '@/lib/utils'

const TITLE = 'Sell Your Plane or Share It? Calculator'
const DESCRIPTION =
  'See what your plane is worth split into shares: the cash you collect, the part you keep, the fixed costs you stop paying, and how the taxes compare with selling it outright.'

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: `${SITE_URL}/tools/sell-or-share` },
  openGraph: { title: TITLE, description: DESCRIPTION },
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

type SearchParams = Record<string, string | string[] | undefined>

/** A whole number in range from the URL, or undefined. */
function intParam(raw: string | string[] | undefined, min: number, max: number): number | undefined {
  const n = typeof raw === 'string' ? Number(raw) : NaN
  return Number.isInteger(n) && n >= min && n <= max ? n : undefined
}

export default async function SellOrSharePage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const params = await searchParams
  const id = typeof params.listing === 'string' && UUID.test(params.listing) ? params.listing : null
  const listing = id ? await getAircraftForSaleById(id) : null
  const price = intParam(params.price, 1_000, 50_000_000) ?? listing?.asking_price ?? undefined
  const partners = intParam(params.partners, 1, 4)
  const lookingNearby =
    listing?.lat != null && listing?.lng != null ? await countMemberSeekersNear(listing.lat, listing.lng) : 0
  const plane = listing?.make && listing.model ? aircraftLabel(listing.make, listing.model, listing.year) : null

  return (
    <div className="ch-surface min-h-screen">
      <div className="mx-auto max-w-3xl px-4 py-10 sm:px-6 lg:px-8">
        <Breadcrumbs items={[{ label: 'Home', href: '/' }, { label: 'Tools', href: '/tools' }, { label: 'Sell or share' }]} />

        <header className="mb-8">
          <h1 className="text-3xl font-bold tracking-tight text-slate-900 sm:text-4xl">
            {plane ? `Sell your ${plane}, or share it?` : 'Sell your plane, or share it?'}
          </h1>
          <p className="mt-3 text-lg leading-relaxed text-slate-600">
            Sell shares instead of the whole plane. You get cash now, keep flying it, and split the bills.
          </p>
          {lookingNearby > 0 && (
            <p className="mt-3 text-sm font-medium text-slate-700">
              {lookingNearby === 1
                ? '1 pilot has posted on ClubHanger looking for a share within 50 nautical miles of this plane.'
                : `${lookingNearby} pilots have posted on ClubHanger looking for a share within 50 nautical miles of this plane.`}{' '}
              <Link href="/partnerships/seeking" className="text-sky-700 underline">
                See who is looking
              </Link>
            </p>
          )}
        </header>

        <SellOrShareCalculator
          initialPrice={price}
          initialPartners={partners}
          aircraft={listing ? { make: listing.make, model: listing.model, year: listing.year } : undefined}
        />

        <section className="mt-12 space-y-4 text-sm leading-relaxed text-slate-600">
          <h2 className="text-lg font-semibold text-slate-900">What sharing does to your taxes</h2>
          <p>
            <strong>If the plane is worth more than you have in it,</strong> you owe tax on the gain. Selling shares
            taxes only the part you sold, because{' '}
            <a href="https://www.law.cornell.edu/cfr/text/26/1.61-6" className="text-sky-700 underline">
              each part counts as its own sale
            </a>
            . The rest waits until you sell the share you kept.
          </p>
          <p>
            <strong>If it is worth less,</strong> there is no federal tax either way on a plane flown for personal use,
            and{' '}
            <a href="https://www.irs.gov/taxtopics/tc409" className="text-sky-700 underline">
              the loss is not deductible
            </a>
            .
          </p>
          <p>
            <strong>Sales or use tax</strong> usually falls on the buyer, and the rules vary by state. Each partner may
            owe it on their share. Sharing saves you this tax only if you would otherwise sell and buy another plane.
          </p>
          <h2 className="pt-4 text-lg font-semibold text-slate-900">Before you share it</h2>
          <p>
            Check with your lender if there is a loan, and with your insurer about adding pilots. Put scheduling, costs
            and how someone leaves in a{' '}
            <Link href="/guides/aircraft-partnership-agreement" className="text-sky-700 underline">
              written agreement
            </Link>
            .
          </p>
          <p className="text-xs text-slate-500">
            These are estimates, not tax advice. They assume equal shares sold at their full part of the price, a plane
            held over a year, and no state income tax. Real shares may sell for less or take time to sell.
          </p>
        </section>
      </div>
    </div>
  )
}
