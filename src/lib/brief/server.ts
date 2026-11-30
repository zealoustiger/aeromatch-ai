import { createServerSupabaseClient } from '@/lib/supabase-server'
import { withDefaults } from './rules.ts'
import { DEFAULT_CAPS, DEFAULT_MINIMUMS } from './types.ts'
import type { AircraftCaps, Minimums } from './types.ts'

export type FlightAircraftRow = {
  id: string
  tail: string
  label: string | null
  caps: AircraftCaps
  is_default: boolean
  foreflight_aircraft_id: string | null
}

/**
 * The signed-in pilot's minimums + aircraft. Uses the cookie client on
 * purpose: these pages are per-viewer and RLS scopes every row to its owner.
 * (Public pages must never import this — see supabase-public.ts.)
 */
export async function getPilotContext() {
  const supabase = await createServerSupabaseClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return null
  const [{ data: prof }, { data: fleet }] = await Promise.all([
    supabase.from('flight_pilot_profiles').select('minimums').eq('user_id', user.id).maybeSingle(),
    supabase.from('flight_aircraft').select('id, tail, label, caps, is_default, foreflight_aircraft_id').eq('user_id', user.id).order('tail'),
  ])
  const aircraft: FlightAircraftRow[] = (fleet ?? []).map((a) => ({ ...a, caps: withDefaults(DEFAULT_CAPS, a.caps) }))
  return {
    supabase,
    user,
    minimums: withDefaults<Minimums>(DEFAULT_MINIMUMS, prof?.minimums),
    minimumsSaved: Boolean(prof),
    aircraft,
  }
}

/** Non-chat jobs from the last six hours, newest first (shown against each flight on /brief). */
export async function getRecentJobs(supabase: Awaited<ReturnType<typeof createServerSupabaseClient>>) {
  const since = new Date(Date.now() - 6 * 3600000).toISOString()
  const { data } = await supabase
    .from('flight_jobs')
    .select('id, kind, status, payload, brief_id, error, created_at')
    .neq('kind', 'chat')
    .gte('created_at', since)
    .order('created_at', { ascending: false })
    .limit(40)
  return data ?? []
}
