import type { Metadata } from 'next'
import Link from 'next/link'
import { createServerSupabaseClient } from '@/lib/supabase-server'
import PostAircraftForm from '@/components/PostAircraftForm'
import PostTypeTabs from '@/components/PostTypeTabs'

export const metadata: Metadata = {
  title: 'Sell Your Aircraft — Free Listing',
  description:
    'List your aircraft for sale for free on ClubHanger. Reach pilots and buyers searching by make, model, price, and state.',
  robots: { index: false, follow: false },
}

export default async function NewAircraftPage() {
  // Show the form to everyone — auth is deferred to submission so users can fill
  // the form before being asked to sign in. The server action guards the insert.
  const supabase = await createServerSupabaseClient()
  const { data: { user } } = await supabase.auth.getUser()

  return (
    <div className="ch-surface min-h-screen">
      <div className="mx-auto max-w-2xl px-4 py-12 sm:px-6 lg:px-8">
        <PostTypeTabs active="aircraft" />
        <div className="mb-8">
          <h1 className="text-2xl font-bold text-slate-900">Sell Your Aircraft</h1>
          <p className="mt-2 text-slate-500">
            List your aircraft for sale for free. Reach pilots and buyers across the country.
          </p>
          <p className="mt-2 text-sm text-slate-600">
            Would you rather keep flying it?{' '}
            <Link href="/tools/sell-or-share" className="font-medium text-sky-700 underline">
              See what selling shares would bring in
            </Link>
            .
          </p>
        </div>
        <PostAircraftForm isLoggedIn={!!user} userPhone={user?.user_metadata?.contact_phone} />
      </div>
    </div>
  )
}
