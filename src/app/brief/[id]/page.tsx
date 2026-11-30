import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { ArrowLeft, Sparkles, ListChecks, ShieldCheck } from 'lucide-react'
import { SITE_NAME } from '@/lib/seo'
import { getPilotContext } from '@/lib/brief/server'
import { turbulenceClass, withDefaults, wxAt } from '@/lib/brief/rules'
import { DEFAULT_CAPS } from '@/lib/brief/types'
import type { Analysis, BriefData, Finding, Mitigation, Severity } from '@/lib/brief/types'
import { scanDepartures } from '@/lib/brief/scan'
import { mitigationsFor } from '@/lib/brief/mitigations'
import { toBullets } from '@/lib/brief/text'
import { resolveAssessment } from '@/lib/brief/assess'
import { bearingTrue, windComponents } from '@/lib/brief/geo'
import { CAT_STYLE, SEVERITY_STYLE, VERDICT_LABEL, VERDICT_STYLE, ft, zulu } from '@/lib/brief/format'
import ProfileChart from '@/components/brief/ProfileChart'
import LocalTime from '@/components/brief/LocalTime'
import BriefTabs, { RiskLink, type BriefTab } from '@/components/brief/BriefTabs'
import RouteMap from '@/components/brief/RouteMap'
import SurfaceChart from '@/components/brief/SurfaceChart'
import RefreshBrief from '@/components/brief/RefreshBrief'
import BriefAssistant, { AskAboutButton, AskClaudeButton } from '@/components/brief/BriefAssistant'
import { deleteBrief } from '../actions'

export const metadata: Metadata = {
  title: { absolute: `Flight Brief | ${SITE_NAME}` },
  robots: { index: false, follow: false },
}

type Row = { id: string; created_at: string; source: 'foreflight' | 'awc'; aircraft_id: string | null; plan_id: string | null; data: BriefData; analysis: Analysis | null }

const card = 'rounded-2xl border border-slate-200 bg-white p-5 shadow-sm'
const h2 = 'text-base font-semibold text-slate-900'
const pre = 'mt-1 overflow-x-auto whitespace-pre-wrap break-words rounded-lg bg-slate-900 px-3 py-2 font-mono text-xs leading-relaxed text-slate-100'


type TabId = 'risks' | 'map' | 'adverse' | 'surface' | 'wx' | 'winds'

/** Which briefing section a finding belongs to, besides the Risks tab. */
function tabOf(f: Finding): TabId | null {
  if (f.section !== undefined) return f.section
  if (f.category === 'wind' || f.id === 'mountain-wind' || f.id === 'headwind' || f.id === 'airmet-llws' || f.id === 'airmet-sfc-wind') return 'winds'
  if (f.category === 'ceiling-vis' || /^(wx-missing|no-forecast|no-taf)-/.test(f.id)) return 'wx'
  if (['convective', 'icing', 'turbulence', 'airspace'].includes(f.category) || /^(airmet|sigmet|pireps|tfr|notam)-?/.test(f.id)) return 'adverse'
  return null
}

function Options({ items, extra, byClaude }: { items: Mitigation[]; extra: string[]; byClaude: boolean }) {
  if (items.length + extra.length === 0) return null
  return (
    <div className="rounded-lg border border-emerald-200 bg-emerald-50/60 px-3 py-2.5">
      <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-emerald-800">
        <ShieldCheck className="h-3.5 w-3.5" /> Options to reduce this risk
      </p>
      <ul className="mt-1.5 list-disc space-y-1 pl-5 text-sm text-slate-800 marker:text-emerald-600">
        {items.map((m, i) => (
          <li key={i}>
            <span className="font-medium">
              {m.label}
              {m.atMs != null && (
                <>
                  {' '}
                  <LocalTime ms={m.atMs} zulu={zulu(m.atMs, true)} />
                </>
              )}
              {m.detail ? '.' : ''}
            </span>
            {m.detail && <span className="text-slate-600"> {m.detail}</span>}
          </li>
        ))}
        {extra.map((t, i) => (
          <li key={`x${i}`}>
            {t} {!byClaude && <Sparkles className="inline h-3 w-3 text-sky-600" aria-label="Added by Claude" />}
          </li>
        ))}
      </ul>
    </div>
  )
}

