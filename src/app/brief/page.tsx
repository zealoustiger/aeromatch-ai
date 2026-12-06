import type { Metadata } from 'next'
import Link from 'next/link'
import { CloudSun, Settings, LogIn, ArrowRight } from 'lucide-react'
import { SITE_NAME } from '@/lib/seo'
import { getPilotContext, getRecentJobs } from '@/lib/brief/server'
import { evaluateBrief, withDefaults } from '@/lib/brief/rules'
import { resolveAssessment } from '@/lib/brief/assess'
import { DEFAULT_CAPS } from '@/lib/brief/types'
import type { Analysis, BriefData } from '@/lib/brief/types'
import { VERDICT_LABEL, VERDICT_STYLE, ft, zulu } from '@/lib/brief/format'
import NewBriefForm from '@/components/brief/NewBriefForm'
import LocalTime from '@/components/brief/LocalTime'
import SavedFlights from '@/components/brief/SavedFlights'

// Private, per-pilot tool: never indexed, always rendered for the signed-in viewer.
export const metadata: Metadata = {
  title: { absolute: `Flight Brief | ${SITE_NAME}` },
  description: 'Route weather risk, checked against your personal minimums and your aircraft.',
  robots: { index: false, follow: false },
}

type BriefRow = { id: string; created_at: string; source: 'foreflight' | 'awc'; aircraft_id: string | null; plan_id: string | null; data: BriefData; analysis: Analysis | null }

