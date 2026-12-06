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

/**
 * Queue a ForeFlight brief for one of the pilot's saved flights. The website
 * cannot reach ForeFlight itself (its connector only works inside a Claude
 * session), so this only records the request; a Claude session or the local
 * bridge (scripts/flight-bridge.mjs) picks it up and saves the brief.
 */
export async function queueFlightBrief(fd: FormData) {
  const ctx = await getPilotContext()
  if (!ctx) redirect('/auth?next=/brief')
  const planId = str(fd, 'planId')
  const { data: plan } = await ctx.supabase.from('flight_plans').select('*').eq('id', planId).maybeSingle()
  if (!plan) redirect('/brief?error=' + encodeURIComponent('That flight is no longer in the list. Refresh from ForeFlight.'))
  // Started from a brief page: go back there, where the progress shows.
  const returnTo = str(fd, 'returnTo')
  const back = /^[0-9a-f-]{36}$/i.test(returnTo) ? `/brief/${returnTo}` : '/brief'
  const etd = str(fd, 'etd')
  const etdMs = etd ? Date.parse(etd) : NaN
  // One brief per flight: a second click while Claude is working would only queue the same work twice.
  const { data: open } = await ctx.supabase.from('flight_jobs').select('id').eq('kind', 'brief').in('status', ['queued', 'running']).eq('payload->>plan_id', plan.id).limit(1)
  if (open?.length) redirect(back)
  await ctx.supabase.from('flight_jobs').insert({
    user_id: ctx.user.id,
    kind: 'brief',
    payload: {
      plan_id: plan.id,
      foreflight_plan_id: plan.foreflight_plan_id,
      from: plan.dep,
      to: plan.dest,
      route: plan.route,
      flight_rules: plan.rules,
      cruise_altitude_ft: plan.cruise_alt_ft,
      tail: plan.tail,
      foreflight_aircraft_id: plan.foreflight_aircraft_id,
      saved_departure_time: plan.etd,
      // Set only when the pilot picked a different time than the saved plan's.
      departure_time: Number.isFinite(etdMs) ? new Date(etdMs).toISOString() : null,
    },
  })
  revalidatePath('/brief')
  redirect(back)
}

export async function queueFlightSync() {
  const ctx = await getPilotContext()
  if (!ctx) redirect('/auth?next=/brief')
  const { data: pending } = await ctx.supabase.from('flight_jobs').select('id').eq('kind', 'sync_flights').in('status', ['queued', 'running']).limit(1)
  if (!pending?.length) await ctx.supabase.from('flight_jobs').insert({ user_id: ctx.user.id, kind: 'sync_flights', payload: {} })
  revalidatePath('/brief')
  redirect('/brief')
}

/** Ask Claude a question about a brief. Returns the queued job id, or an error string. */
export async function askAboutBrief(briefId: string, question: string): Promise<{ ok: true; jobId: string } | { ok: false; error: string }> {
  const ctx = await getPilotContext()
  if (!ctx) return { ok: false, error: 'Sign in again to ask a question.' }
  const text = question.trim().slice(0, 2000)
  if (!text) return { ok: false, error: 'Type a question first.' }
  const { data: brief } = await ctx.supabase.from('flight_briefs').select('id').eq('id', briefId).maybeSingle()
  if (!brief) return { ok: false, error: 'Brief not found.' }
  const { data: open } = await ctx.supabase.from('flight_jobs').select('id').eq('brief_id', briefId).eq('kind', 'chat').in('status', ['queued', 'running']).limit(1)
  if (open?.length) return { ok: false, error: 'Claude is still answering your last question.' }
  const { data: job, error } = await ctx.supabase.from('flight_jobs').insert({ user_id: ctx.user.id, kind: 'chat', brief_id: briefId, payload: {} }).select('id').single()
  if (error || !job) return { ok: false, error: 'Could not queue the question.' }
  const { error: e2 } = await ctx.supabase.from('flight_chat_messages').insert({ brief_id: briefId, user_id: ctx.user.id, role: 'user', content: text, job_id: job.id })
  if (e2) return { ok: false, error: 'Could not save the question.' }
  return { ok: true, jobId: job.id }
}
