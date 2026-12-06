/** Display helpers shared by the /brief pages. */
import type { FlightCategory, Severity, Verdict } from './types.ts'

export const ft = (n: number | null | undefined) => (n == null ? '—' : `${Math.round(n).toLocaleString('en-US')} ft`)

export function zulu(ms: number, withDate = false): string {
  const d = new Date(ms)
  const t = `${String(d.getUTCHours()).padStart(2, '0')}${String(d.getUTCMinutes()).padStart(2, '0')}Z`
  if (!withDate) return t
  return `${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })} ${t}`
}

export const VERDICT_LABEL: Record<Verdict, string> = { nogo: 'No-go', caution: 'Caution', go: 'Within your limits' }

export const VERDICT_STYLE: Record<Verdict, { chip: string; banner: string; dot: string }> = {
  nogo: { chip: 'bg-red-100 text-red-800 ring-red-200', banner: 'border-red-200 bg-red-50', dot: 'bg-red-500' },
  caution: { chip: 'bg-amber-100 text-amber-900 ring-amber-200', banner: 'border-amber-200 bg-amber-50', dot: 'bg-amber-500' },
  go: { chip: 'bg-emerald-100 text-emerald-800 ring-emerald-200', banner: 'border-emerald-200 bg-emerald-50', dot: 'bg-emerald-500' },
}

export const SEVERITY_STYLE: Record<Severity, { label: string; chip: string; bar: string }> = {
  nogo: { label: 'No-go', chip: 'bg-red-100 text-red-800', bar: 'border-l-red-500' },
  caution: { label: 'Caution', chip: 'bg-amber-100 text-amber-900', bar: 'border-l-amber-400' },
  info: { label: 'FYI', chip: 'bg-slate-100 text-slate-600', bar: 'border-l-slate-300' },
}

export const CAT_STYLE: Record<FlightCategory, string> = {
  VFR: 'bg-emerald-100 text-emerald-800',
  MVFR: 'bg-blue-100 text-blue-800',
  IFR: 'bg-red-100 text-red-800',
  LIFR: 'bg-fuchsia-100 text-fuchsia-800',
  UNKN: 'bg-slate-100 text-slate-500',
}
