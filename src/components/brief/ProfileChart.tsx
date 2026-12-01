'use client'

import { useEffect, useState } from 'react'
import type { CrossSection, ProfilePoint, TerrainSpan } from '@/lib/brief/types'

type Layer = 'icing' | 'turb' | 'temp' | 'wind'

const W = 1000
const H = 400
const M = { l: 58, r: 14, t: 16, b: 38 }

const ICING_FILL = ['transparent', '#dbeafe', '#93c5fd', '#818cf8', '#c026d3']
const ICING_WORD = ['None', 'Trace', 'Light', 'Moderate', 'Severe']
const turbFill = (v: number) => (v < 0.15 ? 'transparent' : v < 0.35 ? '#fef3c7' : v < 0.65 ? '#fdba74' : '#f87171')
const tempFill = (t: number | null) =>
  t == null ? 'transparent' : t <= -10 ? '#93c5fd' : t <= 0 ? '#dbeafe' : t <= 10 ? '#fef9c3' : '#fed7aa'
const windFill = (kt: number) => (kt < 20 ? 'transparent' : kt < 30 ? '#fef3c7' : kt < 45 ? '#fdba74' : '#f87171')

/**
 * Side view of the route: terrain, the planned flight path, and one hazard
 * layer at a time painted as a segment × altitude grid. The grid is exactly
 * what the rules engine read, so what looks bad here is what got flagged.
 */
