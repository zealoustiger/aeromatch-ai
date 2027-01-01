import Link from 'next/link'
import { cookies } from 'next/headers'
import { getAdminEmail } from '@/lib/admin-auth'
import { getAdminCounts } from '@/lib/adminCounts'
import { ADMIN_MENU_COOKIE, readMenuState } from '@/lib/adminMenu'
import AdminShell from '@/components/AdminShell'

export const metadata = { title: 'Admin', robots: { index: false } }
export const dynamic = 'force-dynamic'

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const email = await getAdminEmail()

  if (!email) {
    return (
      <div className="mx-auto max-w-md px-4 py-20 text-center">
        <h1 className="text-xl font-bold text-slate-900">Admin only</h1>
        <p className="mt-2 text-sm text-slate-500">
          Sign in with an authorized account to view the admin area.
        </p>
        <Link
          href="/auth?next=/admin"
          className="mt-4 inline-block rounded-lg bg-sky-600 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-700"
        >
          Sign in
        </Link>
      </div>
    )
  }

  const [counts, cookieStore] = await Promise.all([getAdminCounts(), cookies()])
  return (
    <AdminShell email={email} counts={counts} initialState={readMenuState(cookieStore.get(ADMIN_MENU_COOKIE)?.value)}>
      {children}
    </AdminShell>
  )
}
