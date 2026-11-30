#!/usr/bin/env node
// Flight Brief CLI — the bridge between a Claude session (which can reach
// ForeFlight through its connector) and ClubHanger's /brief pages.
//
//   node --experimental-strip-types scripts/flight-brief.mjs <command> [flags]
//
//   sync-aircraft --file <list_aircraft.json>
//       Upsert the aircraft ForeFlight knows about into flight_aircraft.
//       Capability flags already set in ClubHanger (FIKI, oxygen, …) are kept.
//
//   ingest --file <generate_flight_briefing result | markdown> [--tail N123AB]
//       Parse a ForeFlight briefing, add METAR/TAF/advisories from AWC, run the
//       rules against the owner's minimums + that aircraft, save the brief and
//       print the findings as JSON for Claude to rank and explain.
//
//   narrate --id <brief id> --file <analysis.json>
//       Attach Claude's written analysis (headline / why / whatWouldChangeIt /
//       alternatives / rankedIds) to a saved brief.
//
//   awc --from KSQL --to KTRK --alt 9500 [--rules VFR] [--etd ISO] [--tail N123AB]
//       Free-data brief with no ForeFlight (same thing the web form does).
//
// All commands accept --email <owner>. Default: FLIGHT_BRIEF_OWNER_EMAIL, else the
// first ADMIN_EMAILS entry. It must be the account the owner signs in to the site with,
// because briefs are private to the account that owns them.
// Reads .env.local for the Supabase service key. Never prints secrets.

import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import dotenv from 'dotenv'
import { createClient } from '@supabase/supabase-js'
import { buildFromAwc, buildFromForeflight } from '../src/lib/brief/build.ts'
import { evaluateBrief, withDefaults } from '../src/lib/brief/rules.ts'
import { DEFAULT_CAPS, DEFAULT_MINIMUMS } from '../src/lib/brief/types.ts'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
dotenv.config({ path: resolve(root, '.env.local'), quiet: true })

const [command, ...rest] = process.argv.slice(2)
const flag = (name) => {
  const i = rest.indexOf(`--${name}`)
  return i >= 0 ? rest[i + 1] : undefined
}
const fail = (msg) => {
  console.error(`flight-brief: ${msg}`)
  process.exit(1)
}

const url = process.env.NEXT_PUBLIC_SUPABASE_URL
const key = process.env.SUPABASE_SERVICE_ROLE_KEY
if (!url || !key) fail('NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY missing from .env.local')
const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } })
const SITE = (process.env.NEXT_PUBLIC_SITE_URL || 'https://clubhanger.com').replace(/\/$/, '')

async function ownerId() {
  const email = (flag('email') || process.env.FLIGHT_BRIEF_OWNER_EMAIL || (process.env.ADMIN_EMAILS || '').split(',')[0] || '').trim().toLowerCase()
  if (!email) fail('no --email given, and neither FLIGHT_BRIEF_OWNER_EMAIL nor ADMIN_EMAILS is set')
  for (let page = 1; page <= 20; page++) {
    const { data, error } = await db.auth.admin.listUsers({ page, perPage: 200 })
    if (error) fail(`could not list users: ${error.message}`)
    const hit = data.users.find((u) => u.email?.toLowerCase() === email)
    if (hit) return hit.id
    if (data.users.length < 200) break
  }
  fail(`no ClubHanger account for ${email} — sign in on the site once first`)
}

async function context(userId, tail) {
  const [{ data: prof }, { data: fleet }] = await Promise.all([
    db.from('flight_pilot_profiles').select('minimums').eq('user_id', userId).maybeSingle(),
    db.from('flight_aircraft').select('*').eq('user_id', userId),
  ])
  const want = tail?.trim().toUpperCase()
  const aircraft = (want && fleet?.find((a) => a.tail.toUpperCase() === want)) || (!want && fleet?.find((a) => a.is_default)) || null
  return {
    mins: withDefaults(DEFAULT_MINIMUMS, prof?.minimums),
    caps: withDefaults(DEFAULT_CAPS, aircraft?.caps),
    aircraft,
    minimumsSaved: Boolean(prof),
    tailUnknown: Boolean(want && !aircraft),
  }
}

