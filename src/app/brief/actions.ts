'use server'

import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { getPilotContext } from '@/lib/brief/server'
import { buildFromAwc } from '@/lib/brief/build'
import { DEFAULT_CAPS, DEFAULT_MINIMUMS } from '@/lib/brief/types'
import type { AircraftCaps, Minimums } from '@/lib/brief/types'

const str = (fd: FormData, k: string) => String(fd.get(k) ?? '').trim()
const intOr = (fd: FormData, k: string, fallback: number, min: number, max: number) => {
  const n = Number(str(fd, k))
  return Number.isFinite(n) && str(fd, k) !== '' ? Math.min(max, Math.max(min, Math.round(n))) : fallback
}
const intOrNull = (fd: FormData, k: string, min: number, max: number) => {
  const n = Number(str(fd, k))
  return Number.isFinite(n) && str(fd, k) !== '' ? Math.min(max, Math.max(min, Math.round(n))) : null
}
const bool = (fd: FormData, k: string) => fd.get(k) === 'on'

export async function saveMinimums(fd: FormData) {
  const ctx = await getPilotContext()
  if (!ctx) redirect('/auth?next=/brief/settings')
  const d = DEFAULT_MINIMUMS
  const minimums: Minimums = {
    instrumentRated: bool(fd, 'instrumentRated'),
    instrumentCurrent: bool(fd, 'instrumentRated') && bool(fd, 'instrumentCurrent'),
    nightOk: bool(fd, 'nightOk'),
    vfrCeilingFt: intOr(fd, 'vfrCeilingFt', d.vfrCeilingFt, 500, 20000),
    vfrVisSm: intOr(fd, 'vfrVisSm', d.vfrVisSm, 1, 20),
    vfrNightCeilingFt: intOr(fd, 'vfrNightCeilingFt', d.vfrNightCeilingFt, 500, 20000),
    vfrNightVisSm: intOr(fd, 'vfrNightVisSm', d.vfrNightVisSm, 1, 20),
    ifrCeilingFt: intOr(fd, 'ifrCeilingFt', d.ifrCeilingFt, 200, 10000),
    ifrVisSm: intOr(fd, 'ifrVisSm', d.ifrVisSm, 1, 20),
    maxWindKt: intOr(fd, 'maxWindKt', d.maxWindKt, 5, 60),
    maxGustKt: intOr(fd, 'maxGustKt', d.maxGustKt, 5, 60),
    maxGustSpreadKt: intOr(fd, 'maxGustSpreadKt', d.maxGustSpreadKt, 0, 40),
    maxCrosswindKt: intOr(fd, 'maxCrosswindKt', d.maxCrosswindKt, 0, 40),
    maxTurbulence: str(fd, 'maxTurbulence') === 'moderate' ? 'moderate' : 'light',
    minFuelReserveMin: intOr(fd, 'minFuelReserveMin', d.minFuelReserveMin, 30, 240),
    minRunwayFt: intOr(fd, 'minRunwayFt', d.minRunwayFt, 500, 12000),
    maxDensityAltFt: intOr(fd, 'maxDensityAltFt', d.maxDensityAltFt, 2000, 20000),
  }
  await ctx.supabase
    .from('flight_pilot_profiles')
    .upsert({ user_id: ctx.user.id, minimums, updated_at: new Date().toISOString() }, { onConflict: 'user_id' })
  revalidatePath('/brief', 'layout')
  redirect('/brief/settings?saved=minimums')
}

