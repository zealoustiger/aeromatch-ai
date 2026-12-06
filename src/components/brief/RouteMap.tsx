'use client'

import dynamic from 'next/dynamic'

export type RouteMapProps = {
  dep: { id: string; lat: number; lon: number }
  dest: { id: string; lat: number; lon: number }
  /** `cat` is the flight category forecast for when the flight passes (or observed now when there is no forecast). */
  stations: { id: string; lat: number; lon: number; end: boolean; cat: string; label: string }[]
  advisories: { kind: string; hazard: string; label: string; coords: { lat: number; lon: number }[] }[]
}

// Leaflet touches `window` at import time, so it never goes in the server bundle.
const RouteMapLeaflet = dynamic(() => import('./RouteMapLeaflet'), {
  ssr: false,
  loading: () => <div className="h-[420px] w-full animate-pulse rounded-xl bg-slate-100" />,
})

export default function RouteMap(props: RouteMapProps) {
  return (
    <div>
      <RouteMapLeaflet {...props} />
      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-slate-600">
        {([
          ['VFR', '#16a34a'],
          ['MVFR', '#2563eb'],
          ['IFR', '#dc2626'],
          ['LIFR', '#c026d3'],
        ] as const).map(([name, color]) => (
          <span key={name} className="inline-flex items-center gap-1.5">
            <span className="inline-block h-3 w-3 rounded-full ring-1 ring-slate-900" style={{ background: color }} /> {name}
          </span>
        ))}
        <span className="inline-flex items-center gap-1.5">
          <span className="inline-block h-3 w-4 rounded-sm border-2 border-red-600 bg-red-600/20" /> SIGMET
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="inline-block h-3 w-4 rounded-sm border border-dashed border-slate-600" /> G-AIRMET
        </span>
      </div>
    </div>
  )
}
