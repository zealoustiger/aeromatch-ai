/**
 * Who decides the risks. Pure.
 *
 * When a brief has Claude's assessment (`analysis.risks`), that is the risk
 * list and its worst severity is the verdict. The fixed rules still run, but
 * only as limit checks: arithmetic against the pilot's minimums and the
 * aircraft's limits that Claude is handed as input and must account for, one
 * by one, either inside a risk or set aside with a reason. A brief without an
 * assessment (free data, or not analysed yet) falls back to the checks alone.
 */
import { SUMMARY_VIEWS } from './types.ts'
import type { Analysis, ClaudeRisk, Evaluation, Evidence, Finding, Severity, SummaryPoint, Verdict } from './types.ts'

const SEVERITIES: Severity[] = ['nogo', 'caution', 'info']
const SECTIONS = ['adverse', 'wx', 'winds']
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '')
const list = (v: unknown, n: number, max: number) => (Array.isArray(v) ? v.map((x) => str(x, max)).filter(Boolean).slice(0, n) : [])

/** Clean up what Claude wrote into the stored shape. Throws with a message Claude can act on. */
export function parseAssessment(raw: Record<string, unknown>): Pick<Analysis, 'risks' | 'setAside'> {
  if (!Array.isArray(raw.risks)) throw new Error('analysis.risks must be an array (empty only if nothing at all is worth flagging)')
  const seen = new Set<string>()
  const risks = raw.risks.map((r: Record<string, unknown>, i: number): ClaudeRisk => {
    const id = str(r.id, 60).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '')
    if (!id || seen.has(id)) throw new Error(`risks[${i}].id must be a unique short slug`)
    seen.add(id)
    if (!SEVERITIES.includes(r.severity as Severity)) throw new Error(`risks[${i}].severity must be nogo, caution or info`)
    const title = str(r.title, 140)
    const bullets = list(r.bullets, 5, 320)
    if (!title || !bullets.length) throw new Error(`risks[${i}] needs a title and at least one bullet`)
    const options = list(r.options, 5, 320)
    if (r.severity !== 'info' && !options.length) throw new Error(`risks[${i}] (${id}) is ${r.severity} and needs at least one option`)
    return {
      id,
      severity: r.severity as Severity,
      title,
      where: str(r.where, 80) || null,
      section: SECTIONS.includes(r.section as string) ? (r.section as ClaudeRisk['section']) : null,
      bullets,
      options,
      checks: list(r.checks, 20, 80),
      quotes: Array.isArray(r.quotes)
        ? r.quotes.map((q: Record<string, unknown>) => ({ label: str(q.label, 80), raw: str(q.raw, 2000) })).filter((q: Evidence) => q.label && q.raw).slice(0, 4)
        : [],
    }
  })
  const setAside = Array.isArray(raw.setAside)
    ? raw.setAside.map((x: Record<string, unknown>) => ({ id: str(x.id, 80), reason: str(x.reason, 300) })).filter((x: { id: string; reason: string }) => x.id && x.reason)
    : []
  return { risks, setAside }
}

/** The summary bullets: a view that is not a known tab, profile layer or one of the listed risks is dropped. */
export function parseSummary(raw: unknown, riskIds: string[]): SummaryPoint[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const out = raw
    .map((x: Record<string, unknown>): SummaryPoint => {
      const view = str(x.view, 80)
      const ok = (SUMMARY_VIEWS as readonly string[]).includes(view) || (view.startsWith('risk:') && riskIds.includes(view.slice(5)))
      return { text: str(x.text, 240), view: ok ? view : null, change: str(x.change, 240) || null }
    })
    .filter((x) => x.text)
    .slice(0, 4)
  return out.length ? out : undefined
}

/** Failed limit checks (no-go or caution) the assessment neither covers nor sets aside. */
export function unaccounted(a: Pick<Analysis, 'risks' | 'setAside'>, checks: Finding[]): Finding[] {
  const handled = new Set([...(a.risks ?? []).flatMap((r) => r.checks), ...(a.setAside ?? []).map((x) => x.id)])
  return checks.filter((c) => c.severity !== 'info' && !handled.has(c.id))
}

export type Assessment = {
  by: 'claude' | 'checks'
  verdict: Verdict
  /** The risk list to show, most important first. */
  risks: Finding[]
  /** Claude's options per risk id (empty when `by` is 'checks'). */
  options: Record<string, string[]>
  setAside: { check: Finding; reason: string }[]
  /** Limit checks failing now that the saved assessment never considered (minimums or aircraft changed since). */
  unaccounted: Finding[]
}

export function resolveAssessment(analysis: Analysis | null, evaluation: Evaluation): Assessment {
  const checks = evaluation.findings
  if (!analysis?.risks) {
    const ranked = analysis?.rankedIds ?? []
    const risks = [...checks].sort((a, b) => {
      const ia = ranked.indexOf(a.id)
      const ib = ranked.indexOf(b.id)
      if (ia >= 0 || ib >= 0) return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib)
      return b.score - a.score
    })
    return { by: 'checks', verdict: evaluation.verdict, risks, options: {}, setAside: [], unaccounted: [] }
  }
  const byId = new Map(checks.map((c) => [c.id, c]))
  const risks = analysis.risks.map((r, i): Finding => {
    const linked = r.checks.map((id) => byId.get(id)).filter((c): c is Finding => !!c)
    const evidence: Evidence[] = []
    for (const e of [...(r.quotes ?? []), ...linked.flatMap((c) => c.evidence)]) if (!evidence.some((x) => x.label === e.label && x.raw === e.raw)) evidence.push(e)
    return {
      id: r.id,
      category: linked[0]?.category ?? 'data',
      severity: r.severity,
      score: 100 - i,
      title: r.title,
      detail: r.bullets.join('\n'),
      where: r.where ?? linked[0]?.where ?? null,
      limit: linked.find((c) => c.limit)?.limit ?? null,
      evidence: evidence.slice(0, 6),
      section: r.section ?? null,
    }
  })
  const verdict: Verdict = risks.some((r) => r.severity === 'nogo') ? 'nogo' : risks.some((r) => r.severity === 'caution') ? 'caution' : 'go'
  return {
    by: 'claude',
    verdict,
    risks,
    options: Object.fromEntries(analysis.risks.map((r) => [r.id, r.options])),
    setAside: (analysis.setAside ?? []).flatMap((x) => (byId.has(x.id) ? [{ check: byId.get(x.id) as Finding, reason: x.reason }] : [])),
    unaccounted: unaccounted(analysis, checks),
  }
}