export default async function BriefHomePage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams
  const ctx = await getPilotContext()

  if (!ctx) {
    return (
      <div className="mx-auto max-w-2xl px-4 py-16 text-center sm:px-6">
        <span className="inline-flex rounded-2xl bg-sky-50 p-3 text-sky-600">
          <CloudSun className="h-7 w-7" />
        </span>
        <h1 className="mt-4 text-2xl font-bold text-slate-900">Flight Brief</h1>
        <p className="mt-2 text-slate-600">
          Enter a route and see the biggest weather risk for that flight, checked against your own minimums and what your aircraft can do.
        </p>
        <Link href="/auth?next=/brief" className="mt-6 inline-flex items-center gap-2 rounded-lg bg-sky-600 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-700">
          <LogIn className="h-4 w-4" /> Sign in to use it
        </Link>
      </div>
    )
  }

  const { data } = await ctx.supabase
    .from('flight_briefs')
    .select('id, created_at, source, aircraft_id, plan_id, data, analysis')
    .eq('user_id', ctx.user.id)
    .order('created_at', { ascending: false })
    .limit(60)
  const all = (data ?? []) as BriefRow[]
  const judge = (b: BriefRow) => {
    const aircraft = ctx.aircraft.find((a) => a.id === b.aircraft_id)
    return resolveAssessment(b.analysis ?? null, evaluateBrief(b.data, ctx.minimums, aircraft?.caps ?? withDefaults(DEFAULT_CAPS, null)))
  }
  // A saved flight's brief shows on its row above; everything else is listed below.
  const byPlan = new Map(all.filter((b) => b.plan_id).map((b) => [b.plan_id as string, b]))
  const briefs = all.filter((b) => !b.plan_id).slice(0, 15)
  const [{ data: plans }, jobs] = await Promise.all([
    ctx.supabase.from('flight_plans').select('id, dep, dest, route, rules, cruise_alt_ft, etd, tail, synced_at').eq('user_id', ctx.user.id).order('etd', { ascending: false, nullsFirst: false }).limit(40),
    getRecentJobs(ctx.supabase),
  ])
  const syncedMs = plans?.length ? Math.max(...plans.map((p) => Date.parse(p.synced_at))) : null

  return (
    <div className="mx-auto max-w-5xl px-4 py-10 sm:px-6 lg:px-8">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold text-slate-900">
            <CloudSun className="h-6 w-6 text-sky-600" /> Flight Brief
          </h1>
          <p className="mt-1 max-w-2xl text-slate-600">
            The biggest weather risk for a route, checked against your minimums and your aircraft. A decision aid, not an official briefing.
          </p>
        </div>
        <Link href="/brief/settings" className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 shadow-sm hover:bg-slate-50">
          <Settings className="h-4 w-4" /> Minimums &amp; aircraft
        </Link>
      </div>

      {!ctx.minimumsSaved && (
        <p className="mt-6 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          You have not saved personal minimums yet, so briefs use conservative defaults.{' '}
          <Link href="/brief/settings" className="font-semibold underline underline-offset-2">
            Set your minimums
          </Link>
        </p>
      )}

      <SavedFlights
        syncedMs={syncedMs}
        initialJobs={jobs as React.ComponentProps<typeof SavedFlights>['initialJobs']}
        flights={(plans ?? []).map((p) => {
          const b = byPlan.get(p.id)
          const verdict = b ? judge(b) : null
          return {
            id: p.id,
            dep: p.dep,
            dest: p.dest,
            route: p.route,
            rules: p.rules,
            cruiseAltFt: p.cruise_alt_ft,
            etdMs: p.etd ? Date.parse(p.etd) : null,
            tail: p.tail,
            brief:
              b && verdict
                ? {
                    id: b.id,
                    verdictLabel: VERDICT_LABEL[verdict.verdict],
                    chip: VERDICT_STYLE[verdict.verdict].chip,
                    headline: b.analysis?.headline ?? verdict.risks[0]?.title ?? 'Nothing flagged against your limits.',
                    pulledMs: b.data.generatedMs,
                    etdMs: b.data.etdMs,
                  }
                : null,
          }
        })}
      />

      <section className="mt-6 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="text-base font-semibold text-slate-900">A route that is not in ForeFlight</h2>
        <p className="mt-1 text-sm text-slate-500">
          Free weather data only: direct route, no NOTAMs or TFRs, limit checks without Claude’s analysis. Runs instantly.
        </p>
        {error && <p className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
        <div className="mt-4">
          <NewBriefForm aircraft={ctx.aircraft.map((a) => ({ id: a.id, tail: a.tail, label: a.label, isDefault: a.is_default }))} />
        </div>
      </section>

      {briefs.length > 0 && (
      <section className="mt-8">
        <h2 className="text-base font-semibold text-slate-900">Other briefs</h2>
        <p className="mt-1 text-sm text-slate-500">Free-data briefs, and briefs from before flights kept a single brief each.</p>
        {(
          <ul className="mt-3 space-y-3">
            {briefs.map((b) => {
              const { verdict, risks: findings } = judge(b)
              const top = findings[0]
              const style = VERDICT_STYLE[verdict]
              return (
                <li key={b.id}>
                  <Link href={`/brief/${b.id}`} className="group flex items-center gap-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm transition-shadow hover:shadow-md">
                    <span className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ring-inset ${style.chip}`}>{VERDICT_LABEL[verdict]}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block font-semibold text-slate-900">
                        {b.data.dep} → {b.data.dest}
                        <span className="ml-2 font-normal text-slate-500">
                          {b.data.rules} · {ft(b.data.cruiseAltFt)}
                          {b.data.aircraftLabel ? ` · ${b.data.aircraftLabel}` : ''}
                        </span>
                      </span>
                      <span className="mt-0.5 block truncate text-sm text-slate-600">{b.analysis?.headline ?? top?.title ?? 'Nothing flagged against your limits.'}</span>
                      <span className="mt-0.5 block text-xs text-slate-400">
                        Departs <LocalTime ms={b.data.etdMs} zulu={zulu(b.data.etdMs, true)} /> · {b.source === 'foreflight' ? 'ForeFlight' : 'Free data'}
                      </span>
                    </span>
                    <ArrowRight className="h-4 w-4 shrink-0 text-slate-300 transition-colors group-hover:text-sky-600" />
                  </Link>
                </li>
              )
            })}
          </ul>
        )}
      </section>
      )}
    </div>
  )
}
