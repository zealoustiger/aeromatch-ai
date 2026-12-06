/**
 * Plain-text context for answering a pilot's question about one saved brief.
 * Everything Claude is allowed to assert about this flight is in here: the
 * rule findings with their evidence, the stations, the hazard grids. Pure.
 */
import type { AircraftCaps, Analysis, BriefData, Minimums } from './types.ts'
import { evaluateBrief, wxAt } from './rules.ts'
import { resolveAssessment } from './assess.ts'

const z = (ms: number) => new Date(ms).toISOString().replace(/:\d\d\.\d+Z$/, 'Z')
const grid = (title: string, d: BriefData, cells: (string | number | null)[][] | undefined) =>
  !cells
    ? ''
    : [`${title} (rows = route segments in NM, columns = altitude ft)`, `segment      ${d.cross.levelsFt.map((l) => String(l).padStart(8)).join('')}`]
        .concat(cells.map((row, s) => `${`${Math.round(d.cross.segments[s].fromNm)}-${Math.round(d.cross.segments[s].toNm)}`.padEnd(12)} ${row.map((v) => String(v ?? '-').padStart(8)).join('')}`))
        .join('\n') + '\n\n'

/** `includeAssessment: false` gives the raw material only, for writing a fresh analysis. */
export function buildChatContext(d: BriefData, mins: Minimums, caps: AircraftCaps, analysis: Analysis | null, includeAssessment = true): string {
  const evaluation = evaluateBrief(d, mins, caps)
  const assessed = resolveAssessment(analysis, evaluation)
  const terrainMax = Math.max(0, ...d.terrain.spans.map((t) => t.ft))
  const out: string[] = []
  out.push(
    `FLIGHT: ${d.dep} to ${d.dest}, ${d.rules}, cruise ${d.cruiseAltFt} ft, route ${d.route}`,
    `ETD ${z(d.etdMs)}  ETA ${z(d.etaMs)}  distance ${Math.round(d.distanceNm)} NM  ETE ${Math.round(d.eteMin)} min  wind component ${d.avgWindComponentKt ?? 'n/a'} kt`,
    `Aircraft: ${d.aircraftLabel ?? 'generic'}  |  data source: ${d.source === 'foreflight' ? 'ForeFlight + Aviation Weather Center' : 'Aviation Weather Center + GFS (free data)'}, pulled ${z(d.generatedMs)}`,
    d.fuel ? `Fuel (ForeFlight plan): trip ${d.fuel.tripMin} min, at landing ${d.fuel.landingMin} min, final reserve ${d.fuel.finalReserveMin} min` : 'Fuel: not available',
    '',
    `PILOT MINIMUMS: ${JSON.stringify(mins)}`,
    `AIRCRAFT CAPABILITIES: ${JSON.stringify(caps)}`,
    ''
  )
  if (includeAssessment) {
    out.push(
      `VERDICT ON THE PAGE: ${assessed.verdict.toUpperCase()} (${assessed.by === 'claude' ? "from Claude's saved analysis" : 'from automatic limit checks; no Claude analysis on this brief'})`,
      'FINDINGS (the risks shown on the page, most serious first):'
    )
    assessed.risks.forEach((f, i) => {
      out.push(`${i + 1}. id=${f.id} [${f.severity}] ${f.title}${f.where ? ` (${f.where})` : ''} — ${f.detail.replace(/\n/g, ' ')}`)
      const opts = assessed.options[f.id]
      if (opts?.length) out.push(`   options: ${opts.join(' | ')}`)
    })
    if (!assessed.risks.length) out.push('(none)')
    if (analysis) out.push('', `SAVED SUMMARY: ${analysis.headline} — ${analysis.why.replace(/\n/g, ' ')} What would change it: ${analysis.whatWouldChangeIt.replace(/\n/g, ' ')}`)
    out.push('')
  }
  out.push('LIMIT CHECKS (arithmetic against the minimums and aircraft limits; failed ones first):')
  evaluation.findings.forEach((f) => {
    out.push(`- check=${f.id} [${f.severity}] ${f.title}${f.where ? ` (${f.where})` : ''} — ${f.detail}${f.limit ? ` | limit ${f.limit.name}: yours ${f.limit.yours}, this flight ${f.limit.actual}` : ''}`)
    f.evidence.slice(0, 4).forEach((e) => out.push(`   ${e.label}: ${e.raw.slice(0, 600)}`))
  })
  if (!evaluation.findings.length) out.push('(none failed)')

  out.push('', 'STATIONS ALONG ROUTE (along NM, off-track NM, now, forecast when passing):')
  for (const s of d.stations.filter((x) => x.role !== 'enroute' || x.offNm <= 25)) {
    const w = wxAt(s, s.etaMs)
    const f = w && w.basis === 'taf' ? w.obs : null
    out.push(
      `${s.id} ${s.role} ${Math.round(s.alongNm)}NM off ${Math.round(s.offNm)}NM pass ${z(s.etaMs)} | now ${s.metar?.raw ?? 'no METAR'} | forecast ${
        f ? `${f.cat} cig ${f.ceilingFt ?? 'none'} vis ${f.visSm ?? '?'} wind ${f.windDir ?? 'VRB'}/${f.windKt ?? '?'}${f.gustKt ? `G${f.gustKt}` : ''} ${f.wx ?? ''}` : 'no TAF'
      }`
    )
    if (s.role !== 'enroute' && s.taf?.raw) out.push(`   ${s.taf.raw}`)
  }

  out.push(
    '',
    grid('ICING SEVERITY 0-4', d, d.cross.icing),
    grid('TURBULENCE 0-1 (light <0.35, moderate <0.65, severe above)', d, d.cross.turb),
    grid('TEMPERATURE C', d, d.cross.tempC),
    grid('WIND dir/kt', d, d.cross.wind?.map((r) => r.map((c) => (c ? `${Math.round(c.dir)}/${Math.round(c.kt)}` : null)))),
    `TERRAIN (${d.terrain.kind === 'mora' ? 'grid MORA' : 'elevation on direct track'}): max ${terrainMax} ft; ${d.terrain.spans
      .filter((_, i, a) => i % Math.max(1, Math.ceil(a.length / 14)) === 0)
      .map((t) => `${Math.round(t.fromNm)}NM:${t.ft}`)
      .join(' ')}`,
    `FLIGHT PATH: ${d.profile.map((p) => `${Math.round(p.nm)}NM:${p.altFt}ft`).join(' ')}`,
    '',
    `ADVISORIES: ${d.advisories.map((a) => a.detail.replace(/\s+/g, ' ').slice(0, 400)).join(' || ') || 'none'}`,
    `PIREPS: ${d.pireps.slice(0, 25).map((p) => `${p.urgent ? '[URGENT] ' : ''}${p.raw}`).join(' || ') || 'none'}`,
    `TFRS: ${d.tfrs.map((t) => `${t.name} (passing ${t.passing ?? '?'})`).join('; ') || (d.source === 'awc' ? 'not included in free-data briefs' : 'none')}`,
    `NOTAMS ${d.dep}: ${d.notams.dep.slice(0, 40).join(' | ') || 'none listed'}`,
    `NOTAMS ${d.dest}: ${d.notams.dest.slice(0, 40).join(' | ') || 'none listed'}`,
    `DATA GAPS: ${d.gaps.join(' ') || 'none'}`
  )
  return out.join('\n')
}

/** How Claude should answer questions asked from the brief page. */
export const CHAT_INSTRUCTIONS = `You are answering a pilot's question about one saved flight brief on ClubHanger.
- Ground every weather or flight fact in the brief context. If the context does not contain it, say so; you may fetch fresh data with ForeFlight tools if they are available, and say that you did and when.
- The verdict and FINDINGS are what the page shows, from the saved analysis. Explain and reason about them. If data in the context contradicts one, say so plainly instead of defending it. Never declare a flight safe.
- Be direct and brief: a few sentences or a short list. Use the pilot's own minimums and aircraft limits when they matter.
- This is a decision aid, not an official briefing. The pilot in command decides. Do not repeat that disclaimer in every answer.
- Plain text only, no markdown headers or tables.
- The first time you rely on a finding, put its id in double square brackets right after the sentence, like [[crosswind-destination]]. The page turns that into a link that jumps to the finding. Use only ids listed in FINDINGS, at most once each.
- A PILOT message that starts with "Re: <thing>" is asking about that specific finding or part of the page. Answer about that thing first.`
