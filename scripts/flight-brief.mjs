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
//   material --id <brief id>
//       Print everything Claude needs to judge the flight: the full brief
//       (stations, grids, advisories, PIREPs, NOTAMs) and the limit checks.
//
//   ingest … --plan <ForeFlight flight_plan_id>
//       Tie the brief to that saved flight. A flight has one brief: ingesting
//       again refreshes it in place. (--job does this on its own.)
//
//   narrate --id <brief id> --file <analysis.json>
//       Save Claude's assessment: the risk list (which sets the verdict), the
//       options under each risk and the summary. Rejected if a failed limit
//       check is neither covered by a risk nor set aside with a reason.
//
//   awc --from KSQL --to KTRK --alt 9500 [--rules VFR] [--etd ISO] [--tail N123AB]
//       Free-data brief with no ForeFlight (same thing the web form does).
//
//   sync-flights --file <list_flights.json> [--job <id>]
//       Cache the pilot's saved ForeFlight flights so /brief can list them.
//
//   jobs                       List work queued from the website (oldest first).
//   job-start --id <id>        Claim a queued job (fails if someone else has it).
//   job-fail --id <id> --error "<why>"
//   ingest … --job <id>        (same as ingest) and mark that job done.
//   scan --id <brief id> [--hours 24]
//       Re-score a saved brief at each later departure hour (surface forecasts
//       shift with time; the icing/turbulence grids do not). Use it before
//       telling the pilot when a no-go clears.
//   chat-context --job <id>    Print the brief context + conversation for a chat job.
//   chat-reply --job <id> --file <answer.txt>   Post the answer and finish the job.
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
import { scanDepartures } from '../src/lib/brief/scan.ts'
import { parseAssessment, parseSummary, unaccounted } from '../src/lib/brief/assess.ts'
import { DEFAULT_CAPS, DEFAULT_MINIMUMS } from '../src/lib/brief/types.ts'
import { buildChatContext, CHAT_INSTRUCTIONS } from '../src/lib/brief/chatContext.ts'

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

/**
 * A saved ForeFlight flight plan has exactly one brief. Analysing the plan
 * again refreshes that brief in place (same id, so its link and chat survive)
 * and clears the old assessment, which no longer matches the weather.
 */
async function save(userId, data, aircraft, planId = null) {
  const cols = {
    user_id: userId,
    source: data.source,
    dep: data.dep,
    dest: data.dest,
    rules: data.rules,
    cruise_alt_ft: data.cruiseAltFt,
    etd: new Date(data.etdMs).toISOString(),
    aircraft_id: aircraft?.id ?? null,
    data,
  }
  if (planId) {
    const { data: existing } = await db.from('flight_briefs').select('id').eq('plan_id', planId).maybeSingle()
    if (existing) {
      const { error } = await db.from('flight_briefs').update({ ...cols, analysis: null, created_at: new Date().toISOString() }).eq('id', existing.id)
      if (error) fail(`could not refresh the brief: ${error.message}`)
      return existing.id
    }
  }
  const { data: row, error } = await db.from('flight_briefs').insert({ ...cols, plan_id: planId }).select('id').single()
  if (error) fail(`could not save the brief: ${error.message}`)
  return row.id
}

/** The saved plan a brief belongs to: from the queued job, or from --plan <ForeFlight flight_plan_id>. */
async function planFor(userId) {
  let ffId = flag('plan') || null
  const jobId = flag('job')
  if (jobId) {
    const { data: job } = await db.from('flight_jobs').select('payload').eq('id', jobId).maybeSingle()
    if (job?.payload?.plan_id) return job.payload.plan_id
    ffId = ffId || job?.payload?.foreflight_plan_id || null
  }
  if (!ffId) return null
  const { data: plan } = await db.from('flight_plans').select('id').eq('user_id', userId).eq('foreflight_plan_id', ffId).maybeSingle()
  return plan?.id ?? null
}

