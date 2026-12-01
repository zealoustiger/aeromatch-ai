/**
 * Flight Brief — shared types.
 *
 * A brief is one normalized `BriefData` snapshot (weather + route geometry)
 * regardless of where it came from: ForeFlight (via the owner's Claude session,
 * see scripts/flight-brief.mjs) or the free Aviation Weather Center fallback.
 * The rules engine (`rules.ts`) only ever sees this shape, so both sources get
 * identical treatment against the pilot's minimums and the aircraft's limits.
 *
 * NB: files in this folder import each other with explicit `.ts` extensions so
 * the same modules run under `node --experimental-strip-types` (the ingest
 * script and the unit tests) as well as inside Next.
 */

export type FlightRules = 'VFR' | 'IFR'
export type FlightCategory = 'VFR' | 'MVFR' | 'IFR' | 'LIFR' | 'UNKN'
export type BriefSource = 'foreflight' | 'awc'

export type Cloud = { cover: string; baseFt: number | null }

export type WxObs = {
  /** Degrees true; null = variable / calm / unknown. */
  windDir: number | null
  windKt: number | null
  gustKt: number | null
  visSm: number | null
  clouds: Cloud[]
  /** Lowest BKN/OVC/OVX layer; null = no ceiling reported. */
  ceilingFt: number | null
  wx: string | null
  tempC?: number | null
  dewC?: number | null
  cat: FlightCategory
  /** Forecast low-level wind shear (TAF `WS020/21050KT`). */
  shear?: { hgtFt: number; dir: number; kt: number } | null
  raw?: string
}

export type TafPeriod = WxObs & {
  fromMs: number
  toMs: number
  /** FM / TEMPO / BECMG / PROB, null for the base period. */
  change: string | null
  prob: number | null
}

export type Station = {
  id: string
  name?: string
  lat: number
  lon: number
  elevFt: number | null
  /** Distance along the departure→destination track. */
  alongNm: number
  /** Perpendicular distance off that track. */
  offNm: number
  role: 'departure' | 'destination' | 'enroute'
  /** When the flight is abeam this station. */
  etaMs: number
  metar: (WxObs & { obsMs: number }) | null
  taf: { raw: string; issuedMs: number | null; periods: TafPeriod[] } | null
}

export type Runway = { id: string; lengthFt: number | null; widthFt: number | null; headingTrue: number | null }
export type AirportInfo = {
  id: string
  name: string
  lat: number
  lon: number
  elevFt: number | null
  runways: Runway[]
}

export type ProfilePoint = { nm: number; altFt: number; timeMs: number }

export type WindCell = { dir: number; kt: number } | null

/** Hazard grids along the route: rows = segments, columns = levels. */
export type CrossSection = {
  segments: { fromNm: number; toNm: number }[]
  levelsFt: number[]
  /** 0 none · 1 trace · 2 light · 3 moderate · 4 severe */
  icing?: number[][]
  /** 0–1, where 1.0 = severe (ForeFlight's scale). */
  turb?: number[][]
  tempC?: (number | null)[][]
  wind?: WindCell[][]
}

export type TerrainSpan = { fromNm: number; toNm: number; ft: number }

export type Advisory = {
  hazard: string
  kind: 'G-AIRMET' | 'SIGMET'
  severity: string | null
  baseFt: number | null
  topFt: number | null
  validFromMs: number | null
  validToMs: number | null
  detail: string
  /** Outline of the area, for the map. Briefs saved before the map existed have none. */
  coords?: { lat: number; lon: number }[]
}

export type Pirep = { raw: string; urgent: boolean }
export type Tfr = { name: string; passing: string | null; text: string }

export type BriefData = {
  version: 1
  source: BriefSource
  generatedMs: number
  dep: string
  dest: string
  route: string
  rules: FlightRules
  cruiseAltFt: number
  etdMs: number
  etaMs: number
  distanceNm: number
  eteMin: number
  avgTasKt: number | null
  avgWindComponentKt: number | null
  aircraftLabel: string | null
  fuel: { tripMin: number | null; landingMin: number | null; finalReserveMin: number | null } | null
  airports: { dep: AirportInfo | null; dest: AirportInfo | null }
  profile: ProfilePoint[]
  stations: Station[]
  cross: CrossSection
  terrain: { kind: 'mora' | 'elevation'; spans: TerrainSpan[] }
  pireps: Pirep[]
  tfrs: Tfr[]
  notams: { dep: string[]; dest: string[]; enrouteCount: number }
  advisories: Advisory[]
  /** Things we could NOT get. Missing data is never treated as good weather. */
  gaps: string[]
}

/** Personal minimums. Every limit is the pilot's own, not a regulation. */
export type Minimums = {
  instrumentRated: boolean
  instrumentCurrent: boolean
  nightOk: boolean
  vfrCeilingFt: number
  vfrVisSm: number
  vfrNightCeilingFt: number
  vfrNightVisSm: number
  ifrCeilingFt: number
  ifrVisSm: number
  maxWindKt: number
  maxGustKt: number
  /** Max gust spread (gust − steady wind). */
  maxGustSpreadKt: number
  maxCrosswindKt: number
  maxTurbulence: 'light' | 'moderate'
  minFuelReserveMin: number
  /** Extra room wanted over the aircraft's minimum runway. */
  minRunwayFt: number
  maxDensityAltFt: number
}

