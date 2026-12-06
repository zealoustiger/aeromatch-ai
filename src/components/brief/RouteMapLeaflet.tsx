'use client'

import { CircleMarker, LayerGroup, LayersControl, MapContainer, Polygon, Polyline, TileLayer, Tooltip } from 'react-leaflet'
import 'leaflet/dist/leaflet.css'
import type { RouteMapProps } from './RouteMap'

const CAT_COLOR: Record<string, string> = { VFR: '#16a34a', MVFR: '#2563eb', IFR: '#dc2626', LIFR: '#c026d3', UNKN: '#94a3b8' }
const hazardColor = (kind: string, hazard: string) =>
  kind === 'SIGMET' ? '#dc2626' : /ICE|FZLVL/.test(hazard) ? '#0891b2' : /TURB/.test(hazard) ? '#ea580c' : /IFR|MT_OBSC/.test(hazard) ? '#7c3aed' : '#ca8a04'

export default function RouteMapLeaflet({ dep, dest, stations, advisories }: RouteMapProps) {
  const pad = 0.35
  const bounds: [[number, number], [number, number]] = [
    [Math.min(dep.lat, dest.lat) - pad, Math.min(dep.lon, dest.lon) - pad],
    [Math.max(dep.lat, dest.lat) + pad, Math.max(dep.lon, dest.lon) + pad],
  ]
  const sigmets = advisories.filter((a) => a.kind === 'SIGMET')
  const airmets = advisories.filter((a) => a.kind !== 'SIGMET')
  const area = (a: RouteMapProps['advisories'][number], i: number) => {
    const color = hazardColor(a.kind, a.hazard)
    return (
      <Polygon
        key={`${a.kind}-${i}`}
        positions={a.coords.map((p) => [p.lat, p.lon] as [number, number])}
        pathOptions={{ color, weight: a.kind === 'SIGMET' ? 2 : 1.5, fillOpacity: a.kind === 'SIGMET' ? 0.18 : 0.08, dashArray: a.kind === 'SIGMET' ? undefined : '6 5' }}
      >
        <Tooltip sticky>{a.label}</Tooltip>
      </Polygon>
    )
  }

  return (
    <MapContainer bounds={bounds} scrollWheelZoom={false} className="z-0 h-[420px] w-full rounded-xl">
      <TileLayer attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" />
      <LayersControl position="topright" collapsed={false}>
        <LayersControl.Overlay checked name="Radar (live, now)">
          <TileLayer
            attribution='Radar: <a href="https://mesonet.agron.iastate.edu/">Iowa Environmental Mesonet</a>'
            url="https://mesonet.agron.iastate.edu/cache/tile.py/1.0.0/nexrad-n0q-900913/{z}/{x}/{y}.png"
            opacity={0.55}
          />
        </LayersControl.Overlay>
        <LayersControl.Overlay checked name={`SIGMETs (${sigmets.length})`}>
          <LayerGroup>{sigmets.map(area)}</LayerGroup>
        </LayersControl.Overlay>
        <LayersControl.Overlay checked={airmets.length <= 3} name={`G-AIRMETs (${airmets.length})`}>
          <LayerGroup>{airmets.map(area)}</LayerGroup>
        </LayersControl.Overlay>
        <LayersControl.Overlay checked name="Stations">
          <LayerGroup>
            {stations.map((s) => (
              <CircleMarker
                key={s.id}
                center={[s.lat, s.lon]}
                radius={s.end ? 9 : 6}
                pathOptions={{ color: '#0f172a', weight: s.end ? 2 : 1, fillColor: CAT_COLOR[s.cat] ?? CAT_COLOR.UNKN, fillOpacity: 0.95 }}
              >
                <Tooltip permanent={s.end} direction="top" offset={[0, -6]}>
                  <strong>{s.id}</strong> {s.cat === 'UNKN' ? '' : s.cat}
                  {!s.end && <span className="block text-[11px]">{s.label}</span>}
                </Tooltip>
              </CircleMarker>
            ))}
          </LayerGroup>
        </LayersControl.Overlay>
      </LayersControl>
      <Polyline positions={[[dep.lat, dep.lon], [dest.lat, dest.lon]]} pathOptions={{ color: '#0f172a', weight: 3 }} />
    </MapContainer>
  )
}