async function loadBrief(id) {
  const { data: b } = await db.from('flight_briefs').select('data, user_id, aircraft_id').eq('id', id).maybeSingle()
  if (!b) fail(`brief ${id} not found`)
  const [{ data: prof }, { data: ac }] = await Promise.all([
    db.from('flight_pilot_profiles').select('minimums').eq('user_id', b.user_id).maybeSingle(),
    b.aircraft_id ? db.from('flight_aircraft').select('caps').eq('id', b.aircraft_id).maybeSingle() : Promise.resolve({ data: null }),
  ])
  return { data: b.data, mins: withDefaults(DEFAULT_MINIMUMS, prof?.minimums), caps: withDefaults(DEFAULT_CAPS, ac?.caps) }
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

async function finishJob(jobId, patch) {
  if (!jobId) return
  const { error } = await db.from('flight_jobs').update({ status: 'done', finished_at: new Date().toISOString(), ...patch }).eq('id', jobId)
  if (error) fail(`could not finish job ${jobId}: ${error.message}`)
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
  const briefId = await save(userId, data, ctx.aircraft, await planFor(userId))
  await finishJob(flag('job'), { brief_id: briefId })
  report(briefId, data, ctx)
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
} else if (command === 'material') {
  // Everything Claude needs to judge the flight: the full brief context plus the automatic limit checks.
  const id = flag('id')
  if (!id) fail('--id is required')
  const b = await loadBrief(id)
  console.log(buildChatContext(b.data, b.mins, b.caps, null, false))
} else if (command === 'narrate') {
  const id = flag('id')
  if (!id) fail('--id is required')
  const a = JSON.parse(readInput())
  if (typeof a.headline !== 'string' || !a.headline.trim()) fail('analysis.headline must be a non-empty string')
  if (!Array.isArray(a.summary) || !a.summary.length) fail('analysis.summary must be a list of { text, view, change } bullets')
  let assessment
  try {
    assessment = parseAssessment(a)
  } catch (e) {
    fail(e.message)
  }
  const summary = parseSummary(a.summary, assessment.risks.map((r) => r.id))
  if (!summary) fail('analysis.summary has no usable bullets')
  // Claude decides the risks, but may not silently skip a failed limit check.
  const b = await loadBrief(id)
  const checks = evaluateBrief(b.data, b.mins, b.caps).findings
  const known = new Set(checks.map((c) => c.id))
  const unknown = [...assessment.risks.flatMap((r) => r.checks), ...assessment.setAside.map((x) => x.id)].filter((c) => !known.has(c))
  if (unknown.length) fail(`these are not limit check ids for this brief: ${[...new Set(unknown)].join(', ')}. Valid ids: ${[...known].join(', ') || '(none)'}`)
  const missed = unaccounted(assessment, checks)
  if (missed.length) {
    fail(
      `every failed limit check must be listed in a risk's "checks" or in "setAside" with a reason. Not accounted for: ${missed.map((c) => `${c.id} [${c.severity}] ${c.title}`).join('; ')}`
    )
  }
  const analysis = {
    headline: a.headline.trim(),
    summary,
    // Kept in the old shape too, for the chat context and older readers.
    why: summary.map((x) => x.text).join('\n'),
    whatWouldChangeIt: summary.map((x) => x.change).filter(Boolean).join('\n'),
    alternatives: Array.isArray(a.alternatives) ? a.alternatives.filter((x) => typeof x === 'string').slice(0, 5) : [],
    risks: assessment.risks,
    setAside: assessment.setAside,
    rankedIds: [],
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
} else if (command === 'sync-flights') {
  const list = JSON.parse(readInput())
  const userId = await ownerId()
  const rows = (list.flight_plans ?? [])
    .filter((f) => f.flight_plan_id && f.from && f.to)
    .map((f) => ({
      user_id: userId,
      foreflight_plan_id: f.flight_plan_id,
      dep: String(f.from).toUpperCase(),
      dest: String(f.to).toUpperCase(),
      route: f.route || null,
      rules: f.flight_rules === 'IFR' ? 'IFR' : 'VFR',
      cruise_alt_ft: f.cruise_altitude_ft ?? null,
      etd: f.departure_time?.instant_utc ?? null,
      ete_seconds: f.flight_time_seconds ?? null,
      tail: f.aircraft?.aircraft_tail_number ?? null,
      foreflight_aircraft_id: f.aircraft?.aircraft_id ?? null,
      synced_at: new Date().toISOString(),
    }))
  if (rows.length) {
    const { error } = await db.from('flight_plans').upsert(rows, { onConflict: 'user_id,foreflight_plan_id' })
    if (error) fail(`could not save flights: ${error.message}`)
  }
  await finishJob(flag('job'), {})
  console.log(JSON.stringify({ ok: true, saved: rows.length, hasMore: Boolean(list.has_more), totalInForeFlight: list.total_entries ?? null }))
} else if (command === 'jobs') {
  const userId = await ownerId()
  const { data, error } = await db.from('flight_jobs').select('id, kind, payload, status, brief_id, created_at').eq('user_id', userId).eq('status', 'queued').order('created_at')
  if (error) fail(error.message)
  console.log(JSON.stringify({ queued: data }, null, 2))
} else if (command === 'job-start') {
  const id = flag('id')
  if (!id) fail('--id is required')
  const { data, error } = await db.from('flight_jobs').update({ status: 'running', started_at: new Date().toISOString() }).eq('id', id).eq('status', 'queued').select('id, kind, payload, brief_id').maybeSingle()
  if (error) fail(error.message)
  if (!data) fail(`job ${id} is not queued (already claimed, finished, or missing)`)
  console.log(JSON.stringify(data, null, 2))
} else if (command === 'job-fail') {
  const id = flag('id')
  if (!id) fail('--id is required')
  const { error } = await db.from('flight_jobs').update({ status: 'error', error: String(flag('error') || 'failed').slice(0, 500), finished_at: new Date().toISOString() }).eq('id', id)
  if (error) fail(error.message)
  console.log(JSON.stringify({ ok: true, id }))
} else if (command === 'scan') {
  const id = flag('id')
  if (!id) fail('--id is required')
  const { data: b } = await db.from('flight_briefs').select('data, user_id, aircraft_id').eq('id', id).maybeSingle()
  if (!b) fail(`brief ${id} not found`)
  const [{ data: prof }, { data: ac }] = await Promise.all([
    db.from('flight_pilot_profiles').select('minimums').eq('user_id', b.user_id).maybeSingle(),
    b.aircraft_id ? db.from('flight_aircraft').select('caps').eq('id', b.aircraft_id).maybeSingle() : Promise.resolve({ data: null }),
  ])
  const mins = withDefaults(DEFAULT_MINIMUMS, prof?.minimums)
  const caps = withDefaults(DEFAULT_CAPS, ac?.caps)
  const hours = Math.min(48, Number(flag('hours') || 24))
  const rows = scanDepartures(b.data, mins, caps, hours).map(({ etdMs, evaluation: e }) => ({
    etd: new Date(etdMs).toISOString(),
    verdict: e.verdict,
    nogo: e.findings.filter((f) => f.severity === 'nogo').map((f) => `${f.id}${f.limit ? ` (${f.limit.actual})` : ''}`),
    caution: e.findings.filter((f) => f.severity === 'caution').map((f) => f.id),
  }))
  console.log(
    JSON.stringify(
      { note: 'Only surface forecasts (TAFs) move with time here. Icing, turbulence, winds aloft, advisories, PIREPs, NOTAMs and TFRs are as of the original brief; beyond a few hours, re-brief.', rows },
      null,
      2
    )
  )
} else if (command === 'chat-context') {
  const id = flag('job')
  if (!id) fail('--job is required')
  const { data: job } = await db.from('flight_jobs').select('id, user_id, brief_id, payload').eq('id', id).maybeSingle()
  if (!job?.brief_id) fail(`chat job ${id} not found`)
  const [{ data: brief }, { data: msgs }, { data: prof }] = await Promise.all([
    db.from('flight_briefs').select('data, analysis, aircraft_id').eq('id', job.brief_id).maybeSingle(),
    db.from('flight_chat_messages').select('role, content, created_at').eq('brief_id', job.brief_id).order('created_at'),
    db.from('flight_pilot_profiles').select('minimums').eq('user_id', job.user_id).maybeSingle(),
  ])
  if (!brief) fail('brief not found')
  const { data: ac } = brief.aircraft_id ? await db.from('flight_aircraft').select('caps').eq('id', brief.aircraft_id).maybeSingle() : { data: null }
  console.log(
    [
      CHAT_INSTRUCTIONS,
      '',
      '===== BRIEF CONTEXT =====',
      buildChatContext(brief.data, withDefaults(DEFAULT_MINIMUMS, prof?.minimums), withDefaults(DEFAULT_CAPS, ac?.caps), brief.analysis),
      '',
      '===== CONVERSATION (answer the last PILOT message) =====',
      ...(msgs ?? []).map((m) => `${m.role === 'user' ? 'PILOT' : 'CLAUDE'}: ${m.content}`),
    ].join('\n')
  )
} else if (command === 'chat-reply') {
  const id = flag('job')
  if (!id) fail('--job is required')
  const content = readInput().trim()
  if (!content) fail('the answer file is empty')
  const { data: job } = await db.from('flight_jobs').select('id, user_id, brief_id').eq('id', id).maybeSingle()
  if (!job?.brief_id) fail(`chat job ${id} not found`)
  const { error } = await db.from('flight_chat_messages').insert({ brief_id: job.brief_id, user_id: job.user_id, role: 'assistant', content: content.slice(0, 8000), job_id: id })
  if (error) fail(error.message)
  await finishJob(id, {})
  console.log(JSON.stringify({ ok: true, id }))
} else {
  fail('usage: flight-brief.mjs <sync-aircraft|sync-flights|ingest|material|narrate|awc|scan|jobs|job-start|job-fail|chat-context|chat-reply> [flags] — see the header of this file')
}
