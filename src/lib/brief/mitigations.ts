/**
 * Options for reducing each flagged risk. Pure and rule-based, like the
 * findings themselves: every number here comes from the brief's own data, the
 * pilot's minimums or the aircraft's limits. Where a claim can be checked
 * (does waiting help? is another level smoother?), it is checked, not assumed.
 */
import type { AircraftCaps, BriefData, Finding, Minimums, Mitigation } from './types.ts'
import { wxAt } from './rules.ts'
import type { ScanRow } from './scan.ts'

const RANK = { info: 1, caution: 2, nogo: 3 } as const
const kft = (n: number) => `${Math.round(n).toLocaleString('en-US')} ft`

/** Findings whose answer changes with the surface forecast, so waiting can be tested. */
const TIMED = /^(ceiling-vis|ts|gust|wind|gust-spread|llws|crosswind|sfc-freezing)-(departure|destination)$|^(ceiling-vis-enroute|ts-enroute|night)$/

/**
 * First later departure hour where this finding is gone or downgraded, with
 * what the whole flight scores at that hour. A forecast that simply runs out
 * is not an improvement, so hours with a new data gap do not count.
 */
function waitOption(f: Finding, scan: ScanRow[]): Mitigation | null {
  if (!TIMED.test(f.id) || scan.length < 2) return null
  const gapsNow = new Set(scan[0].evaluation.findings.filter((x) => x.category === 'data').map((x) => x.id))
  let checked = 0
  for (const row of scan.slice(1)) {
    const fs = row.evaluation.findings
    if (fs.some((x) => x.category === 'data' && !gapsNow.has(x.id))) break
    checked = row.hours
    const same = fs.find((x) => x.id === f.id)
    if (same && RANK[same.severity] >= RANK[f.severity]) continue
    const others = fs.filter((x) => x.severity === 'nogo' && x.id !== f.id)
    const rest =
      row.evaluation.verdict === 'nogo'
        ? `The flight is still a no-go at that hour: ${others.slice(0, 2).map((x) => x.title).join('; ')}.`
        : row.evaluation.verdict === 'caution'
          ? 'The flight as a whole scores caution at that hour.'
          : 'The flight as a whole is within your limits at that hour.'
    return {
      label: `Wait ${row.hours} h: this ${same ? 'drops to caution' : 'clears'} for a departure at`,
      atMs: row.etdMs,
      detail: `${rest} Only airport forecasts were re-checked; re-brief before relying on it.`,
    }
  }
  if (!checked) return null
  return { label: `Waiting does not fix this in the next ${checked} h`, detail: 'Re-scored at every later departure hour the airport forecasts cover.' }
}

/** Reporting stations near the destination that are forecast VFR when the flight would get there. */
function betterNearby(data: BriefData): string[] {
  return data.stations
    .filter((s) => s.role === 'enroute' && data.distanceNm - s.alongNm <= 40 && s.alongNm > data.distanceNm * 0.4)
    .map((s) => ({ s, w: wxAt(s, data.etaMs) }))
    .filter((r) => r.w?.basis === 'taf' && r.w.obs.cat === 'VFR' && (!r.w.tempo || r.w.tempo.cat === 'VFR'))
    .sort((a, b) => b.s.alongNm - a.s.alongNm)
    .slice(0, 3)
    .map((r) => `${r.s.id} (${Math.round(Math.max(0, data.distanceNm - r.s.alongNm))} NM short, ${Math.round(r.s.offNm)} NM off track)`)
}

/** Lowest freezing level along the route, from the temperature grid. */
function lowestFreezingFt(data: BriefData): number | null {
  const { tempC, levelsFt } = data.cross
  if (!tempC) return null
  let low: number | null = null
  for (const row of tempC) {
    let at: number | null = row[0] != null && row[0] <= 0 ? levelsFt[0] : null
    for (let l = 1; at == null && l < levelsFt.length; l++) {
      const a = row[l - 1]
      const b = row[l]
      if (a != null && b != null && a > 0 && b <= 0) at = levelsFt[l - 1] + ((levelsFt[l] - levelsFt[l - 1]) * a) / (a - b)
    }
    if (at != null && (low == null || at < low)) low = at
  }
  return low
}

/** The grid level with the lowest peak turbulence that still clears terrain by 1,000 ft. */
function smoothestLevel(data: BriefData, terrainMax: number, ceilingFt: number | null): { ft: number; peak: number } | null {
  const { turb, levelsFt } = data.cross
  if (!turb) return null
  let best: { ft: number; peak: number } | null = null
  levelsFt.forEach((lvl, l) => {
    if (lvl < terrainMax + 1000 || (ceilingFt != null && lvl > ceilingFt)) return
    const peak = Math.max(0, ...turb.map((row) => row[l] ?? 0))
    if (!best || peak < best.peak - 0.049) best = { ft: lvl, peak }
  })
  return best
}

