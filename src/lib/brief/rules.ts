/**
 * Flight Brief rules engine — deterministic, no network, no LLM.
 *
 * Takes one normalized `BriefData` plus the pilot's personal minimums and the
 * aircraft's capabilities and returns ranked findings. Everything a finding
 * claims is backed by `evidence` (the raw report it came from), so the UI can
 * always show "why" and an LLM summary written on top of these findings has
 * nothing to invent.
 *
 * Bias: conservative. A missing report is a finding, never a pass.
 */
import type {
  AircraftCaps,
  BriefData,
  Evaluation,
  Evidence,
  Finding,
  Minimums,
  Station,
  TafPeriod,
  WxObs,
} from './types.ts'
import { densityAltitudeFt, distanceNm, isNight, profileAt, windComponents } from './geo.ts'

const ft = (n: number) => `${Math.round(n).toLocaleString('en-US')} ft`
const z = (ms: number) => {
  const d = new Date(ms)
  return `${String(d.getUTCHours()).padStart(2, '0')}${String(d.getUTCMinutes()).padStart(2, '0')}Z`
}
const ICING_WORD = ['none', 'trace', 'light', 'moderate', 'severe']
const sm = (v: number | null) => (v == null ? '?' : `${Math.round(v * 10) / 10}`)

/** Collapse adjacent segments into "a–b NM" ranges. */
function ranges(segs: { fromNm: number; toNm: number }[]): string {
  const out: { fromNm: number; toNm: number }[] = []
  for (const s of [...segs].sort((a, b) => a.fromNm - b.fromNm)) {
    const last = out[out.length - 1]
    if (last && s.fromNm <= last.toNm + 0.5) last.toNm = Math.max(last.toNm, s.toNm)
    else out.push({ ...s })
  }
  return out.map((r) => `${Math.round(r.fromNm)}–${Math.round(r.toNm)} NM`).join(', ')
}

/** Our reading of ForeFlight's 0–1 turbulence index. Shown next to the raw value. */
export function turbulenceClass(v: number): 'smooth' | 'light' | 'moderate' | 'severe' {
  if (v < 0.15) return 'smooth'
  if (v < 0.35) return 'light'
  if (v < 0.65) return 'moderate'
  return 'severe'
}

export type WxAt = {
  obs: WxObs
  /** Worst-case overlay (TEMPO/PROB) valid at the same time, if any. */
  tempo: TafPeriod | null
  basis: 'taf' | 'metar' | 'stale-metar'
  label: string
}

/** Forecast (preferred) or observed weather at a station for a given time. */
export function wxAt(st: Station, ms: number): WxAt | null {
  if (st.taf) {
    const live = st.taf.periods.filter((p) => ms >= p.fromMs && ms < p.toMs)
    const isOverlay = (p: TafPeriod) => p.change === 'TEMPO' || p.change === 'PROB' || (p.prob ?? 0) > 0
    const prevailing = live.filter((p) => !isOverlay(p)).pop()
    const tempo = live.filter(isOverlay).pop() ?? null
    if (prevailing) return { obs: prevailing, tempo, basis: 'taf', label: `${st.id} TAF for ${z(prevailing.fromMs)}–${z(prevailing.toMs)}` }
  }
  if (st.metar) {
    const ageH = Math.abs(ms - st.metar.obsMs) / 3600000
    return ageH <= 2
      ? { obs: st.metar, tempo: null, basis: 'metar', label: `${st.id} METAR ${z(st.metar.obsMs)}` }
      : {
          obs: st.metar,
          tempo: null,
          basis: 'stale-metar',
          label: `${st.id} METAR ${z(st.metar.obsMs)} (no forecast for ${z(ms)})`,
        }
  }
  return null
}

/**
 * Weather for an airport at a time. If the airport has no forecast for that
 * time, borrow the nearest TAF within 20 NM rather than judging tomorrow's
 * flight on a stale observation.
 */
export function wxForAirport(st: Station | null, all: Station[], ms: number): { st: Station; w: WxAt; proxyNm: number | null } | null {
  const own = st ? wxAt(st, ms) : null
  if (st && own && own.basis !== 'stale-metar') return { st, w: own, proxyNm: null }
  if (st) {
    const near = all
      .filter((o) => o.id !== st.id && o.taf)
      .map((o) => ({ o, d: distanceNm(st, o), w: wxAt(o, ms) }))
      .filter((r) => r.d <= 20 && r.w?.basis === 'taf')
      .sort((a, b) => a.d - b.d)[0]
    if (near?.w) {
      return { st: near.o, w: { ...near.w, label: `${near.w.label} (nearest forecast, ${Math.round(near.d)} NM from ${st.id})` }, proxyNm: near.d }
    }
  }
  return st && own ? { st, w: own, proxyNm: null } : null
}

/**
 * Forecasts change at period boundaries and flights run late, so judge an
 * airport on the worst of 45 minutes before to an hour after the planned time.
 */
function worstInWindow(
  st: Station | null,
  all: Station[],
  ms: number,
  badness: (w: WxAt) => number
): { st: Station; w: WxAt; proxyNm: number | null } | null {
  let best: { st: Station; w: WxAt; proxyNm: number | null } | null = null
  for (const t of [ms, ms - 45 * 60000, ms + 60 * 60000]) {
    const got = wxForAirport(st, all, t)
    if (got && (!best || badness(got.w) > badness(best.w))) best = got
  }
  return best
}
const CAT_RANK: Record<string, number> = { LIFR: 4, IFR: 3, MVFR: 2, VFR: 1, UNKN: 0 }
const cigVisBadness = (w: WxAt) => {
  const o = w.tempo && CAT_RANK[w.tempo.cat] > CAT_RANK[w.obs.cat] ? w.tempo : w.obs
  return CAT_RANK[o.cat] * 1e6 - Math.min(o.ceilingFt ?? 99999, 99999) - (o.visSm ?? 10)
}
const windBadness = (w: WxAt) => Math.max(w.obs.gustKt ?? w.obs.windKt ?? 0, w.tempo?.gustKt ?? w.tempo?.windKt ?? 0)