function FindingCard({ f, rank, open, options, extra, byClaude }: { f: Finding; rank: number; open: boolean; options: Mitigation[]; extra: string[]; byClaude: boolean }) {
  const s = SEVERITY_STYLE[f.severity]
  return (
    <details id={`finding-${f.id}`} className={`group scroll-mt-32 rounded-xl border border-l-4 border-slate-200 bg-white transition-shadow ${s.bar}`} open={open}>
      <summary className="flex cursor-pointer list-none items-start gap-3 px-4 py-3">
        <span className="mt-0.5 w-5 shrink-0 text-right text-sm font-semibold tabular-nums text-slate-400">{rank}</span>
        <span className="min-w-0 flex-1">
          <span className="block font-medium text-slate-900">{f.title}</span>
          <span className="block text-xs text-slate-500">
            {f.where}
            {f.limit && `${f.where ? ' · ' : ''}${f.limit.actual} against your ${f.limit.yours}`}
          </span>
        </span>
        <AskAboutButton label={f.title} className="hidden shrink-0 sm:inline-flex" />
        <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-semibold ${s.chip}`}>{s.label}</span>
      </summary>
      <div className="space-y-3 border-t border-slate-100 px-4 py-3 text-sm text-slate-700 sm:pl-12">
        <ul className="list-disc space-y-1 pl-5">
          {toBullets(f.detail, 5).map((b, i) => (
            <li key={i}>{b}</li>
          ))}
        </ul>
        <Options items={options} extra={extra} byClaude={byClaude} />
        <AskAboutButton label={f.title} className="sm:hidden" />
        {f.evidence.length > 0 && (
          <details>
            <summary className="cursor-pointer text-xs font-semibold text-sky-700 hover:underline">Raw reports behind this ({f.evidence.length})</summary>
            <div className="mt-2 space-y-2">
              {f.evidence.map((e, i) => (
                <div key={i}>
                  <div className="text-xs font-medium uppercase tracking-wide text-slate-500">{e.label}</div>
                  <pre className={pre}>{e.raw}</pre>
                </div>
              ))}
            </div>
          </details>
        )}
      </div>
    </details>
  )
}

/** Header for a tab: what it is, the risks flagged from it, and a way to ask about it. */
function TabIntro({ title, ask, related, children }: { title: string; ask: string; related: Finding[]; children?: React.ReactNode }) {
  return (
    <div className="mb-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className={h2}>{title}</h2>
        <AskAboutButton label={ask} />
      </div>
      {children && <p className="mt-1 text-sm text-slate-500">{children}</p>}
      {related.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-2">
          {related.map((f) => (
            <RiskLink key={f.id} id={f.id} title={f.title} severity={f.severity} />
          ))}
        </div>
      )}
    </div>
  )
}

const windFill = (kt: number) => (kt < 20 ? '' : kt < 30 ? 'bg-amber-50' : kt < 45 ? 'bg-orange-100' : 'bg-red-100')
const windTxt = (o: { windDir: number | null; windKt: number | null; gustKt: number | null } | null | undefined) =>
  o && o.windKt != null ? `${o.windDir == null ? 'VRB' : `${String(o.windDir).padStart(3, '0')}°`} ${o.windKt}${o.gustKt ? `G${o.gustKt}` : ''} kt` : '—'

export default async function BriefPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const ctx = await getPilotContext()
  if (!ctx) redirect(`/auth?next=/brief/${id}`)
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound()

  // RLS scopes this to the owner: someone else's id simply returns no row.
  const { data: row } = await ctx.supabase.from('flight_briefs').select('id, created_at, source, aircraft_id, plan_id, data, analysis').eq('id', id).maybeSingle()
  if (!row) notFound()
  const brief = row as Row
  const [{ data: chatMessages }, { data: chatJobs }] = await Promise.all([
    ctx.supabase.from('flight_chat_messages').select('id, role, content, created_at').eq('brief_id', id).order('created_at'),
    ctx.supabase.from('flight_jobs').select('id, status, error, created_at').eq('brief_id', id).eq('kind', 'chat').order('created_at', { ascending: false }).limit(1),
  ])
  // A brief that belongs to a saved ForeFlight flight can be refreshed in place.
  const [{ data: plan }, { data: planJobs }] = brief.plan_id
    ? await Promise.all([
        ctx.supabase.from('flight_plans').select('id, etd').eq('id', brief.plan_id).maybeSingle(),
        ctx.supabase.from('flight_jobs').select('id, kind, status, payload, error, created_at').eq('kind', 'brief').eq('payload->>plan_id', brief.plan_id).order('created_at', { ascending: false }).limit(1),
      ])
    : [{ data: null }, { data: null }]
  const d = brief.data
  const aircraft = ctx.aircraft.find((a) => a.id === brief.aircraft_id) ?? null
  const caps = aircraft?.caps ?? withDefaults(DEFAULT_CAPS, null)
  // Hour 0 of the scan is the brief as planned; the later hours tell each risk whether waiting helps.
  const scan = scanDepartures(d, ctx.minimums, caps, 24)
  // Claude's assessment, when the brief has one, decides the risks and the verdict.
  // The rule findings are then only limit checks it had to account for.
  const assessed = resolveAssessment(brief.analysis, scan[0].evaluation)
  const byClaude = assessed.by === 'claude'
  const { verdict, risks: ordered } = assessed
  const findings = ordered
  const top = ordered[0]
  const style = VERDICT_STYLE[verdict]
  const counts = (s: Severity) => findings.filter((f) => f.severity === s).length
  const stations = d.stations.filter((s) => s.role !== 'enroute' || s.offNm <= 25)
  const flagged = ordered.filter((f) => f.severity !== 'info')
  const inTab = (t: TabId) => flagged.filter((f) => tabOf(f) === t)
  const tabMeta = (t: TabId) => {
    const fs = inTab(t)
    return { count: fs.length || undefined, tone: fs.some((f) => f.severity === 'nogo') ? ('nogo' as const) : fs.length ? ('caution' as const) : undefined }
  }

  const why = toBullets(brief.analysis?.why ?? top?.detail ?? 'No finding exceeded your personal minimums or the aircraft’s limits. That is not a good-weather guarantee: check the tabs below.', 3)
  const change = toBullets(brief.analysis?.whatWouldChangeIt, 3)

  // Map inputs
  const depSt = d.stations.find((s) => s.role === 'departure')
  const destSt = d.stations.find((s) => s.role === 'destination')
  const depPos = d.airports.dep ?? depSt ?? null
  const destPos = d.airports.dest ?? destSt ?? null
  const mapStations = d.stations
    .filter((s) => s.role !== 'enroute' || s.offNm <= 40)
    .map((s) => {
      const w = wxAt(s, s.etaMs)
      const fc = w && w.basis === 'taf' ? w.obs : null
      return { id: s.id, lat: s.lat, lon: s.lon, end: s.role !== 'enroute', cat: (fc ?? s.metar)?.cat ?? 'UNKN', label: fc ? 'forecast when you pass' : s.metar ? 'observed now, no forecast' : 'no report' }
    })
  const mapAdvisories = d.advisories
    .filter((a) => (a.coords?.length ?? 0) >= 3)
    .map((a) => ({ kind: a.kind, hazard: a.hazard, coords: a.coords ?? [], label: `${a.kind} ${a.hazard.replace(/_/g, ' ')}${a.validToMs ? ` until ${zulu(a.validToMs)}` : ''}` }))

  // Winds aloft: at most 8 route segments across, levels from the surface to a little above cruise.
  const wind = d.cross.wind
  const segIdx = d.cross.segments.map((_, i) => i).filter((i, _, a) => a.length <= 8 || i % Math.ceil(a.length / 8) === 0)
  const lvlIdx = d.cross.levelsFt.map((_, i) => i).filter((i) => d.cross.levelsFt[i] <= Math.max(d.cruiseAltFt + 4000, 8000)).reverse()
  const cruiseLvl = d.cross.levelsFt.reduce((best, l, i) => (Math.abs(l - d.cruiseAltFt) < Math.abs(d.cross.levelsFt[best] - d.cruiseAltFt) ? i : best), 0)
  const track = depPos && destPos ? bearingTrue(depPos, destPos) : null

  const sigmets = d.advisories.filter((a) => a.kind === 'SIGMET')
  const airmets = d.advisories.filter((a) => a.kind !== 'SIGMET')

  const tabs: BriefTab[] = [
    { id: 'risks', label: 'Risks', count: flagged.length || undefined, tone: verdict === 'nogo' ? 'nogo' : verdict === 'caution' ? 'caution' : undefined },
    { id: 'map', label: 'Map & profile' },
    { id: 'adverse', label: 'Adverse conditions', ...tabMeta('adverse') },
    { id: 'surface', label: 'Surface chart' },
    { id: 'wx', label: 'METARs & TAFs', ...tabMeta('wx') },
    { id: 'winds', label: 'Winds', ...tabMeta('winds') },
  ]

  const panels: Record<TabId, React.ReactNode> = {
    risks: (
      <section>
        {assessed.unaccounted.length > 0 && (
          <div className="mb-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
            <p className="font-semibold">Not covered by Claude’s analysis</p>
            <p className="mt-0.5">These limit checks fail now but were not part of the analysis, usually because your minimums or aircraft changed since. Re-run the brief.</p>
            <ul className="mt-1.5 list-disc pl-5">
              {assessed.unaccounted.map((c) => (
                <li key={c.id}>
                  {c.title}
                  {c.limit ? `: ${c.limit.actual} against your ${c.limit.yours}` : ''}
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className="space-y-2">
          {ordered.length === 0 && <p className={`${card} text-sm text-slate-600`}>Nothing was flagged.</p>}
          {ordered.map((f, i) => (
            <FindingCard
              key={f.id}
              f={f}
              rank={i + 1}
              open={f.severity !== 'info' && i < 3}
              options={byClaude ? [] : mitigationsFor(f, d, ctx.minimums, caps, scan)}
              extra={byClaude ? (assessed.options[f.id] ?? []) : (brief.analysis?.mitigations?.[f.id] ?? [])}
              byClaude={byClaude}
            />
          ))}
        </div>
        {assessed.setAside.length > 0 && (
          <details className="mt-3 rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm">
            <summary className="cursor-pointer font-medium text-slate-700">Limit checks Claude set aside ({assessed.setAside.length})</summary>
            <ul className="mt-2 space-y-1.5 text-slate-600">
              {assessed.setAside.map(({ check, reason }) => (
                <li key={check.id}>
                  <span className="font-medium text-slate-800">{check.title}.</span> {reason}
                </li>
              ))}
            </ul>
          </details>
        )}
        <p className="mt-3 text-xs text-slate-500">
          {byClaude
            ? 'Risks, severities and options are Claude’s judgment from the full briefing, your minimums and the aircraft’s limits. The numbers and raw reports come from automatic limit checks.'
            : 'No Claude analysis on this brief: these are automatic limit checks. “Wait” options re-score the flight at each later hour using airport forecasts only.'}
        </p>
      </section>
    ),

    map: (
      <section className="space-y-6">
        <div className={card}>
          <TabIntro title="Route map" ask="the route map (stations, SIGMET and AIRMET areas, radar)" related={[]}>
            Stations are colored by their forecast for when you pass. Radar is live, not a forecast.
            {d.route && d.route !== 'DCT' && d.route.trim().split(/\s+/).length > 2 ? ' The line is the direct track; your filed route may bend.' : ''}
          </TabIntro>
          {depPos && destPos ? (
            <RouteMap dep={{ id: d.dep, lat: depPos.lat, lon: depPos.lon }} dest={{ id: d.dest, lat: destPos.lat, lon: destPos.lon }} stations={mapStations} advisories={mapAdvisories} />
          ) : (
            <p className="text-sm text-slate-500">No coordinates for one of the airports, so the map cannot be drawn.</p>
          )}
          {d.advisories.length > 0 && mapAdvisories.length === 0 && (
            <p className="mt-2 text-xs text-slate-500">This brief was saved before area outlines were stored. Re-run it to see AIRMET and SIGMET areas on the map.</p>
          )}
        </div>
        <div className={card}>
          <TabIntro title="Route profile" ask="the route profile (terrain, flight path, icing, turbulence, temperature and wind by altitude)" related={[]}>
            Side view of the flight. Switch layers to see where each hazard sits.
            {brief.source === 'awc' && ' On free data, icing and turbulence are AIRMET and SIGMET bands, not a model.'}
          </TabIntro>
          <ProfileChart profile={d.profile} cross={d.cross} terrain={d.terrain.spans} terrainKind={d.terrain.kind} distanceNm={d.distanceNm} cruiseAltFt={d.cruiseAltFt} dep={d.dep} dest={d.dest} />
        </div>
      </section>
    ),

    adverse: (
      <section>
        <TabIntro title="Adverse conditions" ask="the adverse conditions: SIGMETs, AIRMETs, pilot reports, TFRs and NOTAMs" related={inTab('adverse')} />
        <div className="grid gap-4 lg:grid-cols-2">
          <div className={card}>
            <h3 className="font-semibold text-slate-900">SIGMETs ({sigmets.length})</h3>
            <div className="mt-2 space-y-2">
              {sigmets.length === 0 && <p className="text-sm text-slate-500">None cover the route.</p>}
              {sigmets.map((a, i) => (
                <pre key={i} className={pre}>{a.detail}</pre>
              ))}
            </div>
          </div>
          <div className={card}>
            <h3 className="font-semibold text-slate-900">G-AIRMETs ({airmets.length})</h3>
            <ul className="mt-2 space-y-1.5 text-sm text-slate-700">
              {airmets.length === 0 && <li className="text-slate-500">None cover the route.</li>}
              {airmets.map((a, i) => (
                <li key={i} className="rounded-lg bg-slate-50 px-3 py-2">
                  <span className="font-semibold text-slate-900">{a.hazard.replace(/_/g, ' ')}</span>
                  {a.severity ? ` · ${a.severity}` : ''}
                  {a.baseFt != null || a.topFt != null ? ` · ${a.baseFt ? ft(a.baseFt) : 'surface'} to ${ft(a.topFt)}` : ''}
                  {a.validFromMs ? ` · valid ${zulu(a.validFromMs, true)}` : ''}
                </li>
              ))}
            </ul>
          </div>
          <div className={card}>
            <h3 className="font-semibold text-slate-900">Pilot reports ({d.pireps.length})</h3>
            <div className="mt-2 max-h-96 space-y-2 overflow-y-auto">
              {d.pireps.length === 0 && <p className="text-sm text-slate-500">No recent PIREPs near the route.</p>}
              {d.pireps.map((p, i) => (
                <pre key={i} className={`${pre} ${p.urgent ? 'ring-2 ring-red-400' : ''}`}>{p.raw}</pre>
              ))}
            </div>
          </div>
          <div className={card}>
            <h3 className="font-semibold text-slate-900">TFRs ({d.tfrs.length})</h3>
            <div className="mt-2 space-y-3 text-sm">
              {d.tfrs.length === 0 && <p className="text-slate-500">{brief.source === 'awc' ? 'Not part of a free-data brief. Check them separately.' : 'None on the route.'}</p>}
              {d.tfrs.map((t, i) => (
                <details key={i}>
                  <summary className="cursor-pointer font-medium text-slate-800">
                    {t.name}
                    {t.passing && <span className="ml-2 font-normal text-slate-500">passing {t.passing}</span>}
                  </summary>
                  <pre className={pre}>{t.text}</pre>
                </details>
              ))}
            </div>
          </div>
          <details className={`${card} lg:col-span-2`}>
            <summary className="cursor-pointer list-none font-semibold text-slate-900">
              NOTAMs ({d.notams.dep.length + d.notams.dest.length} at your airports{d.notams.enrouteCount ? `, ${d.notams.enrouteCount} en route` : ''}) <span className="text-sm font-normal text-sky-700">show</span>
            </summary>
            <div className="mt-3 space-y-3 text-sm">
              {brief.source === 'awc' && <p className="text-slate-500">Not part of a free-data brief. Check them separately.</p>}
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
              {d.notams.enrouteCount > 0 && <p className="text-slate-500">En-route NOTAMs are counted but not listed. Read them in ForeFlight.</p>}
            </div>
          </details>
        </div>
      </section>
    ),

    surface: (
      <section className={card}>
        <TabIntro title="Surface analysis & prog charts" ask="the surface analysis chart and what the fronts and pressure systems mean for this flight" related={[]}>
          Live charts from the Aviation Weather Center, not saved with this brief. Click the chart for full size.
        </TabIntro>
        <SurfaceChart etdMs={d.etdMs} />
      </section>
    ),

    wx: (
      <section className={card}>
        <TabIntro title="METARs & TAFs" ask="the METARs and TAFs at the stations along the route" related={inTab('wx')}>
          Stations within 25 NM of the direct track. Click a station for the raw text.
        </TabIntro>
        <div className="overflow-x-auto">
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
                const end = s.role !== 'enroute'
                return (
                  <tr key={s.id} className="border-b border-slate-100 align-top last:border-0">
                    <td className="py-2 pr-3">
                      <details open={end}>
                        <summary className="cursor-pointer list-none font-semibold text-slate-900">
                          {s.id}
                          {end && <span className="ml-1.5 text-xs font-normal text-slate-500">{s.role}</span>}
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
                    <td className="py-2 tabular-nums text-slate-700">{windTxt(show)}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          {stations.length === 0 && <p className="py-4 text-sm text-slate-500">No station data.</p>}
        </div>
      </section>
    ),

    winds: (
      <section className="space-y-6">
        <div className={card}>
          <TabIntro title="Surface winds" ask="the surface winds at departure and destination, and the crosswind" related={inTab('winds')} />
          <div className="grid gap-3 sm:grid-cols-2">
            {([
              ['Departure', d.dep, depSt, d.etdMs],
              ['Arrival', d.dest, destSt, d.etaMs],
            ] as const).map(([what, name, st, ms]) => {
              const w = st ? wxAt(st, ms) : null
              return (
                <div key={what} className="rounded-xl bg-slate-50 px-4 py-3">
                  <p className="text-xs uppercase tracking-wide text-slate-500">
                    {what} · {name} · {zulu(ms)}
                  </p>
                  <p className="mt-0.5 text-lg font-semibold tabular-nums text-slate-900">{windTxt(w?.obs)}</p>
                  <p className="text-xs text-slate-500">
                    {!w ? 'No report' : w.basis === 'taf' ? 'Forecast' : w.basis === 'metar' ? 'Observed' : 'Old observation, no forecast'}
                    {w?.tempo && w.tempo.windKt != null ? ` · at times ${windTxt(w.tempo)}` : ''}
                    {w?.obs.shear ? ` · wind shear ${String(w.obs.shear.dir).padStart(3, '0')}° ${w.obs.shear.kt} kt at ${ft(w.obs.shear.hgtFt > 10000 ? w.obs.shear.hgtFt / 100 : w.obs.shear.hgtFt)}` : ''}
                  </p>
                </div>
              )
            })}
          </div>
        </div>
        <div className={card}>
          <TabIntro title="Winds aloft" ask="the winds aloft along the route and which altitude gives the best wind" related={[]}>
            Direction (true) / knots by altitude along the route. Your cruise level is outlined.
          </TabIntro>
          {wind ? (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[560px] border-separate border-spacing-0 text-center text-sm tabular-nums">
                <thead className="text-xs text-slate-500">
                  <tr>
                    <th className="py-1.5 pr-2 text-left font-medium">Altitude</th>
                    {segIdx.map((s) => (
                      <th key={s} className="px-1 py-1.5 font-medium">
                        {Math.round(d.cross.segments[s].fromNm)}–{Math.round(d.cross.segments[s].toNm)} NM
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {lvlIdx.map((l) => (
                    <tr key={l} className={l === cruiseLvl ? 'font-semibold text-slate-900 outline outline-2 -outline-offset-1 outline-sky-500' : 'text-slate-700'}>
                      <td className="border-t border-slate-100 py-1.5 pr-2 text-left">
                        {ft(d.cross.levelsFt[l])}
                        {l === cruiseLvl && <span className="ml-1 text-xs font-medium text-sky-700">cruise</span>}
                      </td>
                      {segIdx.map((s) => {
                        const c = wind[s]?.[l]
                        return (
                          <td key={s} className={`border-t border-slate-100 px-1 py-1.5 ${c ? windFill(c.kt) : ''}`}>
                            {c ? `${String(Math.round(c.dir)).padStart(3, '0')}/${Math.round(c.kt)}` : '—'}
                          </td>
                        )
                      })}
                    </tr>
                  ))}
                  {track != null && (
                    <tr className="text-xs text-slate-600">
                      <td className="border-t border-slate-200 py-1.5 pr-2 text-left font-medium">Along track at cruise</td>
                      {segIdx.map((s) => {
                        const c = wind[s]?.[cruiseLvl]
                        const hw = c ? Math.round(windComponents(c.dir, c.kt, track).headwind) : null
                        return (
                          <td key={s} className="border-t border-slate-200 px-1 py-1.5">
                            {hw == null ? '—' : hw === 0 ? 'calm' : hw > 0 ? `${hw} head` : `${-hw} tail`}
                          </td>
                        )
                      })}
                    </tr>
                  )}
                </tbody>
              </table>
              <p className="mt-2 text-xs text-slate-500">
                Shaded from 20 kt.{track != null ? ` Head or tail is against the direct track (${String(Math.round(track)).padStart(3, '0')}° true).` : ''}
                {d.avgWindComponentKt != null ? ` ForeFlight’s average for the whole flight: ${Math.abs(Math.round(d.avgWindComponentKt))} kt ${d.avgWindComponentKt < 0 ? 'headwind' : 'tailwind'}.` : ''}
              </p>
            </div>
          ) : (
            <p className="text-sm text-slate-500">No winds-aloft grid on this brief.</p>
          )}
        </div>
        {wind && (
          <div className={card}>
            <h3 className="mb-3 font-semibold text-slate-900">Wind against terrain and your flight path</h3>
            <ProfileChart profile={d.profile} cross={d.cross} terrain={d.terrain.spans} terrainKind={d.terrain.kind} distanceNm={d.distanceNm} cruiseAltFt={d.cruiseAltFt} dep={d.dep} dest={d.dest} initialLayer="wind" />
          </div>
        )}
      </section>
    ),
  }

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
        <div className="flex flex-wrap items-center justify-end gap-2">
          {plan && (
            <RefreshBrief
              planId={plan.id}
              briefId={brief.id}
              planEtdMs={plan.etd ? Date.parse(plan.etd) : null}
              briefEtdMs={d.etdMs}
              initialJob={(planJobs?.[0] ?? null) as React.ComponentProps<typeof RefreshBrief>['initialJob']}
            />
          )}
          <AskClaudeButton />
        </div>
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
          <span className="ml-auto inline-flex items-center gap-1 text-xs text-slate-500">
            {byClaude ? <Sparkles className="h-3.5 w-3.5" /> : <ListChecks className="h-3.5 w-3.5" />}
            {byClaude ? `Analysis by Claude from the ${brief.source === 'foreflight' ? 'ForeFlight briefing' : 'weather data'}` : brief.analysis ? 'Limit checks, summarized by Claude' : 'Automatic limit checks only'}
          </span>
        </div>
        <h2 className="mt-3 text-xl font-bold text-slate-900">{brief.analysis?.headline ?? top?.title ?? 'Nothing flagged against your limits'}</h2>
        <ul className="mt-2 max-w-3xl list-disc space-y-1 pl-5 text-slate-700">
          {why.map((b, i) => (
            <li key={i}>{b}</li>
          ))}
        </ul>
        {brief.analysis && (change.length > 0 || brief.analysis.alternatives.length > 0) && (
          <details className="mt-3">
            <summary className="cursor-pointer text-sm font-semibold text-sky-700 hover:underline">What would change it, and your options</summary>
            <div className="mt-2 grid gap-4 sm:grid-cols-2">
              <div>
                <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">What would change it</p>
                <ul className="mt-1 list-disc space-y-1 pl-5 text-sm text-slate-700">
                  {change.map((b, i) => (
                    <li key={i}>{b}</li>
                  ))}
                </ul>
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
          </details>
        )}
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

      <div className="mt-6">
        <BriefTabs tabs={tabs} panels={panels} />
      </div>

      {/* What it was judged against */}
      <details className={`mt-8 ${card}`}>
        <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-2">
          <h2 className={h2}>
            Judged against your minimums and {aircraft ? aircraft.tail : 'a generic aircraft'} <span className="text-sm font-normal text-sky-700">show</span>
          </h2>
          <Link href="/brief/settings" className="text-sm font-medium text-sky-700 hover:underline">
            Edit minimums &amp; aircraft
          </Link>
        </summary>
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
      </details>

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
