/**
 * Parser for the markdown briefing ForeFlight's AI connector returns
 * (`generate_flight_briefing` → `briefing_markdown`).
 *
 * It extracts what only ForeFlight has — the performance-planned flight path,
 * the icing / turbulence / temperature / wind cross-section, grid MORA terrain,
 * fuel, TFRs and NOTAMs — plus the list of weather stations along the route.
 * METARs and TAFs are re-fetched by station id from AWC (see awc.ts), since the
 * briefing's TAF blocks carry no station identifier.
 *
 * Pure text → data; no network. Tolerant by design: a section that is absent
 * or reshaped yields an entry in `gaps`, not a throw.
 */
import type { BriefData, CrossSection, FlightRules, Pirep, ProfilePoint, TerrainSpan, Tfr, WindCell } from './types.ts'

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC']

type Section = { title: string; level: number; lines: string[] }

function sections(md: string): Section[] {
  const out: Section[] = []
  let cur: Section | null = null
  // No fence tracking on purpose: the briefing sometimes leaves a code fence
  // unbalanced, which would otherwise swallow every heading after it.
  for (const line of md.split(/\r?\n/)) {
    const m = /^(#{2,4})\s+(.*)$/.exec(line)
    if (m) {
      cur = { title: m[2].trim(), level: m[1].length, lines: [] }
      out.push(cur)
    } else if (cur) cur.lines.push(line)
  }
  return out
}

/** Markdown table → array of row objects keyed by header. */
function table(lines: string[]): Record<string, string>[] {
  const rows = lines.filter((l) => l.trim().startsWith('|')).map((l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim()))
  if (rows.length < 2) return []
  const [head, ...rest] = rows
  return rest.filter((r) => !r.every((c) => /^:?-+:?$/.test(c))).map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])))
}

const hhmm = (s: string): number | null => {
  const m = /^(\d+):(\d{2})$/.exec(s.trim())
  return m ? parseInt(m[1], 10) * 60 + parseInt(m[2], 10) : null
}
const flFt = (s: string): number => {
  const m = /(\d+)/.exec(s)
  return m ? parseInt(m[1], 10) * 100 : 0
}
/** Fenced code blocks in a run of lines, each joined to one string. */
function codeBlocks(lines: string[]): string[] {
  const out: string[] = []
  let buf: string[] | null = null
  for (const l of lines) {
    if (l.startsWith('```')) {
      if (buf) {
        out.push(buf.join('\n').trim())
        buf = null
      } else buf = []
    } else if (buf) buf.push(l)
  }
  return out.filter(Boolean)
}

export type ForeflightParse = {
  data: Omit<BriefData, 'stations' | 'airports' | 'advisories'>
  /** Weather stations ForeFlight lists along the route, in order. */
  stationIds: string[]
}