async function save(userId, data, aircraft) {
  const { data: row, error } = await db
    .from('flight_briefs')
    .insert({
      user_id: userId,
      source: data.source,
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
  if (error) fail(`could not save the brief: ${error.message}`)
  return row.id
}

function report(id, data, ctx) {
  const { verdict, findings } = evaluateBrief(data, ctx.mins, ctx.caps)
  const notes = []
  if (!ctx.minimumsSaved) notes.push('No personal minimums saved yet: defaults were used. Set them at /brief/settings.')
  if (ctx.tailUnknown) notes.push('That tail number is not in the ClubHanger aircraft list: generic capabilities were used. Run sync-aircraft.')
  console.log(
    JSON.stringify(
      {
        id,
        url: `${SITE}/brief/${id}`,
        localUrl: `http://localhost:3000/brief/${id}`,
        verdict,
        flight: {
          from: data.dep,
          to: data.dest,
          rules: data.rules,
          cruiseAltFt: data.cruiseAltFt,
          etd: new Date(data.etdMs).toISOString(),
          eta: new Date(data.etaMs).toISOString(),
          distanceNm: data.distanceNm,
          aircraft: ctx.aircraft ? `${ctx.aircraft.tail} ${ctx.aircraft.label ?? ''}`.trim() : data.aircraftLabel,
        },
        minimums: ctx.mins,
        aircraftCaps: ctx.caps,
        notes,
        findings: findings.map((f) => ({
          id: f.id,
          severity: f.severity,
          score: f.score,
          category: f.category,
          title: f.title,
          detail: f.detail,
          where: f.where,
          limit: f.limit,
          evidence: f.evidence.map((e) => ({ label: e.label, raw: e.raw.slice(0, 700) })),
        })),
      },
      null,
      2
    )
  )
}

const readInput = () => {
  const file = flag('file')
  if (!file) fail('--file is required')
  return readFileSync(resolve(process.cwd(), file), 'utf8')
}

if (command === 'ingest') {
  const text = readInput()
  let markdown = text
  let tail = flag('tail')
  try {
    const parsed = JSON.parse(text)
    // The connector result is { briefing_markdown, aircraft, … }; some hosts wrap it in a content array.
    const obj = Array.isArray(parsed) ? JSON.parse(parsed.find((p) => p.type === 'text')?.text ?? '{}') : parsed
    if (typeof obj.briefing_markdown === 'string') markdown = obj.briefing_markdown
    tail = tail || obj.aircraft?.aircraft_tail_number
  } catch {
    /* plain markdown */
  }
  if (!/Flight Briefing/i.test(markdown)) fail('that file does not look like a ForeFlight briefing')
  const userId = await ownerId()
  const ctx = await context(userId, tail)
  const data = await buildFromForeflight(markdown)
  if (ctx.aircraft) data.aircraftLabel = `${ctx.aircraft.tail}${ctx.aircraft.label ? ` · ${ctx.aircraft.label}` : ''}`
  report(await save(userId, data, ctx.aircraft), data, ctx)
} else if (command === 'awc') {
  const from = flag('from')
  const to = flag('to')
  if (!from || !to) fail('--from and --to are required')
  const userId = await ownerId()
  const ctx = await context(userId, flag('tail'))
  const data = await buildFromAwc({
    dep: from,
    dest: to,
    rules: flag('rules') === 'IFR' ? 'IFR' : 'VFR',
    cruiseAltFt: Number(flag('alt') || 6500),
    etdMs: flag('etd') ? Date.parse(flag('etd')) : Date.now() + 3600000,
    caps: ctx.caps,
    aircraftLabel: ctx.aircraft ? `${ctx.aircraft.tail}${ctx.aircraft.label ? ` · ${ctx.aircraft.label}` : ''}` : null,
  })
  report(await save(userId, data, ctx.aircraft), data, ctx)
} else if (command === 'narrate') {
  const id = flag('id')
  if (!id) fail('--id is required')
  const a = JSON.parse(readInput())
  for (const k of ['headline', 'why', 'whatWouldChangeIt']) if (typeof a[k] !== 'string' || !a[k].trim()) fail(`analysis.${k} must be a non-empty string`)
  const analysis = {
    headline: a.headline.trim(),
    why: a.why.trim(),
    whatWouldChangeIt: a.whatWouldChangeIt.trim(),
    alternatives: Array.isArray(a.alternatives) ? a.alternatives.filter((x) => typeof x === 'string').slice(0, 5) : [],
    rankedIds: Array.isArray(a.rankedIds) ? a.rankedIds.filter((x) => typeof x === 'string') : [],
    model: typeof a.model === 'string' ? a.model : 'claude',
    generatedMs: Date.now(),
  }
  const { data: row, error } = await db.from('flight_briefs').update({ analysis }).eq('id', id).select('id').maybeSingle()
  if (error || !row) fail(`could not update brief ${id}: ${error?.message ?? 'not found'}`)
  console.log(JSON.stringify({ ok: true, id, url: `${SITE}/brief/${id}` }))
} else if (command === 'sync-aircraft') {
  const list = JSON.parse(readInput())
  const userId = await ownerId()
  const { data: existing } = await db.from('flight_aircraft').select('*').eq('user_id', userId)
  const out = []
  for (const a of list.aircraft ?? []) {
    const tail = String(a.aircraft_tail_number ?? '').toUpperCase()
    if (!tail) continue
    const prev = existing?.find((e) => e.tail.toUpperCase() === tail)
    // ForeFlight facts overwrite; pilot-entered capability flags survive.
    const caps = {
      ...withDefaults(DEFAULT_CAPS, prev?.caps),
      type: a.model_code ?? a.type?.type_designator ?? prev?.caps?.type ?? '',
      serviceCeilingFt: a.maximum_ceiling_ft ?? prev?.caps?.serviceCeilingFt ?? null,
      minRunwayFt: a.minimum_runway_length_ft ?? prev?.caps?.minRunwayFt ?? null,
    }
    const row = {
      user_id: userId,
      tail,
      label: [a.type?.manufacturer, a.type?.model].filter(Boolean).join(' ').replace(/ Aircraft/, '') || prev?.label || null,
      caps,
      foreflight_aircraft_id: a.aircraft_id ?? null,
      is_default: Boolean(a.is_primary),
      updated_at: new Date().toISOString(),
    }
    const { error } = await db.from('flight_aircraft').upsert(row, { onConflict: 'user_id,tail' })
    if (error) fail(`could not save ${tail}: ${error.message}`)
    out.push({ tail, label: row.label, isDefault: row.is_default, caps })
  }
  console.log(JSON.stringify({ ok: true, aircraft: out }, null, 2))
} else {
  fail('usage: flight-brief.mjs <sync-aircraft|ingest|narrate|awc> [flags] — see the header of this file')
}