function rawOf(st: Station, w: WxAt): Evidence[] {
  const ev: Evidence[] = []
  if (w.basis === 'taf' && st.taf) ev.push({ label: `${st.id} TAF`, raw: st.taf.raw })
  if (st.metar?.raw) ev.push({ label: `${st.id} METAR`, raw: st.metar.raw })
  return ev
}

/** Worst of prevailing and TEMPO for one measure. */
function worst(w: WxAt, pick: (o: WxObs) => number | null, lowIsBad: boolean): { v: number | null; tempo: boolean } {
  const a = pick(w.obs)
  const b = w.tempo ? pick(w.tempo) : null
  if (b == null) return { v: a, tempo: false }
  if (a == null) return { v: b, tempo: true }
  const useB = lowIsBad ? b < a : b > a
  return { v: useB ? b : a, tempo: useB }
}

function pathAltitudes(data: BriefData, fromNm: number, toNm: number): number[] {
  const out: number[] = []
  const step = Math.max(2, (toNm - fromNm) / 8)
  for (let nm = fromNm; nm <= toNm + 0.01; nm += step) out.push(profileAt(data.profile, nm).altFt)
  return out
}

/** Column indexes of the levels the flight actually occupies in a segment (±1,500 ft). */
function levelsOnPath(data: BriefData, seg: { fromNm: number; toNm: number }): number[] {
  const alts = pathAltitudes(data, seg.fromNm, seg.toNm)
  const lo = Math.min(...alts) - 1500
  const hi = Math.max(...alts) + 1500
  return data.cross.levelsFt.map((l, i) => (l >= lo && l <= hi ? i : -1)).filter((i) => i >= 0)
}