export function mitigationsFor(f: Finding, data: BriefData, mins: Minimums, caps: AircraftCaps, scan: ScanRow[]): Mitigation[] {
  const out: Mitigation[] = []
  const add = (label: string, detail?: string) => out.push({ label, detail })
  const wait = waitOption(f, scan)
  if (wait) out.push(wait)

  const role = /-(departure|destination)$/.exec(f.id)?.[1] as 'departure' | 'destination' | undefined
  const apt = role === 'departure' ? data.dep : data.dest
  const terrainMax = Math.max(0, ...data.terrain.spans.map((t) => t.ft))
  const canIfr = mins.instrumentRated && mins.instrumentCurrent && caps.ifrEquipped
  const id = f.id

  if (id === 'pilot-ifr' || id === 'aircraft-ifr') {
    add('Plan it VFR', `Only if every leg meets your VFR minimums (${kft(mins.vfrCeilingFt)} and ${mins.vfrVisSm} SM).`)
    add(id === 'pilot-ifr' ? 'Fly with an instrument-current pilot or instructor' : 'Use an IFR-equipped aircraft')
  } else if (id === 'night') {
    add('Move the departure so you land in daylight')
    add('Hold yourself to your night minimums', `${kft(mins.vfrNightCeilingFt)} and ${mins.vfrNightVisSm} SM.`)
  } else if (/^(wx-missing|no-forecast|no-taf)-/.test(id) || id.startsWith('gap-')) {
    add('Get the missing piece before deciding', 'ForeFlight, 1-800-WX-BRIEF, or the airport’s AWOS by phone.')
    add('Re-run the brief closer to departure', 'Forecasts only reach about 24 to 30 hours ahead.')
    if (role) add(`Plan an alternate with a terminal forecast near ${apt}`)
  } else if (/^ceiling-vis-(departure|destination)$/.test(id)) {
    if (data.rules === 'VFR' && canIfr) add('File IFR', `You are instrument current in an IFR airplane. Your IFR minimum is ${kft(mins.ifrCeilingFt)} and ${mins.ifrVisSm} SM; re-run the brief as IFR to check it.`)
    if (role === 'destination') {
      const near = betterNearby(data)
      if (near.length) add('Land short at an airport forecast VFR', `${near.join('; ')}. Forecast for your arrival time; check runway and services.`)
      add('Carry fuel for a real alternate', 'Pick it now, not in the air.')
    } else add('Do not launch into it', 'A departure below your minimums has no outs until the weather lifts.')
  } else if (id === 'ceiling-vis-enroute') {
    if (data.rules === 'VFR' && canIfr) add('File IFR for the low stretch')
    add('Route around the low stations', 'The Map tab colors each station by its forecast when you pass it.')
    add('Set a turn-back point before the low area', 'Decide the ceiling and visibility at which you turn around, before takeoff.')
  } else if (id.startsWith('ts-')) {
    add('Stay on the ground while thunderstorms are in the forecast window')
    add('Keep 20 NM from any cell', 'More downwind of the anvil.')
    add('Have a divert picked on the clear side')
  } else if (/^(gust|wind|gust-spread)-/.test(id)) {
    add(`Use the runway most aligned with the wind at ${apt}`)
    add('Go to a nearby airport with a better-aligned or longer runway')
    if (id.startsWith('gust')) add('Brief the gust technique before you go', 'Add half the gust factor to approach speed per your POH, and be ready to go around.')
  } else if (id.startsWith('crosswind-')) {
    const actual = Number(/\d+/.exec(f.limit?.actual ?? '')?.[0] ?? NaN)
    if (caps.maxDemoCrosswindKt != null && Number.isFinite(actual) && actual <= caps.maxDemoCrosswindKt && actual > mins.maxCrosswindKt) {
      add('Take an instructor', `${actual} kt is inside the aircraft’s demonstrated ${caps.maxDemoCrosswindKt} kt but over your own ${mins.maxCrosswindKt} kt limit.`)
    }
    add(`Land at an airport whose runway lines up with the wind`, 'The evidence below shows the wind direction used.')
    add('Set a go-around rule', 'One unstable approach, then divert.')
  } else if (id.startsWith('llws-')) {
    add('Brief for shear on climb and approach', 'Expect airspeed swings; go around early.')
    add('Use the longest runway available')
  } else if (id.startsWith('runway-')) {
    add('Lighten the load', 'Less fuel or fewer people shortens the roll.')
    add('Use a longer runway or a nearby airport')
    add('Run the POH takeoff and landing numbers for today’s conditions')
  } else if (id.startsWith('density-alt-')) {
    add('Depart in the coolest part of the day')
    add('Reduce weight')
    add('Run the POH takeoff distance and climb numbers', 'Lean for best power if the POH calls for it.')
  } else if (id.startsWith('sfc-freezing-')) {
    add('Do not take off with frost or ice on the wings')
    add('Hangar or pre-heat the aircraft')
  } else if (id === 'icing-path' || id === 'icing-layer' || id === 'pireps-icing') {
    const fz = lowestFreezingFt(data)
    if (fz != null) {
      add(
        fz - 1000 >= terrainMax + 1000 ? `Cruise below the freezing level` : 'No ice-free altitude clears the terrain',
        `Lowest freezing level on the route is about ${kft(fz)}. Highest ${data.terrain.kind === 'mora' ? 'grid MORA' : 'terrain'} is ${kft(terrainMax)}.`
      )
    }
    add('Stay out of visible moisture where it is below freezing', 'Clear of cloud means no structural ice.')
    add(caps.fiki ? 'Plan an exit before you enter' : 'Know your exit', caps.fiki ? 'Ice protection buys time to leave, not time to stay.' : 'This aircraft has no ice protection: the first trace of ice means turn around or descend to warmer air.')
    add('Re-brief closer to departure', 'Icing forecasts shift a lot in a few hours.')
  } else if (id === 'turbulence-path' || id === 'mountain-wind') {
    const best = smoothestLevel(data, terrainMax, caps.serviceCeilingFt)
    const onPath = Number(/\(([\d.]+)\)/.exec(f.limit?.actual ?? '')?.[1] ?? NaN)
    if (best && Number.isFinite(onPath) && best.peak < onPath - 0.09 && Math.abs(best.ft - data.cruiseAltFt) >= 1000) {
      add(`Try ${kft(best.ft)}`, `Peak turbulence index there is ${best.peak.toFixed(1)} against ${onPath.toFixed(1)} on your path. Check icing and terrain at that level.`)
    } else if (best && id === 'turbulence-path') add('No smoother level in the forecast grid', 'Every level that clears terrain is about as rough.')
    add('Slow to maneuvering speed before the rough stretch')
    if (id === 'mountain-wind') {
      add('Cross ridges with at least 2,000 ft of clearance', 'Approach at 45° so you can turn away from sink.')
      add('Route around the highest terrain')
    }
    add('Re-brief closer to departure')
  } else if (id.startsWith('sigmet-')) {
    const adv = data.advisories.find((a) => a.kind === 'SIGMET' && id === `sigmet-${a.hazard}-${a.validFromMs ?? 0}`)
    if (adv?.validToMs) out.push({ label: 'Wait it out: this SIGMET expires at', atMs: adv.validToMs, detail: 'SIGMETs are often reissued. Check for a new one before you go.' })
    add('Route around the area', adv?.coords?.length ? 'It is outlined on the Map tab.' : undefined)
  } else if (id === 'airmet-mtn-obsc') {
    add('Route through lower terrain or valleys with reporting stations')
    if (data.rules === 'VFR' && canIfr) add('File IFR at or above the minimum en-route altitudes')
    add('Set a turn-back point before the terrain')
  } else if (id === 'airmet-ifr') {
    if (data.rules === 'VFR' && canIfr) add('File IFR')
    add('Check each station on the METARs & TAFs tab', 'An AIRMET covers a wide area; your stations may be better or worse.')
  } else if (id === 'airmet-llws' || id === 'airmet-sfc-wind') {
    add('Check the winds at both airports on the METARs & TAFs tab')
    add('Brief the go-around before the approach')
  } else if (id === 'terrain') {
    add(`Cruise at ${kft(Math.ceil((terrainMax + (terrainMax >= 5000 ? 2000 : 1000)) / 500) * 500)} or higher`, `Highest ${data.terrain.kind === 'mora' ? 'grid MORA' : 'terrain'} on the route is ${kft(terrainMax)}.`)
    add('Route around the highest terrain')
  } else if (id === 'service-ceiling') {
    add('Plan a lower cruise', caps.serviceCeilingFt ? `Service ceiling is ${kft(caps.serviceCeilingFt)}.` : undefined)
    add('Route around terrain rather than over it')
  } else if (id === 'oxygen') {
    add('Cruise at or below 12,500 ft', 'Or keep time above it under 30 minutes.')
    add('Carry oxygen')
  } else if (id === 'fuel') {
    add('Add fuel', `You want ${mins.minFuelReserveMin} minutes at landing.`)
    add('Plan a fuel stop')
  } else if (id === 'headwind') {
    add('Compare altitudes on the Winds tab')
    add('Re-check fuel with the headwind in')
  } else if (id.startsWith('tfr-')) {
    add('Route around it')
    add('Check the active times', 'Call Flight Service if the timing is close.')
  } else if (id.startsWith('notam-closure-')) {
    add('Check the closure times against your arrival')
    add('Use another runway or airport')
  } else if (id === 'notam-lights') {
    add('Arrive before dark')
    add('Use a nearby airport with working lights')
  } else if (id === 'pireps-urgent') {
    add('Avoid the reported altitude and area')
    add('Ask ATC or Flight Service for newer reports')
  }
  return out
}
