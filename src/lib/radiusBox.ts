export interface RadiusBox {
  minLat: number
  maxLat: number
  /** Null when the box would cross the date line or a pole: skip the longitude filter. */
  minLng: number | null
  maxLng: number | null
}

/** Lat/lng box that fully contains a circle of `radiusNm` around a point. */
export function radiusBox(lat: number, lng: number, radiusNm: number): RadiusBox {
  // 1 degree of latitude is ~60 nm. The 2% margin keeps edge airports in the box;
  // the exact great-circle check runs afterwards.
  const dLat = (radiusNm / 60) * 1.02
  const minLat = lat - dLat
  const maxLat = lat + dLat
  const cos = Math.cos((Math.min(89.9, Math.max(Math.abs(minLat), Math.abs(maxLat))) * Math.PI) / 180)
  const dLng = dLat / cos
  const wraps = Math.abs(minLat) >= 89 || Math.abs(maxLat) >= 89 || lng - dLng < -180 || lng + dLng > 180
  return { minLat, maxLat, minLng: wraps ? null : lng - dLng, maxLng: wraps ? null : lng + dLng }
}