export function evaluateBrief(data: BriefData, mins: Minimums, caps: AircraftCaps): Evaluation {
  const findings: Finding[] = []
  const add = (f: Omit<Finding, 'evidence' | 'limit' | 'where'> & Partial<Pick<Finding, 'evidence' | 'limit' | 'where'>>) =>
    findings.push({ evidence: [], limit: null, where: null, ...f })

  const dep = data.stations.find((s) => s.role === 'departure') ?? null
  const dest = data.stations.find((s) => s.role === 'destination') ?? null
  const enroute = data.stations.filter((s) => s.role === 'enroute' && s.offNm <= 25)
  const depPos = data.airports.dep
  const destPos = data.airports.dest
  const nightAt = (ms: number, a: { lat: number; lon: number } | null) => (a ? isNight(ms, a.lat, a.lon) : false)
  const depNight = nightAt(data.etdMs, depPos)
  const destNight = nightAt(data.etaMs, destPos)

  // ── Pilot qualification ────────────────────────────────────────────────
  if (data.rules === 'IFR' && (!mins.instrumentRated || !mins.instrumentCurrent)) {
    add({
      id: 'pilot-ifr',
      category: 'ceiling-vis',
      severity: 'nogo',
      score: 97,
      title: 'IFR flight, but you are not instrument current',
      detail: mins.instrumentRated
        ? 'Your profile says you hold an instrument rating but are not current. This brief was run as IFR.'
        : 'Your profile says you are not instrument rated. This brief was run as IFR.',
    })
  }
  if (data.rules === 'IFR' && !caps.ifrEquipped) {
    add({
      id: 'aircraft-ifr',
      category: 'aircraft',
      severity: 'nogo',
      score: 96,
      title: 'Aircraft is not IFR equipped',
      detail: 'The aircraft profile is marked as not IFR equipped.',
    })
  }

  // ── Night ──────────────────────────────────────────────────────────────
  if (depNight || destNight) {
    const which = depNight && destNight ? 'Departure and arrival are' : destNight ? 'Arrival is' : 'Departure is'
    if (!mins.nightOk) {
      add({
        id: 'night',
        category: 'night',
        severity: 'nogo',
        score: 86,
        title: `${which} after dark`,
        detail: `Your minimums say no night flying. ETD ${z(data.etdMs)}, ETA ${z(data.etaMs)}.`,
        limit: { name: 'Night flying', yours: 'No', actual: 'Night' },
      })
    } else {
      add({
        id: 'night',
        category: 'night',
        severity: 'info',
        score: 15,
        title: `${which} after dark`,
        detail:
          data.rules === 'VFR'
            ? `Your night VFR minimums (${ft(mins.vfrNightCeilingFt)}, ${mins.vfrNightVisSm} SM) were applied where it is dark.`
            : 'Check night currency and airport lighting NOTAMs.',
      })
    }
  }

  // ── Ceiling & visibility at the ends ───────────────────────────────────
  const endCheck = (own: Station | null, role: 'departure' | 'destination', ms: number, night: boolean) => {
    const name = role === 'departure' ? data.dep : data.dest
    const got = worstInWindow(own, data.stations, ms, cigVisBadness)
    const st = got?.st ?? null
    const w = got?.w ?? null
    if (!st || !w) {
      add({
        id: `wx-missing-${role}`,
        category: 'data',
        severity: 'caution',
        score: 44,
        title: `No weather report for ${name}`,
        detail: `There is no METAR or TAF for the ${role} airport. Missing data is not good weather: use the nearest reporting station below and the area forecast.`,
        where: name,
      })
      return
    }
    const reqCeil = data.rules === 'IFR' ? mins.ifrCeilingFt : night ? mins.vfrNightCeilingFt : mins.vfrCeilingFt
    const reqVis = data.rules === 'IFR' ? mins.ifrVisSm : night ? mins.vfrNightVisSm : mins.vfrVisSm
    const ceil = worst(w, (o) => o.ceilingFt, true)
    const vis = worst(w, (o) => o.visSm, true)
    const ceilBad = ceil.v != null && ceil.v < reqCeil
    const visBad = vis.v != null && vis.v < reqVis
    const actual = `${ceil.v != null ? ft(ceil.v) : 'no ceiling'} / ${vis.v != null ? `${sm(vis.v)} SM` : 'vis n/a'}${ceil.tempo || vis.tempo ? ' (TEMPO)' : ''}`
    const yours = `${ft(reqCeil)} / ${reqVis} SM${night && data.rules === 'VFR' ? ' (night)' : ''}`
    const limit = { name: `${data.rules} ceiling / visibility`, yours, actual }
    if (w.basis === 'stale-metar') {
      // Hours-old observation and no forecast anywhere nearby: report it, don't rule on it.
      add({
        id: `no-forecast-${role}`,
        category: 'data',
        severity: 'caution',
        score: ceilBad || visBad ? 47 : 40,
        title: `No forecast for ${name} at your ${role === 'departure' ? 'departure' : 'arrival'} time`,
        detail: `Neither ${name} nor any station within 20 NM has a TAF covering ${z(ms)}. The latest observation is ${actual} (${w.obs.cat}), ${Math.round(Math.abs(ms - (st.metar?.obsMs ?? ms)) / 3600000)} hours from your time. Your minimum is ${yours}. Missing data is not good weather.`,
        where: name,
        limit,
        evidence: rawOf(st, w),
      })
    } else if (ceilBad || visBad) {
      const canFileIfr = data.rules === 'VFR' && mins.instrumentRated && mins.instrumentCurrent && caps.ifrEquipped
      add({
        id: `ceiling-vis-${role}`,
        category: 'ceiling-vis',
        severity: 'nogo',
        score: role === 'destination' ? 88 : 84,
        title: `${name} below your ${data.rules} minimums at ${role === 'departure' ? 'departure' : 'arrival'}`,
        detail: `${w.label}: ${actual}, flight category ${w.tempo && (ceil.tempo || vis.tempo) ? w.tempo.cat : w.obs.cat}. Your minimum is ${yours}.${
          canFileIfr ? ' You are instrument current in an IFR airplane, so re-run this as IFR.' : ''
        }${w.basis === 'metar' ? ' This is the current observation, not a forecast.' : ''}`,
        where: name,
        limit,
        evidence: rawOf(st, w),
      })
    } else if ((ceil.v != null && ceil.v < reqCeil + 1000) || (vis.v != null && vis.v < reqVis + 2)) {
      add({
        id: `ceiling-vis-${role}`,
        category: 'ceiling-vis',
        severity: 'caution',
        score: 46,
        title: `${name} is close to your ${data.rules} minimums`,
        detail: `${w.label}: ${actual}. Your minimum is ${yours}. Little margin if the forecast slips.`,
        where: name,
        limit,
        evidence: rawOf(st, w),
      })
    }
    if (got?.proxyNm != null) {
      add({
        id: `no-taf-${role}`,
        category: 'data',
        severity: 'info',
        score: 28,
        title: `No terminal forecast for ${name}`,
        detail: `${name} has no TAF. The ceiling, visibility and wind checks used ${st.id}, ${Math.round(got.proxyNm)} NM away. Local conditions can differ.`,
        where: name,
      })
    }
    if (w.obs.wx?.includes('TS') || w.tempo?.wx?.includes('TS')) {
      add({
        id: `ts-${role}`,
        category: 'convective',
        severity: 'nogo',
        score: 92,
        title: `Thunderstorms forecast at ${name}`,
        detail: `${w.label} carries ${w.obs.wx?.includes('TS') ? w.obs.wx : w.tempo?.wx}.`,
        where: name,
        evidence: rawOf(st, w),
      })
    }
  }
  endCheck(dep, 'departure', data.etdMs, depNight)
  endCheck(dest, 'destination', data.etaMs, destNight)

  // ── Ceiling & visibility en route (VFR only) ───────────────────────────
  if (data.rules === 'VFR' && enroute.length) {
    const rows = enroute
      .map((st) => ({ st, w: wxAt(st, st.etaMs) }))
      .filter((r): r is { st: Station; w: WxAt } => r.w != null && r.w.basis !== 'stale-metar')
    const below = rows.filter(
      (r) =>
        (r.w.obs.ceilingFt != null && r.w.obs.ceilingFt < mins.vfrCeilingFt) ||
        (r.w.obs.visSm != null && r.w.obs.visSm < mins.vfrVisSm)
    )
    const ifr = rows.filter((r) => r.w.obs.cat === 'IFR' || r.w.obs.cat === 'LIFR')
    if (below.length) {
      const widespread = ifr.length >= 3 || (rows.length >= 4 && ifr.length / rows.length >= 0.25)
      const list = below
        .sort((a, b) => a.st.alongNm - b.st.alongNm)
        .map((r) => `${r.st.id} ${r.w.obs.cat} (${r.w.obs.ceilingFt != null ? ft(r.w.obs.ceilingFt) : 'no cig'}, ${sm(r.w.obs.visSm)} SM)`)
      add({
        id: 'ceiling-vis-enroute',
        category: 'ceiling-vis',
        severity: widespread ? 'nogo' : 'caution',
        score: widespread ? 82 : Math.min(66, 44 + below.length * 4),
        title: widespread
          ? `Widespread IFR along the route: ${ifr.length} of ${rows.length} stations`
          : `${below.length} of ${rows.length} en-route stations below your VFR minimums`,
        detail: `Forecast or observed when you pass: ${list.join(' · ')}.`,
        where: `${Math.round(below[0].st.alongNm)}–${Math.round(below[below.length - 1].st.alongNm)} NM`,
        limit: { name: 'VFR ceiling / visibility', yours: `${ft(mins.vfrCeilingFt)} / ${mins.vfrVisSm} SM`, actual: `${below.length} stations below` },
        evidence: below.slice(0, 6).flatMap((r) => rawOf(r.st, r.w).slice(0, 1)),
      })
    }
    const ts = rows.filter((r) => r.w.obs.wx?.includes('TS') || r.w.tempo?.wx?.includes('TS'))
    if (ts.length) {
      add({
        id: 'ts-enroute',
        category: 'convective',
        severity: 'caution',
        score: 64,
        title: `Thunderstorms forecast near the route (${ts.map((r) => r.st.id).join(', ')})`,
        detail: 'Terminal forecasts along the route carry thunderstorms when you pass.',
        evidence: ts.slice(0, 4).flatMap((r) => rawOf(r.st, r.w).slice(0, 1)),
      })
    }
  }

  // ── Surface wind ───────────────────────────────────────────────────────
  const windCheck = (own: Station | null, role: 'departure' | 'destination', ms: number) => {
    const got = worstInWindow(own, data.stations, ms, windBadness)
    const st = got?.st ?? null
    const w = got?.w ?? null
    const apt = role === 'departure' ? depPos : destPos
    const name = role === 'departure' ? data.dep : data.dest
    // A stale observation says nothing about the wind at your time.
    if (!st || !w || w.basis === 'stale-metar') return
    const wind = worst(w, (o) => o.windKt, false).v
    const gust = worst(w, (o) => o.gustKt, false).v
    const src = w.tempo && (w.tempo.gustKt ?? w.tempo.windKt ?? 0) > (w.obs.gustKt ?? w.obs.windKt ?? 0) ? w.tempo : w.obs
    const windTxt = `${src.windDir == null ? 'VRB' : String(src.windDir).padStart(3, '0')}° at ${src.windKt ?? '?'}${src.gustKt ? ` gusting ${src.gustKt}` : ''} kt`
    const ev = rawOf(st, w)
    if (gust != null && gust > mins.maxGustKt) {
      add({
        id: `gust-${role}`,
        category: 'wind',
        severity: 'nogo',
        score: 76,
        title: `Gusts to ${gust} kt at ${name}`,
        detail: `${w.label}: ${windTxt}. Your gust limit is ${mins.maxGustKt} kt.`,
        where: name,
        limit: { name: 'Max gust', yours: `${mins.maxGustKt} kt`, actual: `${gust} kt` },
        evidence: ev,
      })
    } else if (wind != null && wind > mins.maxWindKt) {
      add({
        id: `wind-${role}`,
        category: 'wind',
        severity: 'nogo',
        score: 72,
        title: `Surface wind ${wind} kt at ${name}`,
        detail: `${w.label}: ${windTxt}. Your wind limit is ${mins.maxWindKt} kt.`,
        where: name,
        limit: { name: 'Max wind', yours: `${mins.maxWindKt} kt`, actual: `${wind} kt` },
        evidence: ev,
      })
    } else if (gust != null && wind != null && gust - wind > mins.maxGustSpreadKt) {
      add({
        id: `gust-spread-${role}`,
        category: 'wind',
        severity: 'caution',
        score: 47,
        title: `Gust spread of ${gust - wind} kt at ${name}`,
        detail: `${w.label}: ${windTxt}. Your gust-spread limit is ${mins.maxGustSpreadKt} kt.`,
        where: name,
        limit: { name: 'Max gust spread', yours: `${mins.maxGustSpreadKt} kt`, actual: `${gust - wind} kt` },
        evidence: ev,
      })
    }
    const shear = w.obs.shear ?? w.tempo?.shear
    if (shear) {
      add({
        id: `llws-${role}`,
        category: 'wind',
        severity: 'caution',
        score: shear.kt >= 40 ? 59 : 50,
        title: `Low-level wind shear forecast at ${name}`,
        detail: `${w.label} carries wind shear: ${String(shear.dir).padStart(3, '0')}° at ${shear.kt} kt at ${ft(shear.hgtFt > 10000 ? shear.hgtFt / 100 : shear.hgtFt)} above the field, against ${windTxt} on the surface. Expect large airspeed swings on short final and after liftoff.`,
        where: name,
        evidence: ev,
      })
    }
    // Crosswind on the most favourable usable runway.
    const speed = src.gustKt ?? src.windKt
    const needRwy = Math.max(caps.minRunwayFt ?? 0, mins.minRunwayFt)
    const rwys = (apt?.runways ?? []).filter((r) => r.headingTrue != null)
    if (src.windDir != null && speed != null && speed > 0 && rwys.length) {
      const usable = rwys.filter((r) => (r.lengthFt ?? 0) >= needRwy)
      const pool = usable.length ? usable : rwys
      const best = pool
        .map((r) => ({ r, xw: windComponents(src.windDir as number, speed, r.headingTrue as number).crosswind }))
        .sort((a, b) => a.xw - b.xw)[0]
      const xwLimit = Math.min(mins.maxCrosswindKt, caps.maxDemoCrosswindKt ?? Infinity)
      const xw = Math.round(best.xw)
      const lim = { name: 'Max crosswind', yours: `${xwLimit} kt`, actual: `${xw} kt on runway ${best.r.id}` }
      const note = `${w.label}: ${windTxt}. Best runway ${best.r.id} gives a ${xw} kt crosswind${src.gustKt ? ' in the gusts' : ''}. Your limit is ${xwLimit} kt${
        caps.maxDemoCrosswindKt != null && caps.maxDemoCrosswindKt < mins.maxCrosswindKt ? " (the aircraft's demonstrated crosswind)" : ''
      }. Runway headings are approximate.`
      if (xw > xwLimit) {
        add({ id: `crosswind-${role}`, category: 'wind', severity: 'nogo', score: 79, title: `${xw} kt crosswind at ${name}`, detail: note, where: name, limit: lim, evidence: ev })
      } else if (xw >= xwLimit * 0.8 && xw >= 5) {
        add({ id: `crosswind-${role}`, category: 'wind', severity: 'caution', score: 43, title: `${xw} kt crosswind at ${name}, near your limit`, detail: note, where: name, limit: lim, evidence: ev })
      }
    }
    // Runway length.
    const longest = Math.max(0, ...(apt?.runways ?? []).map((r) => r.lengthFt ?? 0))
    if (longest > 0 && needRwy > 0 && longest < needRwy) {
      add({
        id: `runway-${role}`,
        category: 'runway',
        severity: 'nogo',
        score: 77,
        title: `Longest runway at ${name} is ${ft(longest)}`,
        detail: `You want at least ${ft(needRwy)} (the larger of your minimum and the aircraft's).`,
        where: name,
        limit: { name: 'Min runway', yours: ft(needRwy), actual: ft(longest) },
      })
    }
    // Density altitude (needs a temperature, which only the METAR carries).
    if (apt?.elevFt != null && own?.metar?.tempC != null && apt.elevFt >= 2000) {
      const da = densityAltitudeFt(apt.elevFt, own.metar.tempC)
      if (da > mins.maxDensityAltFt) {
        add({
          id: `density-alt-${role}`,
          category: 'aircraft',
          severity: 'caution',
          score: caps.turbo ? 36 : 52,
          title: `Density altitude about ${ft(da)} at ${name}`,
          detail: `Field elevation ${ft(apt.elevFt)}, ${own.metar.tempC}°C on the last METAR. Your limit is ${ft(mins.maxDensityAltFt)}. Run the takeoff and climb numbers.`,
          where: name,
          limit: { name: 'Max density altitude', yours: ft(mins.maxDensityAltFt), actual: ft(da) },
        })
      }
    }
    // Freezing surface conditions with precipitation.
    const precip = /RA|SN|DZ|PL|GR|GS|UP|FZ/.test(src.wx ?? '')
    if (own?.metar?.tempC != null && own.metar.tempC <= 2 && precip) {
      add({
        id: `sfc-freezing-${role}`,
        category: 'icing',
        severity: 'caution',
        score: 57,
        title: `Precipitation near freezing at ${name}`,
        detail: `${w.label} carries ${src.wx} with ${own.metar.tempC}°C on the last METAR. Expect airframe ice on the descent or climb and a contaminated runway.`,
        where: name,
        evidence: ev,
      })
    }
  }
  windCheck(dep, 'departure', data.etdMs)
  windCheck(dest, 'destination', data.etaMs)

  // ── Icing ──────────────────────────────────────────────────────────────
  const { cross } = data
  let pathIce = 0
  let iceLo = Infinity
  let iceHi = -Infinity
  const iceSegs: { fromNm: number; toNm: number }[] = []
  cross.icing?.forEach((row, s) => {
    row.forEach((v, l) => {
      if (v > 0) {
        iceLo = Math.min(iceLo, cross.levelsFt[l])
        iceHi = Math.max(iceHi, cross.levelsFt[l])
      }
    })
    const onPath = Math.max(0, ...levelsOnPath(data, cross.segments[s]).map((l) => row[l] ?? 0))
    if (onPath > 0) iceSegs.push(cross.segments[s])
    pathIce = Math.max(pathIce, onPath)
  })
  // Lowest level at or below freezing anywhere on the route.
  let fzl: number | null = null
  cross.tempC?.forEach((row) =>
    row.forEach((t, l) => {
      if (t != null && t <= 0 && (fzl == null || cross.levelsFt[l] < fzl)) fzl = cross.levelsFt[l]
    })
  )
  const iceEvidence: Evidence[] = []
  if (cross.icing) {
    iceEvidence.push({
      label: 'Icing severity grid (0 none – 4 severe)',
      raw: [`segment        ${cross.levelsFt.map((l) => String(l).padStart(6)).join('')}`]
        .concat(cross.icing.map((row, s) => `${`${Math.round(cross.segments[s].fromNm)}-${Math.round(cross.segments[s].toNm)} NM`.padEnd(14)} ${row.map((v) => String(v).padStart(6)).join('')}`))
        .join('\n'),
    })
  }
  const iceAdv = data.advisories.filter((a) => a.hazard === 'ICE')
  iceAdv.forEach((a) => iceEvidence.push({ label: `${a.kind} icing`, raw: a.detail }))
  if (!cross.icing && iceAdv.length) {
    // No grid: an icing AIRMET covering the cruise altitude counts as moderate.
    const hit = iceAdv.find((a) => (a.baseFt ?? 0) <= data.cruiseAltFt && (a.topFt ?? 99999) >= data.cruiseAltFt)
    if (hit) pathIce = Math.max(pathIce, hit.kind === 'SIGMET' ? 4 : 3)
    iceLo = Math.min(iceLo, ...iceAdv.map((a) => a.baseFt ?? 0))
    iceHi = Math.max(iceHi, ...iceAdv.map((a) => a.topFt ?? 0))
  }
  const layer = Number.isFinite(iceLo) ? `${ft(iceLo)} to ${ft(iceHi)}` : null
  if (pathIce > 0) {
    const word = ICING_WORD[pathIce]
    const base = `Forecast icing up to ${word} on your flight path${iceSegs.length ? ` (${ranges(iceSegs)})` : ''}. Icing layer: ${layer}.${fzl != null ? ` Freezing level about ${ft(fzl)}.` : ''}`
    let severity: Finding['severity']
    let score: number
    let tail: string
    if (!caps.fiki) {
      if (data.rules === 'IFR') {
        severity = 'nogo'
        score = pathIce >= 2 ? 95 : 89
        tail = ' The aircraft has no ice protection, so flight in cloud at these levels is flight into known icing.'
      } else if (pathIce >= 3) {
        severity = 'nogo'
        score = 87
        tail = ' Icing this strong means cloud and precipitation at your altitude, so staying VFR there is unlikely, and a non-FIKI airplane has no IFR way out.'
      } else {
        severity = 'caution'
        score = 62
        tail = ' Ice only forms in visible moisture. If you cannot stay clear of cloud at this altitude, you have no ice protection.'
      }
    } else if (pathIce >= 4) {
      severity = 'nogo'
      score = 86
      tail = ' Severe icing exceeds what FIKI certification covers.'
    } else if (pathIce === 3) {
      severity = 'caution'
      score = 60
      tail = ' The aircraft is FIKI, but moderate icing is an exit-now condition, not a cruise condition.'
    } else {
      severity = 'info'
      score = 22
      tail = ' The aircraft is FIKI.'
    }
    add({
      id: 'icing-path',
      category: 'icing',
      severity,
      score,
      title: `${word[0].toUpperCase()}${word.slice(1)} icing forecast on your flight path`,
      detail: base + tail,
      where: iceSegs.length ? ranges(iceSegs) : null,
      limit: { name: 'Ice protection', yours: caps.fiki ? 'FIKI' : 'None', actual: `${word} icing` },
      evidence: iceEvidence,
    })
  } else if (layer) {
    const nearest = Math.min(Math.abs(iceLo - data.cruiseAltFt), Math.abs(iceHi - data.cruiseAltFt))
    add({
      id: 'icing-layer',
      category: 'icing',
      severity: nearest <= 2500 && !caps.fiki ? 'caution' : 'info',
      score: nearest <= 2500 && !caps.fiki ? 38 : 20,
      title: `Icing layer ${layer}, off your flight path`,
      detail: `Your path stays clear of it at ${ft(data.cruiseAltFt)}, but an altitude change${nearest <= 2500 ? ` of ${ft(nearest)}` : ''} puts you in it.${fzl != null ? ` Freezing level about ${ft(fzl)}.` : ''}`,
      evidence: iceEvidence,
    })
  }

  // ── Turbulence & mountain wave ─────────────────────────────────────────
  let pathTurb = 0
  const turbSegs: { fromNm: number; toNm: number }[] = []
  cross.turb?.forEach((row, s) => {
    const onPath = Math.max(0, ...levelsOnPath(data, cross.segments[s]).map((l) => row[l] ?? 0))
    if (turbulenceClass(onPath) !== 'smooth' && turbulenceClass(onPath) !== 'light') turbSegs.push(cross.segments[s])
    pathTurb = Math.max(pathTurb, onPath)
  })
  const turbAdv = data.advisories.filter(
    (a) => a.hazard.startsWith('TURB') && (a.baseFt ?? 0) <= data.cruiseAltFt && (a.topFt ?? 99999) >= data.cruiseAltFt
  )
  if (!cross.turb && turbAdv.length) pathTurb = turbAdv.some((a) => a.kind === 'SIGMET') ? 0.8 : 0.5
  const tClass = turbulenceClass(pathTurb)
  if (tClass === 'severe' || (tClass === 'moderate' && mins.maxTurbulence === 'light')) {
    add({
      id: 'turbulence-path',
      category: 'turbulence',
      severity: tClass === 'severe' ? 'nogo' : 'caution',
      score: tClass === 'severe' ? 83 : 55,
      title: `${tClass === 'severe' ? 'Severe' : 'Moderate'} turbulence forecast on your flight path`,
      detail: `Peak turbulence index ${pathTurb.toFixed(1)} on a 0–1 scale${turbSegs.length ? ` (${ranges(turbSegs)})` : ''}. Your limit is ${mins.maxTurbulence}.`,
      where: turbSegs.length ? ranges(turbSegs) : null,
      limit: { name: 'Max turbulence', yours: mins.maxTurbulence, actual: `${tClass} (${pathTurb.toFixed(1)})` },
      evidence: [
        ...(cross.turb
          ? [{
              label: 'Turbulence grid (0 none – 1.0 severe)',
              raw: [`segment        ${cross.levelsFt.map((l) => String(l).padStart(6)).join('')}`]
                .concat(cross.turb.map((row, s) => `${`${Math.round(cross.segments[s].fromNm)}-${Math.round(cross.segments[s].toNm)} NM`.padEnd(14)} ${row.map((v) => v.toFixed(1).padStart(6)).join('')}`))
                .join('\n'),
            }]
          : []),
        ...turbAdv.map((a) => ({ label: `${a.kind} turbulence`, raw: a.detail })),
      ],
    })
  }
  // Wind across high terrain → wave, rotor, downdrafts.
  const terrainMax = Math.max(0, ...data.terrain.spans.map((t) => t.ft))
  if (terrainMax >= 5000 && cross.wind) {
    let peak = 0
    let peakTxt = ''
    cross.segments.forEach((seg, s) => {
      const segTerrain = Math.max(0, ...data.terrain.spans.filter((t) => t.toNm > seg.fromNm && t.fromNm < seg.toNm).map((t) => t.ft))
      if (segTerrain < 5000) return
      cross.levelsFt.forEach((lvl, l) => {
        const cell = cross.wind?.[s]?.[l]
        if (cell && lvl >= segTerrain - 2000 && lvl <= segTerrain + 3000 && cell.kt > peak) {
          peak = cell.kt
          peakTxt = `${String(Math.round(cell.dir)).padStart(3, '0')}° at ${Math.round(cell.kt)} kt at ${ft(lvl)}`
        }
      })
    })
    if (peak >= 25) {
      add({
        id: 'mountain-wind',
        category: 'turbulence',
        severity: 'caution',
        score: peak >= 35 ? 63 : 50,
        title: `${Math.round(peak)} kt of wind at ridge level`,
        detail: `Winds aloft are ${peakTxt} over terrain up to ${ft(terrainMax)}. Expect mountain wave, rotor and downdrafts on the lee side that a light piston may not out-climb.`,
        where: 'High terrain',
      })
    }
  }

  // ── Convective & other advisories ──────────────────────────────────────
  for (const a of data.advisories) {
    if (a.kind === 'SIGMET') {
      const conv = /CONV/i.test(a.hazard)
      const inAlt = conv || ((a.baseFt ?? 0) <= data.cruiseAltFt + 2000 && (a.topFt ?? 99999) >= data.cruiseAltFt - 2000)
      if (!inAlt) continue
      // A SIGMET that lapses hours before departure describes today's pattern, not your flight.
      const stale = a.validToMs != null && a.validToMs < data.etdMs - 2 * 3600000
      add({
        id: `sigmet-${a.hazard}-${a.validFromMs ?? 0}`,
        category: conv ? 'convective' : a.hazard === 'ICE' ? 'icing' : 'turbulence',
        severity: stale ? 'caution' : 'nogo',
        score: stale ? 58 : conv ? 93 : 85,
        title: conv
          ? `Convective SIGMET over your route${stale ? ' right now' : ''}`
          : `SIGMET for ${a.hazard.toLowerCase()} over your route${stale ? ' right now' : ''}`,
        detail: `${conv ? 'A convective SIGMET (embedded or organised thunderstorms)' : 'A SIGMET'} covers part of the route${a.validToMs ? `, valid until ${z(a.validToMs)}` : ''}.${
          stale
            ? ` That is ${Math.round((data.etdMs - (a.validToMs as number)) / 3600000)} hours before your departure. SIGMETs only run 2 to 4 hours and are reissued while the weather lasts, so check again before you go.`
            : a.validToMs && a.validToMs < data.etdMs
              ? ' It expires just before your departure, but SIGMETs are reissued: check for a new one.'
              : ''
        }`,
        evidence: [{ label: 'SIGMET', raw: a.detail }],
      })
    }
  }
  const gair = (h: string) => data.advisories.filter((a) => a.kind === 'G-AIRMET' && a.hazard === h)
  if (data.rules === 'VFR' && gair('MT_OBSC').length) {
    add({
      id: 'airmet-mtn-obsc',
      category: 'ceiling-vis',
      severity: 'caution',
      score: terrainMax >= 5000 ? 61 : 45,
      title: 'Mountains obscured along the route',
      detail: 'A G-AIRMET for mountain obscuration covers part of the route. Passes and ridges may be in cloud even where airports report VFR.',
      evidence: gair('MT_OBSC').map((a) => ({ label: 'G-AIRMET', raw: a.detail })),
    })
  }
  if (data.rules === 'VFR' && gair('IFR').length && !findings.some((f) => f.id === 'ceiling-vis-enroute')) {
    add({
      id: 'airmet-ifr',
      category: 'ceiling-vis',
      severity: 'caution',
      score: 49,
      title: 'AIRMET for IFR conditions along the route',
      detail: 'Ceilings below 1,000 ft or visibility below 3 SM are forecast over part of the route, between reporting stations.',
      evidence: gair('IFR').map((a) => ({ label: 'G-AIRMET', raw: a.detail })),
    })
  }
  if (gair('LLWS').length) {
    add({
      id: 'airmet-llws',
      category: 'wind',
      severity: 'caution',
      score: 46,
      title: 'Low-level wind shear forecast along the route',
      detail: 'A G-AIRMET for low-level wind shear covers part of the route.',
      evidence: gair('LLWS').map((a) => ({ label: 'G-AIRMET', raw: a.detail })),
    })
  }
  if (gair('SFC_WND').length) {
    add({
      id: 'airmet-sfc-wind',
      category: 'wind',
      severity: 'caution',
      score: 42,
      title: 'Strong surface winds forecast along the route',
      detail: 'A G-AIRMET for sustained surface winds above 30 kt covers part of the route.',
      evidence: gair('SFC_WND').map((a) => ({ label: 'G-AIRMET', raw: a.detail })),
    })
  }

  // ── Terrain ────────────────────────────────────────────────────────────
  if (data.terrain.spans.length && data.distanceNm > 40) {
    // Only judge the cruise portion: the climb and descent are below terrain buffers by design.
    const cruise = data.terrain.spans.filter((t) => {
      const mid = (t.fromNm + t.toNm) / 2
      return mid > 20 && mid < data.distanceNm - 20
    })
    const buffer = data.terrain.kind === 'mora' ? 0 : terrainMax >= 5000 ? 2000 : 1000
    const bad = cruise.filter((t) => t.ft + buffer > profileAt(data.profile, (t.fromNm + t.toNm) / 2).altFt)
    if (bad.length) {
      const worstSpan = bad.reduce((a, b) => (b.ft > a.ft ? b : a))
      const alt = profileAt(data.profile, (worstSpan.fromNm + worstSpan.toNm) / 2).altFt
      const hard = data.terrain.kind === 'elevation' && worstSpan.ft + 500 > alt
      add({
        id: 'terrain',
        category: 'terrain',
        severity: hard ? 'nogo' : 'caution',
        score: hard ? 90 : 52,
        title:
          data.terrain.kind === 'mora'
            ? `Flight path is below the off-route minimum altitude (${ft(worstSpan.ft)})`
            : `Terrain to ${ft(worstSpan.ft)} with less than ${ft(buffer)} of clearance`,
        detail: `Between ${Math.round(bad[0].fromNm)} and ${Math.round(bad[bad.length - 1].toNm)} NM you are at about ${ft(alt)}. ${
          data.terrain.kind === 'mora'
            ? 'Grid MORA already includes 1,000–2,000 ft of clearance, so this is fine in good visibility and a trap in poor visibility or at night.'
            : 'Terrain heights are sampled along the direct track only.'
        }`,
        where: `${Math.round(bad[0].fromNm)}–${Math.round(bad[bad.length - 1].toNm)} NM`,
      })
    }
  }

  // ── Aircraft limits ────────────────────────────────────────────────────
  if (caps.serviceCeilingFt != null) {
    if (data.cruiseAltFt > caps.serviceCeilingFt) {
      add({
        id: 'service-ceiling',
        category: 'aircraft',
        severity: 'nogo',
        score: 90,
        title: `Cruise altitude is above the aircraft's ceiling`,
        detail: `Planned ${ft(data.cruiseAltFt)}; the aircraft tops out at ${ft(caps.serviceCeilingFt)}.`,
        limit: { name: 'Service ceiling', yours: ft(caps.serviceCeilingFt), actual: ft(data.cruiseAltFt) },
      })
    } else if (data.cruiseAltFt > caps.serviceCeilingFt - 2000) {
      add({
        id: 'service-ceiling',
        category: 'aircraft',
        severity: 'caution',
        score: 41,
        title: 'Cruise altitude is within 2,000 ft of the aircraft ceiling',
        detail: `Planned ${ft(data.cruiseAltFt)}; ceiling ${ft(caps.serviceCeilingFt)}. Climb rate will be marginal, with nothing left to out-climb a downdraft.`,
        limit: { name: 'Service ceiling', yours: ft(caps.serviceCeilingFt), actual: ft(data.cruiseAltFt) },
      })
    }
  }
  if (!caps.oxygen && data.cruiseAltFt > 12500) {
    const cruiseMin = data.profile.length
      ? (data.profile.filter((p) => p.altFt > 12500).reduce((acc, p) => Math.max(acc, p.timeMs), 0) -
          data.profile.filter((p) => p.altFt > 12500).reduce((acc, p) => Math.min(acc, p.timeMs), Infinity)) / 60000
      : data.eteMin
    const hard = data.cruiseAltFt > 14000 || cruiseMin > 30
    add({
      id: 'oxygen',
      category: 'aircraft',
      severity: hard ? 'nogo' : 'caution',
      score: hard ? 81 : 40,
      title: `No oxygen for ${ft(data.cruiseAltFt)}`,
      detail: 'Supplemental oxygen is required above 12,500 ft after 30 minutes and at all times above 14,000 ft. The aircraft profile has none.',
      limit: { name: 'Oxygen', yours: 'None', actual: ft(data.cruiseAltFt) },
    })
  }

  // ── Fuel ───────────────────────────────────────────────────────────────
  if (data.fuel?.landingMin != null) {
    const land = data.fuel.landingMin
    const lim = { name: 'Fuel reserve at landing', yours: `${mins.minFuelReserveMin} min`, actual: `${Math.round(land)} min` }
    if (land < mins.minFuelReserveMin) {
      add({ id: 'fuel', category: 'fuel', severity: 'nogo', score: 80, title: `Landing with ${Math.round(land)} minutes of fuel`, detail: `Your reserve minimum is ${mins.minFuelReserveMin} minutes. This uses the fuel load in the ForeFlight plan.`, limit: lim })
    } else if (land < mins.minFuelReserveMin + 15) {
      add({ id: 'fuel', category: 'fuel', severity: 'caution', score: 44, title: `Landing fuel is within 15 minutes of your reserve`, detail: `Planned ${Math.round(land)} minutes at landing against a ${mins.minFuelReserveMin}-minute minimum.`, limit: lim })
    }
  }
  if (data.avgWindComponentKt != null && data.avgWindComponentKt <= -25) {
    add({ id: 'headwind', category: 'fuel', severity: 'info', score: 24, title: `${Math.abs(Math.round(data.avgWindComponentKt))} kt average headwind`, detail: 'Longer flight and higher fuel burn than the still-air plan.' })
  }

  // ── Airspace & NOTAMs ──────────────────────────────────────────────────
  data.tfrs.forEach((t, i) =>
    add({
      id: `tfr-${i}`,
      category: 'airspace',
      severity: 'caution',
      score: 48,
      title: `TFR on the route: ${t.name}`,
      detail: t.passing ? `You pass it ${t.passing}. Confirm whether it is active at that time.` : 'Confirm whether it is active when you pass.',
      evidence: [{ label: 'TFR', raw: t.text }],
    })
  )
  const closure = (list: string[], name: string, role: string) => {
    const hits = list.filter((n) => /\bCLSD\b/.test(n) && !/TWY|APRON|RAMP/.test(n.split('CLSD')[0]))
    if (!hits.length) return
    const whole = hits.some((n) => /\bAD\b.*CLSD|AP CLSD|AIRPORT CLSD/.test(n))
    add({
      id: `notam-closure-${role}`,
      category: 'runway',
      severity: whole ? 'nogo' : 'caution',
      score: whole ? 89 : 58,
      title: whole ? `${name} airport closure NOTAM` : `Runway closure NOTAM at ${name}`,
      detail: 'Check the validity times against your ETD and ETA.',
      where: name,
      evidence: hits.map((n) => ({ label: 'NOTAM', raw: n })),
    })
  }
  closure(data.notams.dep, data.dep, 'departure')
  closure(data.notams.dest, data.dest, 'destination')
  if (destNight || depNight) {
    const lights = [...(depNight ? data.notams.dep : []), ...(destNight ? data.notams.dest : [])].filter((n) => !/\bOBST\b/.test(n) && /(LGT|PAPI|VASI|PCL|ALS|REIL)\b.*(U\/S|OUT OF SERVICE|UNSERVICEABLE)/.test(n))
    if (lights.length) {
      add({ id: 'notam-lights', category: 'runway', severity: 'caution', score: 45, title: 'Airport lighting out of service for a night operation', detail: 'Lighting NOTAMs are active at an airport you will use after dark.', evidence: lights.map((n) => ({ label: 'NOTAM', raw: n })) })
    }
  }

  // ── PIREPs ─────────────────────────────────────────────────────────────
  const urgent = data.pireps.filter((p) => p.urgent)
  if (urgent.length) {
    add({
      id: 'pireps-urgent',
      category: 'turbulence',
      severity: 'caution',
      score: 49,
      title: `${urgent.length} urgent pilot report${urgent.length > 1 ? 's' : ''} near the route`,
      detail: 'Urgent PIREPs flag severe turbulence, wind shear, icing or similar hazards pilots actually hit.',
      evidence: urgent.slice(0, 5).map((p) => ({ label: 'Urgent PIREP', raw: p.raw })),
    })
  }
  const icePireps = data.pireps.filter((p) => /\/IC\s*(?!NEG)[A-Z]/.test(p.raw))
  if (icePireps.length && !caps.fiki) {
    add({
      id: 'pireps-icing',
      category: 'icing',
      severity: 'caution',
      score: 51,
      title: `Pilots are reporting icing near the route (${icePireps.length})`,
      detail: 'Reported icing is known icing. Compare the altitudes with your flight path.',
      evidence: icePireps.slice(0, 5).map((p) => ({ label: 'PIREP', raw: p.raw })),
    })
  }

  // ── Data gaps ──────────────────────────────────────────────────────────
  data.gaps.forEach((g, i) =>
    add({ id: `gap-${i}`, category: 'data', severity: 'info', score: 26, title: 'Missing data', detail: `${g} Missing data is not good weather.` })
  )

  findings.sort((a, b) => b.score - a.score)
  const verdict = findings.some((f) => f.severity === 'nogo') ? 'nogo' : findings.some((f) => f.severity === 'caution') ? 'caution' : 'go'
  return { verdict, findings }
}

/** Sanitise stored JSON into a full Minimums / AircraftCaps (old rows, partial forms). */
export function withDefaults<T extends object>(defaults: T, stored: unknown): T {
  const out = { ...defaults } as Record<string, unknown>
  if (stored && typeof stored === 'object') {
    for (const k of Object.keys(defaults)) {
      const v = (stored as Record<string, unknown>)[k]
      const d = (defaults as Record<string, unknown>)[k]
      if (v === undefined) continue
      if (d === null ? v === null || typeof v === 'number' : typeof v === typeof d) out[k] = v
    }
  }
  return out as T
}
