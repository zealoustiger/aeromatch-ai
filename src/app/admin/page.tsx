import { getAdminEmail } from '@/lib/admin-auth'
import Link from 'next/link'
import { ChevronRight } from 'lucide-react'
import { getAdminCounts } from '@/lib/adminCounts'
import { getAdminDoc } from '@/lib/adminDocs'
import AdminMarkdown from '@/components/AdminMarkdown'
import AdminPageHeader from '@/components/AdminPageHeader'
import AdminSection from '@/components/AdminSection'
import ReportFeedback from '@/components/ReportFeedback'
import VisitorAnalytics from '@/components/VisitorAnalytics'
import { createAdminClient } from '@/lib/supabase-admin'

export const metadata = { title: 'Admin home', robots: { index: false } }
export const dynamic = 'force-dynamic'

export default async function DailyReportTab() {
  if (!(await getAdminEmail())) return null
  const report = await getAdminDoc('daily_report')
  const updated = report?.updated_at
    ? new Date(report.updated_at).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })
    : '—'

  const admin = createAdminClient()
  const [counts, { data: feedback }] = await Promise.all([
    getAdminCounts(),
    admin
      .from('report_feedback')
      .select('created_at, body, response, status')
      .order('created_at', { ascending: false })
      .limit(50),
  ])
  const waiting = [
    { n: counts.feedback, one: 'new message from a user', many: 'new messages from users', href: '/admin/feedback' },
    { n: counts.captures, one: 'captured listing to review', many: 'captured listings to review', href: '/admin/review' },
  ].filter((w) => w.n > 0)

  const stagingUrl = process.env.NEXT_PUBLIC_STAGING_URL || ''

  return (
    <>
      <AdminPageHeader title="Home" lead="What needs you first, then the daily report." />
      <div className="space-y-3">
        <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
          <h2 className="px-4 py-3 text-[15px] font-semibold text-slate-900">Needs you</h2>
          <ul className="divide-y divide-slate-100 border-t border-slate-100">
            {waiting.length === 0 && <li className="px-4 py-4 text-sm text-slate-500">Nothing is waiting for you.</li>}
            {waiting.map((w) => (
              <li key={w.href}>
                <Link href={w.href} className="flex min-h-13 items-center gap-3 px-4 py-2 text-sm text-slate-700 hover:bg-slate-50">
                  <span className="min-w-8 text-xl font-bold text-slate-900">{w.n}</span>
                  <span className="flex-1">{w.n === 1 ? w.one : w.many}</span>
                  <ChevronRight className="h-4 w-4 text-slate-500" />
                </Link>
              </li>
            ))}
          </ul>
        </section>

        <AdminSection title="Daily report" sub={`Updated ${updated}`} open>
          <a
              href="https://juno.zealoustiger.com/?agent=forge"
              target="_blank"
              rel="noopener noreferrer"
              title="Build-loop health, token usage & alerts (Forge · CTO)"
              className="mb-4 inline-flex items-center gap-1.5 rounded-full border border-violet-200 bg-violet-50 px-2.5 py-1 text-xs font-medium text-violet-700 transition hover:bg-violet-100"
            >
              <span className="h-1.5 w-1.5 rounded-full bg-violet-500" /> Engineering health ↗
            </a>
          {report?.content ? (
            <AdminMarkdown markdown={report.content} />
          ) : (
            <p className="text-sm text-slate-500">No report yet — the overnight digest runs at 7am.</p>
          )}
        </AdminSection>

        <VisitorAnalytics />

        <ReportFeedback entries={feedback ?? []} stagingUrl={stagingUrl} />
      </div>
    </>
  )
}
