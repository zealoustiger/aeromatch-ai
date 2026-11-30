'use client'

import { useState } from 'react'

const CHARTS = [
  { h: 0, file: 'F000_wpc_sfc', label: 'Now' },
  { h: 6, file: 'F006_wpc_prog', label: '+6 h' },
  { h: 12, file: 'F012_wpc_prog', label: '+12 h' },
  { h: 18, file: 'F018_wpc_prog', label: '+18 h' },
  { h: 24, file: 'F024_wpc_prog', label: '+24 h' },
  { h: 36, file: 'F036_wpc_prog', label: '+36 h' },
  { h: 48, file: 'F048_wpc_prog', label: '+48 h' },
]

/**
 * Surface analysis and prog charts, straight from the Aviation Weather Center.
 * These are live images: they show the charts as issued now, not as they were
 * when the brief was saved. Opens on the one closest to the departure time.
 */
export default function SurfaceChart({ etdMs }: { etdMs: number }) {
  const [state] = useState(() => {
    const ahead = (etdMs - Date.now()) / 3600000
    const best = CHARTS.reduce((a, b) => (Math.abs(b.h - ahead) < Math.abs(a.h - ahead) ? b : a))
    return { ahead, best: ahead < -3 ? CHARTS[0] : best }
  })
  const [h, setH] = useState(state.best.h)
  const chart = CHARTS.find((c) => c.h === h) ?? CHARTS[0]

  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        {CHARTS.map((c) => (
          <button
            key={c.h}
            type="button"
            onClick={() => setH(c.h)}
            aria-pressed={h === c.h}
            className={`rounded-full px-3 py-1 text-sm font-medium transition-colors ${h === c.h ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}`}
          >
            {c.label}
            {c.h === state.best.h && state.ahead >= -3 && <span className="ml-1 text-xs opacity-70">· departure</span>}
          </button>
        ))}
      </div>
      {state.ahead < -3 && <p className="mt-2 text-sm text-amber-800">This flight’s departure time has passed. The charts below are today’s, not the ones for that flight.</p>}
      <a href={`https://aviationweather.gov/data/products/progs/${chart.file}.gif`} target="_blank" rel="noopener noreferrer" className="mt-3 block overflow-hidden rounded-xl border border-slate-200 bg-white">
        {/* eslint-disable-next-line @next/next/no-img-element -- live third-party chart; must not be cached or resized by the image optimizer */}
        <img src={`https://aviationweather.gov/data/products/progs/${chart.file}.gif`} alt={`${chart.h === 0 ? 'Surface analysis' : `Surface prog chart, ${chart.h} hours ahead`} from the Aviation Weather Center`} className="h-auto w-full" loading="lazy" />
      </a>
    </div>
  )
}