export function parseForeflightBriefing(md: string, nowMs = Date.now()): ForeflightParse {
  const secs = sections(md)
  const gaps: string[] = []
  const top = (name: string) => secs.find((s) => s.level === 2 && s.title.toLowerCase() === name.toLowerCase())
  /** Subsections (level ≥3) that follow a level-2 section, until the next level-2. */
  const under = (name: string): Section[] => {
    const i = secs.findIndex((s) => s.level === 2 && s.title.toLowerCase() === name.toLowerCase())
    if (i < 0) return []
    const out: Section[] = []
    for (let j = i + 1; j < secs.length && secs[j].level > 2; j++) out.push(secs[j])
    return out
  }

  // ── Summary ──────────────────────────────────────────────────────────
  const title = /^#\s+Flight Briefing:\s*(\S+)\s*->\s*(\S+)/m.exec(md)
  const summary = top('Summary')
  const headline = summary?.lines.find((l) => l.startsWith('**') && l.includes('|')) ?? ''
  const headCells = headline.split('|').map((c) => c.replace(/\*\*/g, '').trim())
  const dep = (title?.[1] ?? headCells[0]?.split(/[—-]/)[0] ?? '').trim().toUpperCase()
  const dest = (title?.[2] ?? headCells[0]?.split(/[—-]/)[1] ?? '').trim().toUpperCase()
  const rules: FlightRules = /IFR/.test(headCells[3] ?? '') ? 'IFR' : 'VFR'
  const fields = Object.fromEntries(table(summary?.lines ?? []).map((r) => [r.Field, r.Value]))
  const dateM = /(\d{2})([A-Z]{3})(\d{4})/.exec(headCells[1] ?? '')
  const zulu = (s: string | undefined, baseMs: number | null): number | null => {
    const m = /(\d{2}):?(\d{2})Z/.exec(s ?? '')
    if (!m || baseMs == null) return null
    return baseMs + (parseInt(m[1], 10) * 60 + parseInt(m[2], 10)) * 60000
  }
  const dayMs = dateM ? Date.UTC(parseInt(dateM[3], 10), MONTHS.indexOf(dateM[2]), parseInt(dateM[1], 10)) : null
  const etdMs = zulu(fields.ETD, dayMs) ?? nowMs
  let etaMs = zulu(fields.ETA, dayMs) ?? etdMs
  if (etaMs < etdMs) etaMs += 86400000
  if (dayMs == null) gaps.push('Could not read the departure date from the ForeFlight briefing; times assume today.')
  const routeLine = (() => {
    const i = summary?.lines.findIndex((l) => l.includes('**Route:**')) ?? -1
    return i >= 0 ? (summary?.lines.slice(i + 1).find((l) => l.trim()) ?? '').trim() : ''
  })()

  // ── Fuel ─────────────────────────────────────────────────────────────
  const fuelRows = table(top('Fuel Summary')?.lines ?? [])
  const fuelTime = (name: string) => {
    const r = fuelRows.find((x) => x['Fuel Category']?.replace(/\*/g, '').trim().toLowerCase() === name)
    return r ? hhmm(r.Time ?? '') : null
  }
  const fuel = fuelRows.length ? { tripMin: fuelTime('trip'), landingMin: fuelTime('landing'), finalReserveMin: fuelTime('final reserve') } : null

  // ── Vertical cross-section ───────────────────────────────────────────
  const xs = under('Vertical Cross-Section Data')
  const sub = (prefix: string) => xs.find((s) => s.title.toLowerCase().startsWith(prefix.toLowerCase()))
  const profile: ProfilePoint[] = table(sub('Flight Path Profile')?.lines ?? []).map((r) => {
    let t = zulu(r['Time (UTC)'], dayMs) ?? etdMs
    if (t < etdMs - 3600000) t += 86400000
    return { nm: parseFloat(r['Distance (NM)']) || 0, altFt: flFt(r.FL), timeMs: t }
  })
  if (!profile.length) gaps.push('ForeFlight did not include a flight path profile.')

  const grid = (prefix: string) => {
    const rows = table(sub(prefix)?.lines ?? [])
    if (!rows.length) return null
    const levelKeys = Object.keys(rows[0]).filter((k) => /^FL\d+$/.test(k))
    return {
      segments: rows.map((r) => {
        const m = /([\d.]+)\s*-\s*([\d.]+)/.exec(r.Segment ?? '')
        return { fromNm: m ? parseFloat(m[1]) : 0, toNm: m ? parseFloat(m[2]) : 0 }
      }),
      levelsFt: levelKeys.map(flFt),
      cells: rows.map((r) => levelKeys.map((k) => r[k])),
    }
  }
  const gIce = grid('Icing Severity')
  const gTurb = grid('Turbulence Risk')
  const gTemp = grid('Temperature')
  const gWind = grid('Wind')
  const ref = gIce ?? gTurb ?? gTemp ?? gWind
  // The four grids share one segment/level layout; guard in case they ever diverge.
  const same = (g: typeof ref) => g != null && ref != null && g.levelsFt.join() === ref.levelsFt.join() && g.segments.length === ref.segments.length
  const cross: CrossSection = { segments: ref?.segments ?? [], levelsFt: ref?.levelsFt ?? [] }
  if (same(gIce)) cross.icing = gIce!.cells.map((row) => row.map((c) => parseFloat(c) || 0))
  else gaps.push('ForeFlight did not include an icing forecast grid.')
  if (same(gTurb)) cross.turb = gTurb!.cells.map((row) => row.map((c) => parseFloat(c) || 0))
  else gaps.push('ForeFlight did not include a turbulence forecast grid.')
  if (same(gTemp)) cross.tempC = gTemp!.cells.map((row) => row.map((c) => (Number.isFinite(parseFloat(c)) ? parseFloat(c) : null)))
  if (same(gWind))
    cross.wind = gWind!.cells.map((row) =>
      row.map((c): WindCell => {
        const m = /(\d+)\s*\/\s*(\d+)/.exec(c)
        return m ? { dir: parseInt(m[1], 10), kt: parseInt(m[2], 10) } : null
      })
    )

  const spans: TerrainSpan[] = table(sub('Terrain')?.lines ?? [])
    .map((r) => ({ fromNm: parseFloat(r['From (NM)']), toNm: parseFloat(r['To (NM)']), ft: flFt(r['MORA (FL)'] ?? '') }))
    .filter((t) => Number.isFinite(t.fromNm) && Number.isFinite(t.toNm) && t.toNm > t.fromNm)
  if (!spans.length) gaps.push('ForeFlight did not include terrain (grid MORA) data.')

  // ── Stations ─────────────────────────────────────────────────────────
  const stationIds: string[] = []
  for (const s of [top('METARs'), ...under('METARs')]) {
    for (const l of s?.lines ?? []) {
      const m = /^\*\*([A-Z0-9]{3,4})\*\*\s*-\s*Flight Category/.exec(l)
      if (m && !stationIds.includes(m[1])) stationIds.push(m[1])
    }
  }

  // ── PIREPs ───────────────────────────────────────────────────────────
  const pireps: Pirep[] = []
  const seenPirep = new Set<string>()
  for (const s of under('PIREPs')) {
    for (const raw of codeBlocks(s.lines)) {
      // ForeFlight repeats urgent reports with and without the WMO header.
      const key = raw.replace(/^.*?\b([A-Z0-9]{3,4} UU?A )/, '$1')
      if (seenPirep.has(key)) continue
      seenPirep.add(key)
      pireps.push({ raw: key, urgent: /urgent/i.test(s.title) || /\bUUA\b/.test(raw) })
    }
  }

  // ── TFRs ─────────────────────────────────────────────────────────────
  const tfrs: Tfr[] = under('Temporary Flight Restrictions').map((s) => ({
    name: s.title,
    passing: s.lines.find((l) => /^- Passing:/.test(l))?.replace(/^- Passing:\s*/, '') ?? null,
    text: codeBlocks(s.lines).join('\n').slice(0, 1500),
  }))

  // ── NOTAMs ───────────────────────────────────────────────────────────
  const notams = { dep: [] as string[], dest: [] as string[], enrouteCount: 0 }
  let bucket: 'dep' | 'dest' | 'enroute' | null = null
  for (const s of under('NOTAMs')) {
    if (s.level === 3) bucket = /^Departure/i.test(s.title) ? 'dep' : /^Destination/i.test(s.title) ? 'dest' : 'enroute'
    const items = s.lines.filter((l) => l.startsWith('- ')).map((l) => l.slice(2).trim())
    if (bucket === 'dep') notams.dep.push(...items)
    else if (bucket === 'dest') notams.dest.push(...items)
    else if (bucket === 'enroute') notams.enrouteCount += items.length
  }

  const distanceNm = parseFloat(fields.Distance ?? '') || (profile.length ? profile[profile.length - 1].nm : 0)
  const cruiseAltFt = profile.length ? Math.max(...profile.map((p) => p.altFt)) : 0
  const aircraftLabel = headCells[2] && !/TAILNO/.test(headCells[2]) ? headCells[2] : (/\(([^)]+)\)/.exec(headCells[2] ?? '')?.[1] ?? null)

  return {
    stationIds,
    data: {
      version: 1,
      source: 'foreflight',
      generatedMs: nowMs,
      dep,
      dest,
      route: routeLine || 'DCT',
      rules,
      cruiseAltFt,
      etdMs,
      etaMs,
      distanceNm,
      eteMin: hhmm(fields.ETE ?? '') ?? Math.round((etaMs - etdMs) / 60000),
      avgTasKt: parseFloat(fields['Avg TAS'] ?? '') || null,
      avgWindComponentKt: Number.isFinite(parseFloat(fields['Avg Wind Component'] ?? '')) ? parseFloat(fields['Avg Wind Component']) : null,
      aircraftLabel,
      fuel,
      profile,
      cross,
      terrain: { kind: 'mora', spans },
      pireps,
      tfrs,
      notams,
      gaps,
    },
  }
}