export async function saveAircraft(fd: FormData) {
  const ctx = await getPilotContext()
  if (!ctx) redirect('/auth?next=/brief/settings')
  const tail = str(fd, 'tail').toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 10)
  if (!tail) redirect('/brief/settings?error=tail')
  const id = str(fd, 'id')
  const caps: AircraftCaps = {
    type: str(fd, 'type').toUpperCase().slice(0, 8) || DEFAULT_CAPS.type,
    fiki: bool(fd, 'fiki'),
    ifrEquipped: bool(fd, 'ifrEquipped'),
    turbo: bool(fd, 'turbo'),
    oxygen: bool(fd, 'oxygen'),
    serviceCeilingFt: intOrNull(fd, 'serviceCeilingFt', 1000, 60000),
    maxDemoCrosswindKt: intOrNull(fd, 'maxDemoCrosswindKt', 0, 50),
    cruiseTasKt: intOrNull(fd, 'cruiseTasKt', 40, 500),
    minRunwayFt: intOrNull(fd, 'minRunwayFt', 300, 12000),
  }
  const isDefault = bool(fd, 'isDefault')
  if (isDefault) await ctx.supabase.from('flight_aircraft').update({ is_default: false }).eq('user_id', ctx.user.id)
  const row = { user_id: ctx.user.id, tail, label: str(fd, 'label').slice(0, 60) || null, caps, is_default: isDefault, updated_at: new Date().toISOString() }
  if (id) await ctx.supabase.from('flight_aircraft').update(row).eq('id', id)
  else await ctx.supabase.from('flight_aircraft').upsert(row, { onConflict: 'user_id,tail' })
  revalidatePath('/brief', 'layout')
  redirect(`/brief/settings?saved=${encodeURIComponent(tail)}`)
}

export async function deleteAircraft(fd: FormData) {
  const ctx = await getPilotContext()
  if (!ctx) redirect('/auth?next=/brief/settings')
  const id = str(fd, 'id')
  if (id) await ctx.supabase.from('flight_aircraft').delete().eq('id', id)
  revalidatePath('/brief', 'layout')
  redirect('/brief/settings')
}

/** Free-data brief (no ForeFlight): Aviation Weather Center + Open-Meteo. */
export async function createAwcBrief(fd: FormData) {
  const ctx = await getPilotContext()
  if (!ctx) redirect('/auth?next=/brief')
  const dep = str(fd, 'from').toUpperCase().replace(/[^A-Z0-9]/g, '')
  const dest = str(fd, 'to').toUpperCase().replace(/[^A-Z0-9]/g, '')
  const etdMs = Date.parse(str(fd, 'etd'))
  if (dep.length < 3 || dest.length < 3) redirect('/brief?error=' + encodeURIComponent('Enter a departure and a destination airport.'))
  if (!Number.isFinite(etdMs)) redirect('/brief?error=' + encodeURIComponent('Pick a departure time.'))
  const aircraft = ctx.aircraft.find((a) => a.id === str(fd, 'aircraftId')) ?? ctx.aircraft.find((a) => a.is_default) ?? null
  let id: string
  try {
    const data = await buildFromAwc({
      dep,
      dest,
      rules: str(fd, 'rules') === 'IFR' ? 'IFR' : 'VFR',
      cruiseAltFt: intOr(fd, 'cruiseAltFt', 6500, 1000, 45000),
      etdMs,
      caps: aircraft?.caps ?? DEFAULT_CAPS,
      aircraftLabel: aircraft ? `${aircraft.tail}${aircraft.label ? ` · ${aircraft.label}` : ''}` : null,
    })
    const { data: row, error } = await ctx.supabase
      .from('flight_briefs')
      .insert({
        user_id: ctx.user.id,
        source: 'awc',
        dep: data.dep,
        dest: data.dest,
        rules: data.rules,
        cruise_alt_ft: data.cruiseAltFt,
        etd: new Date(data.etdMs).toISOString(),
        aircraft_id: aircraft?.id ?? null,
        data,
      })
      .select('id')
      .single()
    if (error || !row) throw new Error(error?.message ?? 'Could not save the brief.')
    id = row.id
  } catch (e) {
    redirect('/brief?error=' + encodeURIComponent(e instanceof Error ? e.message : 'Could not build the brief.'))
  }
  revalidatePath('/brief')
  redirect(`/brief/${id}`)
}

export async function deleteBrief(fd: FormData) {
  const ctx = await getPilotContext()
  if (!ctx) redirect('/auth?next=/brief')
  const id = str(fd, 'id')
  if (id) await ctx.supabase.from('flight_briefs').delete().eq('id', id)
  revalidatePath('/brief')
  redirect('/brief')
}