export const DEFAULT_MINIMUMS: Minimums = {
  instrumentRated: false,
  instrumentCurrent: false,
  nightOk: true,
  vfrCeilingFt: 3000,
  vfrVisSm: 5,
  vfrNightCeilingFt: 5000,
  vfrNightVisSm: 8,
  ifrCeilingFt: 1000,
  ifrVisSm: 3,
  maxWindKt: 25,
  maxGustKt: 25,
  maxGustSpreadKt: 10,
  maxCrosswindKt: 10,
  maxTurbulence: 'light',
  minFuelReserveMin: 60,
  minRunwayFt: 2500,
  maxDensityAltFt: 9000,
}

/** What the aircraft can and cannot do. */
export type AircraftCaps = {
  type: string
  /** Certified for flight into known icing. */
  fiki: boolean
  ifrEquipped: boolean
  turbo: boolean
  oxygen: boolean
  serviceCeilingFt: number | null
  maxDemoCrosswindKt: number | null
  cruiseTasKt: number | null
  minRunwayFt: number | null
}

export const DEFAULT_CAPS: AircraftCaps = {
  type: '',
  fiki: false,
  ifrEquipped: true,
  turbo: false,
  oxygen: false,
  serviceCeilingFt: null,
  maxDemoCrosswindKt: null,
  cruiseTasKt: 120,
  minRunwayFt: null,
}

export type Severity = 'nogo' | 'caution' | 'info'
export type FindingCategory =
  | 'icing'
  | 'ceiling-vis'
  | 'wind'
  | 'turbulence'
  | 'convective'
  | 'terrain'
  | 'aircraft'
  | 'fuel'
  | 'night'
  | 'airspace'
  | 'runway'
  | 'data'

export type Evidence = { label: string; raw: string }

export type Finding = {
  id: string
  category: FindingCategory
  severity: Severity
  /** 0–100; higher sorts first. nogo ≥ 70, caution 30–69, info < 30. */
  score: number
  title: string
  detail: string
  where: string | null
  /** "Yours vs actual" when a personal limit is involved. */
  limit: { name: string; yours: string; actual: string } | null
  evidence: Evidence[]
  /** Which briefing tab this belongs to. Set on Claude's risks; rule checks are sorted by category. */
  section?: 'adverse' | 'wx' | 'winds' | null
}

/** One way to reduce a risk. `atMs` is a time the page shows in local time after `label`. */
export type Mitigation = { label: string; detail?: string; atMs?: number }

export type Verdict = 'nogo' | 'caution' | 'go'

export type Evaluation = { verdict: Verdict; findings: Finding[] }

/**
 * One risk as judged by Claude from the full briefing. Claude decides which
 * risks exist, how serious each is and what to do about it. `checks` names the
 * automatic limit checks (rule finding ids) this risk accounts for, so their
 * numbers and raw reports can be shown with it.
 */
export type ClaudeRisk = {
  id: string
  severity: Severity
  title: string
  where?: string | null
  section?: 'adverse' | 'wx' | 'winds' | null
  /** Short bullets: what, why it matters for this pilot and aircraft. */
  bullets: string[]
  /** Ways to reduce this risk. */
  options: string[]
  checks: string[]
  /** Verbatim extracts from the briefing that no limit check carries. */
  quotes?: Evidence[]
}

/**
 * Where a summary bullet's data lives on the brief page: a tab, one layer of
 * the route profile, or one risk (`risk:<id>`).
 */
export const SUMMARY_VIEWS = ['map', 'profile-icing', 'profile-turb', 'profile-temp', 'profile-wind', 'adverse', 'surface', 'wx', 'winds'] as const
export type SummaryPoint = { text: string; view?: string | null; change?: string | null }

/** Written by Claude from the briefing data and the automatic limit checks. */
export type Analysis = {
  headline: string
  /** Short bullets, one per line (older briefs: a paragraph, split into sentences for display). */
  why: string
  whatWouldChangeIt: string
  alternatives: string[]
  /**
   * The summary as bullets. Each one can point at the data behind it (`view`)
   * and says, in the same line, what would change it or what to do about it.
   */
  summary?: SummaryPoint[]
  /** Claude's risk list, most important first. When present, it IS the brief's risk list and sets the verdict. */
  risks?: ClaudeRisk[]
  /** Failed limit checks Claude judged not to be a real risk for this flight, each with its reason. */
  setAside?: { id: string; reason: string }[]
  /** Older briefs only: rule finding ids in Claude's order. */
  rankedIds: string[]
  /** Older briefs only: extra options keyed by rule finding id. */
  mitigations?: Record<string, string[]>
  model: string
  generatedMs: number
}
