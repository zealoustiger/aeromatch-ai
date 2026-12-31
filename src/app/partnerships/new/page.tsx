import type { Metadata } from 'next'
import { createServerSupabaseClient } from '@/lib/supabase-server'
import PostPartnershipForm from '@/components/PostPartnershipForm'
import PostTypeTabs from '@/components/PostTypeTabs'
import EarningsCalculator from '@/components/EarningsCalculator'

export const metadata: Metadata = {
  title: 'Post an Aircraft Partnership — Free Listing',
  description:
    'List your aircraft partnership or co-ownership share for free. Reach pilots searching by home airport, budget, and aircraft type.',
  robots: { index: false, follow: false },
}

type SearchParams = Record<string, string | string[] | undefined>

/** Starting values from the sell-or-share calculator's link; anything malformed is dropped. */
function prefillFrom(params: SearchParams) {
  const text = (k: string) => {
    const v = params[k]
    return typeof v === 'string' && v.trim() ? v.trim().slice(0, 60) : undefined
  }
  const whole = (k: string, min: number, max: number) => {
    const n = Number(text(k))
    return Number.isInteger(n) && n >= min && n <= max ? n : undefined
  }
  const shareType = text('share_type')
  return {
    make: text('make'),
    model: text('model'),
    year: whole('year', 1920, new Date().getFullYear() + 1),
    share_type: shareType && ['1/2', '1/3', '1/4', 'other'].includes(shareType) ? shareType : undefined,
    buy_in_price: whole('buy_in_price', 1, 50_000_000),
    total_shares: whole('total_shares', 2, 20),
    shares_available: whole('shares_available', 1, 20),
  }
}

export default async function NewPartnershipPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const prefill = prefillFrom(await searchParams)
  // Show the form to everyone — auth is deferred to submission so users can fill
  // the form before being asked to sign in. The server action guards the insert.
  const supabase = await createServerSupabaseClient()
  const { data: { user } } = await supabase.auth.getUser()

  return (
    <div className="ch-surface min-h-screen">
    <div className="mx-auto max-w-2xl px-4 py-12 sm:px-6 lg:px-8">
      <PostTypeTabs active="partnership" />
      <div className="mb-8">
        <h1 className="text-2xl font-bold text-slate-900">Post a Partnership</h1>
        <p className="mt-2 text-slate-500">
          List your aircraft partnership for free. Reach pilots searching in your area.
        </p>
      </div>
      <PostPartnershipForm
        isLoggedIn={!!user}
        userEmail={user?.email}
        userName={user?.user_metadata?.full_name}
        userPhone={user?.user_metadata?.contact_phone}
        initialValues={prefill}
      />

      <div className="mt-10 border-t border-slate-100 pt-8">
        <p className="mb-3 text-sm text-slate-500">
          Not sure how to price it? Estimate what offering shares could offset on your monthly costs.
        </p>
        <EarningsCalculator variant="compact" />
      </div>
    </div>
    </div>
  )
}
