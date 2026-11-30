import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { ArrowLeft, Sparkles, ListChecks } from 'lucide-react'
import { SITE_NAME } from '@/lib/seo'
import { getPilotContext } from '@/lib/brief/server'
import { evaluateBrief, turbulenceClass, withDefaults, wxAt } from '@/lib/brief/rules'
import { DEFAULT_CAPS } from '@/lib/brief/types'
import type { Analysis, BriefData, Finding, Severity } from '@/lib/brief/types'
import { CAT_STYLE, SEVERITY_STYLE, VERDICT_LABEL, VERDICT_STYLE, ft, zulu } from '@/lib/brief/format'
import ProfileChart from '@/components/brief/ProfileChart'
import LocalTime from '@/components/brief/LocalTime'
import BriefAssistant, { AskAboutButton, AskClaudeButton } from '@/components/brief/BriefAssistant'
import { deleteBrief } from '../actions'

export const metadata: Metadata = {
  title: { absolute: `Flight Brief | ${SITE_NAME}` },
  robots: { index: false, follow: false },
}

type Row = { id: string; created_at: string; source: 'foreflight' | 'awc'; aircraft_id: string | null; data: BriefData; analysis: Analysis | null }

const card = 'rounded-2xl border border-slate-200 bg-white p-5 shadow-sm'
const h2 = 'text-base font-semibold text-slate-900'
const pre = 'mt-1 overflow-x-auto whitespace-pre-wrap break-words rounded-lg bg-slate-900 px-3 py-2 font-mono text-xs leading-relaxed text-slate-100'

