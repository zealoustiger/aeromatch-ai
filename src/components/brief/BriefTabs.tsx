'use client'

import { useSyncExternalStore } from 'react'

export type BriefTab = { id: string; label: string; count?: number; tone?: 'nogo' | 'caution' }

const EVENT = 'brief:tab'
const subscribe = (fn: () => void) => {
  window.addEventListener('hashchange', fn)
  window.addEventListener(EVENT, fn)
  return () => {
    window.removeEventListener('hashchange', fn)
    window.removeEventListener(EVENT, fn)
  }
}

/** Switch tabs from anywhere on the page (the chat panel uses this to jump to a finding). */
export function openBriefTab(id: string) {
  window.history.replaceState(null, '', `#${id}`)
  window.dispatchEvent(new Event(EVENT))
}

/** Go to a finding on the Risks tab, open it and flash it. */
export function showFinding(id: string) {
  openBriefTab('risks')
  // Let the Risks tab paint before looking for the card.
  window.setTimeout(() => {
    const el = document.getElementById(`finding-${id}`)
    if (!el) return
    if (el instanceof HTMLDetailsElement) el.open = true
    el.scrollIntoView({ block: 'center', behavior: 'smooth' })
    el.classList.add('ring-2', 'ring-sky-400', 'ring-offset-2')
    window.setTimeout(() => el.classList.remove('ring-2', 'ring-sky-400', 'ring-offset-2'), 2200)
  }, 80)
}

const DOT = { nogo: 'bg-red-500', caution: 'bg-amber-400', info: 'bg-slate-300' }

/** A flagged risk shown on another tab: click to see it, with its options, on the Risks tab. */
export function RiskLink({ id, title, severity }: { id: string; title: string; severity: 'nogo' | 'caution' | 'info' }) {
  return (
    <button type="button" onClick={() => showFinding(id)} className="inline-flex max-w-full items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-left text-sm font-medium text-slate-800 hover:border-sky-300 hover:bg-sky-50">
      <span className={`h-2 w-2 shrink-0 rounded-full ${DOT[severity]}`} />
      <span className="truncate">{title}</span>
      <span className="shrink-0 text-xs font-semibold text-sky-700">options →</span>
    </button>
  )
}

const TONE = { nogo: 'bg-red-100 text-red-800', caution: 'bg-amber-100 text-amber-900' }

/**
 * Tabs for the sections of a brief, in the order of a standard briefing. The
 * open tab lives in the URL hash so a reload or a shared link lands on it.
 */
export default function BriefTabs({ tabs, panels }: { tabs: BriefTab[]; panels: Record<string, React.ReactNode> }) {
  const hash = useSyncExternalStore(subscribe, () => window.location.hash.slice(1), () => '')
  const active = tabs.some((t) => t.id === hash) ? hash : tabs[0].id

  return (
    <div>
      <div role="tablist" aria-label="Brief sections" className="sticky top-16 z-30 -mx-4 flex gap-1 overflow-x-auto border-b border-slate-200 bg-slate-50/95 px-4 backdrop-blur sm:mx-0 sm:px-0">
        {tabs.map((t) => (
          <button
            key={t.id}
            role="tab"
            type="button"
            id={`tab-${t.id}`}
            aria-selected={active === t.id}
            aria-controls={`panel-${t.id}`}
            onClick={() => openBriefTab(t.id)}
            className={`-mb-px inline-flex shrink-0 items-center gap-1.5 border-b-2 px-3 py-2.5 text-sm font-medium transition-colors ${
              active === t.id ? 'border-sky-600 text-sky-700' : 'border-transparent text-slate-600 hover:border-slate-300 hover:text-slate-900'
            }`}
          >
            {t.label}
            {t.count ? <span className={`rounded-full px-1.5 text-xs font-semibold ${t.tone ? TONE[t.tone] : 'bg-slate-200 text-slate-600'}`}>{t.count}</span> : null}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`panel-${active}`} aria-labelledby={`tab-${active}`} className="pt-5">
        {panels[active]}
      </div>
    </div>
  )
}
