/**
 * Re-score one saved brief at later departure hours. Pure.
 *
 * Only surface forecasts (TAFs) move with time: icing, turbulence, winds
 * aloft, advisories, PIREPs, NOTAMs and TFRs stay as of the original brief.
 * So this answers "does the airport weather get better if I wait", and
 * nothing more. Beyond a few hours, re-brief.
 */
import type { AircraftCaps, BriefData, Evaluation, Minimums } from './types.ts'
import { evaluateBrief } from './rules.ts'

export type ScanRow = { hours: number; etdMs: number; evaluation: Evaluation }

export function shiftBrief(data: BriefData, shiftMs: number): BriefData {
  const d = structuredClone(data)
  d.etdMs += shiftMs
  d.etaMs += shiftMs
  d.profile.forEach((p) => (p.timeMs += shiftMs))
  d.stations.forEach((st) => (st.etaMs += shiftMs))
  return d
}

export function scanDepartures(data: BriefData, mins: Minimums, caps: AircraftCaps, hours = 24): ScanRow[] {
  const rows: ScanRow[] = []
  for (let h = 0; h <= hours; h++) {
    const d = shiftBrief(data, h * 3600000)
    rows.push({ hours: h, etdMs: d.etdMs, evaluation: evaluateBrief(d, mins, caps) })
  }
  return rows
}
