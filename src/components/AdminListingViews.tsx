import { Eye } from 'lucide-react'
import { isListedAdmin } from '@/lib/admin-auth'
import { createAdminClient } from '@/lib/supabase-admin'
import { getListingViews, type ListingType } from '@/lib/listingViews'

/**
 * View count on a listing page, for admins only. Server component: for anyone
 * else nothing is fetched and nothing reaches the page.
 */
export default async function AdminListingViews({
  type,
  id,
  viewerEmail,
}: {
  type: ListingType
  id: string
  viewerEmail: string | null | undefined
}) {
  if (!isListedAdmin(viewerEmail)) return null
  const v = await getListingViews(createAdminClient(), type, id)
  return (
    <p className="mt-2 inline-flex items-center gap-1.5 rounded-full bg-amber-50 px-3 py-1 text-xs font-medium text-amber-800 ring-1 ring-amber-200">
      <Eye className="h-3.5 w-3.5" />
      {v
        ? `${v.total.toLocaleString()} ${v.total === 1 ? 'view' : 'views'} · ${v.last7.toLocaleString()} in the last 7 days`
        : 'View count unavailable'}
      <span className="font-normal text-amber-700/80">(only admins see this)</span>
    </p>
  )
}