export default function ProfileChart({
  profile,
  cross,
  terrain,
  terrainKind,
  distanceNm,
  cruiseAltFt,
  dep,
  dest,
  initialLayer,
}: {
  profile: ProfilePoint[]
  cross: CrossSection
  terrain: TerrainSpan[]
  terrainKind: 'mora' | 'elevation'
  distanceNm: number
  cruiseAltFt: number
  dep: string
  dest: string
  initialLayer?: Layer
}) {
  const available: Layer[] = [
    ...(cross.icing ? (['icing'] as const) : []),
    ...(cross.turb ? (['turb'] as const) : []),
    ...(cross.tempC ? (['temp'] as const) : []),
    ...(cross.wind ? (['wind'] as const) : []),
  ]
  const [layer, setLayer] = useState<Layer>(initialLayer && available.includes(initialLayer) ? initialLayer : (available[0] ?? 'icing'))

  // A summary bullet can ask for one layer ("View icing by altitude").
  useEffect(() => {
    const on = (e: Event) => {
      const want = (e as CustomEvent<string>).detail as Layer
      if (available.includes(want)) setLayer(want)
    }
    window.addEventListener('brief:layer', on)
    return () => window.removeEventListener('brief:layer', on)
    // `available` is derived from `cross`, which is fixed for a rendered brief.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cross])

  const levels = cross.levelsFt
  const terrainMax = Math.max(0, ...terrain.map((t) => t.ft))
  const top = Math.max(cruiseAltFt + 2500, terrainMax + 2500, Math.min(levels[levels.length - 1] ?? 0, cruiseAltFt + 6500), 4000)
  const total = Math.max(distanceNm, 1)
  const x = (nm: number) => M.l + (Math.min(Math.max(nm, 0), total) / total) * (W - M.l - M.r)
  const y = (alt: number) => H - M.b - (Math.min(Math.max(alt, 0), top) / top) * (H - M.t - M.b)

  // Each level owns the band halfway to its neighbours.
  const band = (i: number) => {
    const lo = i === 0 ? Math.max(0, levels[0] - (levels[1] - levels[0]) / 2) : (levels[i - 1] + levels[i]) / 2
    const hi = i === levels.length - 1 ? levels[i] + (levels[i] - levels[i - 1]) / 2 : (levels[i] + levels[i + 1]) / 2
    return { lo, hi }
  }

  // Freezing level per segment: interpolate between the levels that straddle 0°C.
  const fz = cross.tempC
    ? cross.segments.map((seg, s) => {
        const row = cross.tempC![s]
        for (let l = 1; l < levels.length; l++) {
          const a = row[l - 1]
          const b = row[l]
          if (a != null && b != null && a > 0 && b <= 0) return { seg, alt: levels[l - 1] + ((levels[l] - levels[l - 1]) * a) / (a - b) }
        }
        return row[0] != null && row[0] <= 0 ? { seg, alt: levels[0] } : null
      })
    : []

  const terrainPath =
    terrain.length > 0
      ? `M ${x(terrain[0].fromNm)} ${y(0)} ` +
        terrain.map((t) => `L ${x(t.fromNm)} ${y(t.ft)} L ${x(t.toNm)} ${y(t.ft)}`).join(' ') +
        ` L ${x(terrain[terrain.length - 1].toNm)} ${y(0)} Z`
      : ''

  const yTicks: number[] = []
  for (let a = 0; a <= top; a += top > 14000 ? 4000 : 2000) yTicks.push(a)
  const xStep = total > 400 ? 100 : total > 160 ? 50 : 25
  const xTicks: number[] = []
  for (let n = xStep; n < total - xStep / 3; n += xStep) xTicks.push(n)

  const labels: Record<Layer, string> = { icing: 'Icing', turb: 'Turbulence', temp: 'Temperature', wind: 'Wind' }

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        {available.map((l) => (
          <button
            key={l}
            type="button"
            onClick={() => setLayer(l)}
            aria-pressed={layer === l}
            className={`rounded-full px-3 py-1 text-sm font-medium transition-colors ${
              layer === l ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
            }`}
          >
            {labels[l]}
          </button>
        ))}
        {available.length === 0 && <span className="text-sm text-slate-500">No forecast grid for this brief. Showing terrain and flight path only.</span>}
      </div>

      <div className="overflow-x-auto">
        <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full min-w-[640px]" role="img" aria-label={`Route profile from ${dep} to ${dest} showing terrain, flight path and ${labels[layer].toLowerCase()}`}>
          <rect x={M.l} y={M.t} width={W - M.l - M.r} height={H - M.t - M.b} fill="#f8fafc" />

          {/* Hazard grid */}
          {cross.segments.map((seg, s) =>
            levels.map((lvl, l) => {
              const { lo, hi } = band(l)
              if (lo >= top) return null
              const rx = x(seg.fromNm)
              const rw = Math.max(0, x(seg.toNm) - rx)
              const ry = y(Math.min(hi, top))
              const rh = Math.max(0, y(lo) - ry)
              let fill = 'transparent'
              let text = ''
              if (layer === 'icing' && cross.icing) {
                const v = cross.icing[s]?.[l] ?? 0
                fill = ICING_FILL[Math.min(4, Math.max(0, Math.round(v)))]
                text = v > 0 ? ICING_WORD[Math.min(4, Math.round(v))] : ''
              } else if (layer === 'turb' && cross.turb) {
                const v = cross.turb[s]?.[l] ?? 0
                fill = turbFill(v)
                text = v >= 0.15 ? v.toFixed(1) : ''
              } else if (layer === 'temp' && cross.tempC) {
                const v = cross.tempC[s]?.[l] ?? null
                fill = tempFill(v)
                text = v == null ? '' : `${v > 0 ? '+' : ''}${v}°`
              } else if (layer === 'wind' && cross.wind) {
                const v = cross.wind[s]?.[l]
                fill = v ? windFill(v.kt) : 'transparent'
                text = v ? `${String(Math.round(v.dir)).padStart(3, '0')}/${Math.round(v.kt)}` : ''
              }
              return (
                <g key={`${s}-${l}`}>
                  <rect x={rx} y={ry} width={rw} height={rh} fill={fill} stroke="#e2e8f0" strokeWidth={0.5} />
                  {text && rw > 54 && rh > 16 && (
                    <text x={rx + rw / 2} y={ry + rh / 2 + 4} textAnchor="middle" fontSize={11} fill="#334155">
                      {text}
                    </text>
                  )}
                </g>
              )
            })
          )}

          {/* Altitude grid lines + labels */}
          {yTicks.map((a) => (
            <g key={a}>
              <line x1={M.l} x2={W - M.r} y1={y(a)} y2={y(a)} stroke="#cbd5e1" strokeWidth={0.5} strokeDasharray="2 4" />
              <text x={M.l - 8} y={y(a) + 4} textAnchor="end" fontSize={11} fill="#64748b">
                {a === 0 ? 'SFC' : `${(a / 1000).toFixed(0)}k`}
              </text>
            </g>
          ))}

          {/* Terrain */}
          {terrainPath && <path d={terrainPath} fill="#94a3b8" fillOpacity={0.85} stroke="#64748b" strokeWidth={1} />}

          {/* Freezing level */}
          {fz.map((f, i) =>
            f && f.alt <= top ? (
              <line key={i} x1={x(f.seg.fromNm)} x2={x(f.seg.toNm)} y1={y(f.alt)} y2={y(f.alt)} stroke="#0891b2" strokeWidth={2} strokeDasharray="6 4" />
            ) : null
          )}

          {/* Flight path */}
          {profile.length > 1 && (
            <polyline points={profile.map((p) => `${x(p.nm)},${y(p.altFt)}`).join(' ')} fill="none" stroke="#0f172a" strokeWidth={3} strokeLinejoin="round" strokeLinecap="round" />
          )}

          {/* Distance axis */}
          <line x1={M.l} x2={W - M.r} y1={H - M.b} y2={H - M.b} stroke="#64748b" strokeWidth={1} />
          {xTicks.map((n) => (
            <text key={n} x={x(n)} y={H - M.b + 16} textAnchor="middle" fontSize={11} fill="#64748b">
              {n} NM
            </text>
          ))}
          <text x={M.l} y={H - 6} textAnchor="start" fontSize={13} fontWeight={600} fill="#0f172a">
            {dep}
          </text>
          <text x={W - M.r} y={H - 6} textAnchor="end" fontSize={13} fontWeight={600} fill="#0f172a">
            {dest}
          </text>
        </svg>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-slate-600">
        <span className="inline-flex items-center gap-1.5">
          <span className="inline-block h-0.5 w-5 bg-slate-900" /> Flight path
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="inline-block h-3 w-5 rounded-sm bg-slate-400" /> {terrainKind === 'mora' ? 'Grid MORA (terrain + 1,000–2,000 ft)' : 'Terrain on the direct track'}
        </span>
        {cross.tempC && (
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-0 w-5 border-t-2 border-dashed border-cyan-600" /> Freezing level
          </span>
        )}
        {layer === 'icing' &&
          [1, 2, 3, 4].map((v) => (
            <span key={v} className="inline-flex items-center gap-1.5">
              <span className="inline-block h-3 w-4 rounded-sm" style={{ background: ICING_FILL[v] }} /> {ICING_WORD[v]}
            </span>
          ))}
        {layer === 'turb' &&
          ([
            [0.2, 'Light'],
            [0.5, 'Moderate'],
            [0.8, 'Severe'],
          ] as const).map(([v, name]) => (
            <span key={name} className="inline-flex items-center gap-1.5">
              <span className="inline-block h-3 w-4 rounded-sm" style={{ background: turbFill(v) }} /> {name}
            </span>
          ))}
        {layer === 'wind' && <span>Direction (true) / knots. Shaded from 20 kt.</span>}
      </div>
    </div>
  )
}