function FindingCard({ f, rank }: { f: Finding; rank: number }) {
  const s = SEVERITY_STYLE[f.severity]
  return (
    <details id={`finding-${f.id}`} className={`group scroll-mt-24 rounded-xl border border-l-4 border-slate-200 bg-white transition-shadow ${s.bar}`} open={rank === 1}>
      <summary className="flex cursor-pointer list-none items-start gap-3 px-4 py-3">
        <span className="mt-0.5 w-5 shrink-0 text-right text-sm font-semibold tabular-nums text-slate-400">{rank}</span>
        <span className="min-w-0 flex-1">
          <span className="block font-medium text-slate-900">{f.title}</span>
          {f.where && <span className="block text-xs text-slate-500">{f.where}</span>}
        </span>
        <AskAboutButton label={f.title} className="hidden shrink-0 sm:inline-flex" />
        <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-semibold ${s.chip}`}>{s.label}</span>
      </summary>
      <div className="space-y-3 border-t border-slate-100 px-4 py-3 pl-12 text-sm text-slate-700">
        <p>{f.detail}</p>
        <AskAboutButton label={f.title} className="sm:hidden" />
        {f.limit && (
          <dl className="grid max-w-md grid-cols-2 gap-3">
            <div className="rounded-lg bg-slate-50 px-3 py-2">
              <dt className="text-xs uppercase tracking-wide text-slate-500">Your limit · {f.limit.name}</dt>
              <dd className="font-semibold text-slate-900">{f.limit.yours}</dd>
            </div>
            <div className="rounded-lg bg-slate-50 px-3 py-2">
              <dt className="text-xs uppercase tracking-wide text-slate-500">This flight</dt>
              <dd className="font-semibold text-slate-900">{f.limit.actual}</dd>
            </div>
          </dl>
        )}
        {f.evidence.map((e, i) => (
          <div key={i}>
            <div className="text-xs font-medium uppercase tracking-wide text-slate-500">{e.label}</div>
            <pre className={pre}>{e.raw}</pre>
          </div>
        ))}
      </div>
    </details>
  )
}

export default async function BriefPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const ctx = await getPilotContext()
  if (!ctx) redirect(`/auth?next=/brief/${id}`)
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound()

  // RLS scopes this to the owner: someone else's id simply returns no row.
  const { data: row } = await ctx.supabase.from('flight_briefs').select('id, created_at, source, aircraft_id, data, analysis').eq('id', id).maybeSingle()
  if (!row) notFound()
  const brief = row as Row
  const [{ data: chatMessages }, { data: chatJobs }] = await Promise.all([
    ctx.supabase.from('flight_chat_messages').select('id, role, content, created_at').eq('brief_id', id).order('created_at'),
    ctx.supabase.from('flight_jobs').select('id, status, error, created_at').eq('brief_id', id).eq('kind', 'chat').order('created_at', { ascending: false }).limit(1),
  ])
  const d = brief.data
  const aircraft = ctx.aircraft.find((a) => a.id === brief.aircraft_id) ?? null
  const caps = aircraft?.caps ?? withDefaults(DEFAULT_CAPS, null)
  const { verdict, findings } = evaluateBrief(d, ctx.minimums, caps)

  // Claude's ranking, when present, orders the findings; anything it didn't mention keeps its score order.
  const ranked = brief.analysis?.rankedIds ?? []
  const ordered = [...findings].sort((a, b) => {
    const ia = ranked.indexOf(a.id)
    const ib = ranked.indexOf(b.id)
    if (ia >= 0 || ib >= 0) return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib)
    return b.score - a.score
  })
  const top = ordered[0]
  const style = VERDICT_STYLE[verdict]
  const counts = (s: Severity) => findings.filter((f) => f.severity === s).length
  const stations = d.stations.filter((s) => s.role !== 'enroute' || s.offNm <= 25)

  return (
    <BriefAssistant
      briefId={brief.id}
      initialMessages={(chatMessages ?? []) as React.ComponentProps<typeof BriefAssistant>['initialMessages']}
      initialJob={(chatJobs?.[0] ?? null) as React.ComponentProps<typeof BriefAssistant>['initialJob']}
      findings={findings.map((f) => ({ id: f.id, title: f.title }))}
    >
    <div className="mx-auto max-w-5xl px-4 py-10 sm:px-6 lg:px-8">
      <div className="flex items-center justify-between gap-3">
        <Link href="/brief" className="inline-flex items-center gap-1.5 text-sm font-medium text-sky-700 hover:underline">
          <ArrowLeft className="h-4 w-4" /> All briefs
        </Link>
        <AskClaudeButton />
      </div>

      <header className="mt-3 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-3xl font-bold tracking-tight text-slate-900">
            {d.dep} → {d.dest}
          </h1>
          <p className="mt-1 text-slate-600">
            Departs <LocalTime ms={d.etdMs} zulu={zulu(d.etdMs, true)} /> <span className="text-slate-400">({zulu(d.etdMs, true)})</span>
          </p>
        </div>
        <span className="rounded-full bg-slate-100 px-3 py-1 text-xs font-medium text-slate-600">
          {brief.source === 'foreflight' ? 'ForeFlight + Aviation Weather Center' : 'Free data: Aviation Weather Center + GFS'} · pulled{' '}
          <LocalTime ms={d.generatedMs} zulu={zulu(d.generatedMs, true)} />
        </span>
      </header>

      {/* Verdict */}
      <section className={`mt-5 rounded-2xl border p-5 ${style.banner}`}>
        <div className="flex flex-wrap items-center gap-2">
          <span className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-sm font-bold ring-1 ring-inset ${style.chip}`}>
            <span className={`h-2 w-2 rounded-full ${style.dot}`} /> {VERDICT_LABEL[verdict]}
          </span>
          <span className="text-sm text-slate-600">
            {counts('nogo')} no-go · {counts('caution')} caution · {counts('info')} FYI
          </span>
        </div>
        <p className="mt-3 text-xs font-semibold uppercase tracking-wide text-slate-500">Biggest risk</p>
        <h2 className="mt-0.5 text-xl font-bold text-slate-900">{brief.analysis?.headline ?? top?.title ?? 'Nothing flagged against your limits'}</h2>
        <p className="mt-2 max-w-3xl text-slate-700">
          {brief.analysis?.why ?? top?.detail ?? 'No finding exceeded your personal minimums or the aircraft’s limits. That is not the same as a good-weather guarantee: read the sections below.'}
        </p>
        {brief.analysis && (
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">What would change it</p>
              <p className="mt-1 text-sm text-slate-700">{brief.analysis.whatWouldChangeIt}</p>
            </div>
            {brief.analysis.alternatives.length > 0 && (
              <div>
                <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Options</p>
                <ul className="mt-1 list-disc space-y-1 pl-5 text-sm text-slate-700">
                  {brief.analysis.alternatives.map((a, i) => (
                    <li key={i}>{a}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
        <p className="mt-4 inline-flex items-center gap-1.5 text-xs text-slate-500">
          {brief.analysis ? (
            <>
              <Sparkles className="h-3.5 w-3.5" /> Summary written by Claude from the rule findings below. The verdict and findings are computed by fixed rules.
            </>
          ) : (
            <>
              <ListChecks className="h-3.5 w-3.5" /> Computed by fixed rules from the data below. No AI summary on this brief.
            </>
          )}
        </p>
      </section>

      {/* Flight facts */}
      <dl className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-6">
        {[
          ['Rules', d.rules],
          ['Cruise', ft(d.cruiseAltFt)],
          ['Distance', `${Math.round(d.distanceNm)} NM`],
          ['Time en route', `${Math.floor(d.eteMin / 60)}:${String(Math.round(d.eteMin % 60)).padStart(2, '0')}`],
          ['Wind component', d.avgWindComponentKt == null ? '—' : `${d.avgWindComponentKt > 0 ? '+' : ''}${Math.round(d.avgWindComponentKt)} kt`],
          ['Aircraft', aircraft ? aircraft.tail : (d.aircraftLabel ?? 'Generic')],
        ].map(([k, v]) => (
          <div key={k} className="rounded-xl border border-slate-200 bg-white px-3 py-2">
            <dt className="text-xs uppercase tracking-wide text-slate-500">{k}</dt>
            <dd className="font-semibold text-slate-900">{v}</dd>
          </div>
        ))}
      </dl>

      {/* Findings */}
      <section className="mt-8">
        <h2 className={h2}>Ranked findings</h2>
        <p className="mt-1 text-sm text-slate-500">Open any finding to see the limit it was checked against and the raw report behind it.</p>
        <div className="mt-3 space-y-2">
          {ordered.length === 0 && <p className={`${card} text-sm text-slate-600`}>Nothing was flagged.</p>}
          {ordered.map((f, i) => (
            <FindingCard key={f.id} f={f} rank={i + 1} />
          ))}
        </div>
      </section>

      {/* Profile */}
      <section className={`mt-8 ${card}`}>
        <div className="flex items-center justify-between gap-3">
          <h2 className={h2}>Route profile</h2>
          <AskAboutButton label="the route profile (terrain, flight path, icing, turbulence, temperature and wind by altitude)" />
        </div>
        <p className="mb-4 mt-1 text-sm text-slate-500">
          Side view of the flight. Switch layers to see where each hazard sits relative to your path.
          {brief.source === 'awc' && ' On free data, icing and turbulence show AIRMET and SIGMET altitude bands, not a forecast model.'}
        </p>
        <ProfileChart profile={d.profile} cross={d.cross} terrain={d.terrain.spans} terrainKind={d.terrain.kind} distanceNm={d.distanceNm} cruiseAltFt={d.cruiseAltFt} dep={d.dep} dest={d.dest} />
      </section>

      {/* Stations */}
      <section className={`mt-8 ${card}`}>
        <div className="flex items-center justify-between gap-3">
          <h2 className={h2}>Weather along the route</h2>
          <AskAboutButton label="the weather at the stations along the route" />
        </div>
        <p className="mt-1 text-sm text-slate-500">Each station as it is now, and as forecast when you pass it. Stations within 25 NM of the direct track.</p>
        <div className="mt-4 overflow-x-auto">
          <table className="w-full min-w-[640px] text-left text-sm">
            <thead className="text-xs uppercase tracking-wide text-slate-500">
              <tr className="border-b border-slate-200">
                <th className="py-2 pr-3 font-medium">Station</th>
                <th className="py-2 pr-3 font-medium">Along</th>
                <th className="py-2 pr-3 font-medium">Now</th>
                <th className="py-2 pr-3 font-medium">When you pass</th>
                <th className="py-2 pr-3 font-medium">Ceiling / vis</th>
                <th className="py-2 font-medium">Wind</th>
              </tr>
            </thead>
            <tbody>
              {stations.map((s) => {
                const w = wxAt(s, s.etaMs)
                const fc = w && w.basis === 'taf' ? w.obs : null
                const show = fc ?? s.metar
                return (
                  <tr key={s.id} className="border-b border-slate-100 align-top last:border-0">
                    <td className="py-2 pr-3">
                      <details>
                        <summary className="cursor-pointer list-none font-semibold text-slate-900">
                          {s.id}
                          {s.role !== 'enroute' && <span className="ml-1.5 text-xs font-normal text-slate-500">{s.role}</span>}
                        </summary>
                        {s.metar?.raw && <pre className={pre}>{s.metar.raw}</pre>}
                        {s.taf?.raw && <pre className={pre}>{s.taf.raw}</pre>}
                      </details>
                    </td>
                    <td className="py-2 pr-3 tabular-nums text-slate-600">
                      {Math.round(s.alongNm)} NM
                      <span className="block text-xs text-slate-400">{zulu(s.etaMs)}</span>
                    </td>
                    <td className="py-2 pr-3">{s.metar ? <span className={`rounded px-1.5 py-0.5 text-xs font-semibold ${CAT_STYLE[s.metar.cat]}`}>{s.metar.cat}</span> : <span className="text-slate-400">—</span>}</td>
                    <td className="py-2 pr-3">{fc ? <span className={`rounded px-1.5 py-0.5 text-xs font-semibold ${CAT_STYLE[fc.cat]}`}>{fc.cat}</span> : <span className="text-xs text-slate-400">no TAF</span>}</td>
                    <td className="py-2 pr-3 tabular-nums text-slate-700">
                      {show ? `${show.ceilingFt != null ? ft(show.ceilingFt) : 'none'} / ${show.visSm != null ? `${Math.round(show.visSm * 10) / 10} SM` : '—'}` : '—'}
                      <span className="block text-xs text-slate-500">
                        {show ? (fc ? 'forecast' : 'observed now') : ''}
                        {show?.wx ? ` · ${show.wx}` : ''}
                      </span>
                    </td>
                    <td className="py-2 tabular-nums text-slate-700">
                      {show && show.windKt != null ? `${show.windDir == null ? 'VRB' : String(show.windDir).padStart(3, '0')}° ${show.windKt}${show.gustKt ? `G${show.gustKt}` : ''} kt` : '—'}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          {stations.length === 0 && <p className="py-4 text-sm text-slate-500">No station data.</p>}
        </div>
      </section>

      {/* Supporting data */}
      <section className="mt-8 grid gap-4 sm:grid-cols-2">
        <details className={card}>
          <summary className={`cursor-pointer list-none ${h2}`}>Advisories ({d.advisories.length})</summary>
          <div className="mt-3 space-y-2">
            {d.advisories.length === 0 && <p className="text-sm text-slate-500">No AIRMET or SIGMET areas cover the route.</p>}
            {d.advisories.map((a, i) => (
              <pre key={i} className={pre}>{a.detail}</pre>
            ))}
          </div>
        </details>
        <details className={card}>
          <summary className={`cursor-pointer list-none ${h2}`}>Pilot reports ({d.pireps.length})</summary>
          <div className="mt-3 space-y-2">
            {d.pireps.length === 0 && <p className="text-sm text-slate-500">No recent PIREPs near the route.</p>}
            {d.pireps.map((p, i) => (
              <pre key={i} className={`${pre} ${p.urgent ? 'ring-2 ring-red-400' : ''}`}>{p.raw}</pre>
            ))}
          </div>
        </details>
        <details className={card}>
          <summary className={`cursor-pointer list-none ${h2}`}>
            NOTAMs ({d.notams.dep.length + d.notams.dest.length} at your airports{d.notams.enrouteCount ? `, ${d.notams.enrouteCount} en route` : ''})
          </summary>
          <div className="mt-3 space-y-3 text-sm">
            {brief.source === 'awc' && <p className="text-slate-500">NOTAMs are not part of a free-data brief. Check them separately.</p>}
            {([
              [d.dep, d.notams.dep],
              [d.dest, d.notams.dest],
            ] as const).map(([name, list]) =>
              list.length ? (
                <div key={name}>
                  <div className="text-xs font-medium uppercase tracking-wide text-slate-500">{name}</div>
                  {list.map((n, i) => (
                    <pre key={i} className={pre}>{n}</pre>
                  ))}
                </div>
              ) : null
            )}
            {d.notams.enrouteCount > 0 && <p className="text-slate-500">En-route NOTAMs are counted but not listed here. Read them in ForeFlight.</p>}
          </div>
        </details>
        <details className={card}>
          <summary className={`cursor-pointer list-none ${h2}`}>TFRs ({d.tfrs.length})</summary>
          <div className="mt-3 space-y-3 text-sm">
            {d.tfrs.length === 0 && <p className="text-slate-500">{brief.source === 'awc' ? 'TFRs are not part of a free-data brief. Check them separately.' : 'No TFRs on the route.'}</p>}
            {d.tfrs.map((t, i) => (
              <div key={i}>
                <div className="font-medium text-slate-800">
                  {t.name}
                  {t.passing && <span className="ml-2 font-normal text-slate-500">passing {t.passing}</span>}
                </div>
                <pre className={pre}>{t.text}</pre>
              </div>
            ))}
          </div>
        </details>
      </section>

      {/* What it was judged against */}
      <section className={`mt-8 ${card}`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className={h2}>Judged against</h2>
          <Link href="/brief/settings" className="text-sm font-medium text-sky-700 hover:underline">
            Edit minimums &amp; aircraft
          </Link>
        </div>
        <div className="mt-3 grid gap-4 text-sm sm:grid-cols-2">
          <div>
            <p className="font-medium text-slate-800">
              Your minimums{!ctx.minimumsSaved && <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-900">defaults, not saved</span>}
            </p>
            <ul className="mt-1 space-y-0.5 text-slate-600">
              <li>VFR {ft(ctx.minimums.vfrCeilingFt)} and {ctx.minimums.vfrVisSm} SM (night {ft(ctx.minimums.vfrNightCeilingFt)} and {ctx.minimums.vfrNightVisSm} SM)</li>
              <li>IFR {ctx.minimums.instrumentRated && ctx.minimums.instrumentCurrent ? `${ft(ctx.minimums.ifrCeilingFt)} and ${ctx.minimums.ifrVisSm} SM` : 'not current'}</li>
              <li>Wind {ctx.minimums.maxWindKt} kt, gust {ctx.minimums.maxGustKt} kt, crosswind {ctx.minimums.maxCrosswindKt} kt</li>
              <li>Turbulence up to {ctx.minimums.maxTurbulence}, fuel reserve {ctx.minimums.minFuelReserveMin} min</li>
            </ul>
          </div>
          <div>
            <p className="font-medium text-slate-800">{aircraft ? `${aircraft.tail}${aircraft.label ? ` · ${aircraft.label}` : ''}` : 'Generic aircraft (none selected)'}</p>
            <ul className="mt-1 space-y-0.5 text-slate-600">
              <li>{caps.fiki ? 'Certified for known icing' : 'No ice protection'}</li>
              <li>{caps.ifrEquipped ? 'IFR equipped' : 'Not IFR equipped'}, {caps.oxygen ? 'oxygen on board' : 'no oxygen'}</li>
              <li>Service ceiling {ft(caps.serviceCeilingFt)}, demonstrated crosswind {caps.maxDemoCrosswindKt != null ? `${caps.maxDemoCrosswindKt} kt` : 'not set'}</li>
            </ul>
          </div>
        </div>
        <p className="mt-3 text-xs text-slate-500">
          Turbulence index reads as light below 0.35, moderate to 0.65 and severe above (example: 0.5 is {turbulenceClass(0.5)}). Runway headings are approximate.
        </p>
      </section>

      <footer className="mt-8 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-500">
        <p className="max-w-2xl">
          Decision aid only. This is not an official weather briefing and does not replace one. Weather data can be late, incomplete or wrong, and the pilot in command makes the go/no-go decision.
        </p>
        <form action={deleteBrief}>
          <input type="hidden" name="id" value={brief.id} />
          <button type="submit" className="font-medium text-red-600 hover:underline">
            Delete this brief
          </button>
        </form>
      </footer>
    </div>
    </BriefAssistant>
  )
}
