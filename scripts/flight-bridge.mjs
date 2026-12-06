#!/usr/bin/env node
// Flight Brief bridge — lets the website hand work to Claude.
//
// ClubHanger cannot call ForeFlight: its connector only exists inside a Claude
// session signed in to the owner's account. So /brief queues jobs (analyze a
// saved flight, refresh the flight list, answer a chat question) and this
// process, running on the owner's machine, hands each one to headless Claude
// Code (`claude -p`), which uses the owner's Claude subscription and the
// flight-brief skill to do the work and write the result back.
//
//   node scripts/flight-bridge.mjs            run until stopped (Ctrl-C)
//   node scripts/flight-bridge.mjs --once     process what is queued, then exit
//   node scripts/flight-bridge.mjs --check    verify Claude is logged in and can see ForeFlight
//
// Requirements: the `claude` CLI logged in (`claude` then `/login`) with the
// ForeFlight connector enabled for that account. Run --check first.
//
// Env (optional, .env.local):
//   FLIGHT_BRIDGE_MODEL          model alias for jobs (default: sonnet)
//   FLIGHT_BRIDGE_ALLOWED_TOOLS  comma list passed to --allowedTools
//   FLIGHT_BRIDGE_POLL_MS        idle poll interval (default 4000)

import { spawn } from 'node:child_process'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import dotenv from 'dotenv'
import { createClient } from '@supabase/supabase-js'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
dotenv.config({ path: resolve(root, '.env.local'), quiet: true })

const args = process.argv.slice(2)
const MODEL = process.env.FLIGHT_BRIDGE_MODEL || 'sonnet'
const POLL_MS = Number(process.env.FLIGHT_BRIDGE_POLL_MS || 4000)
// Claude needs: the repo script (Bash), scratch files (Read/Write), deferred-tool
// lookup, and the ForeFlight connector's tools. Connector tool names carry a
// per-install server id, so the default allows any MCP tool whose server name
// contains "foreflight"; override the list if --check shows a different name.
const ALLOWED = (process.env.FLIGHT_BRIDGE_ALLOWED_TOOLS || 'Bash(node:*),Read,Write,ToolSearch,Skill,mcp__claude_ai_ForeFlight')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean)

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a)

function claude(prompt, { timeoutMs = 8 * 60000, extraTools = [] } = {}) {
  return new Promise((done) => {
    const child = spawn('claude', ['-p', prompt, '--model', MODEL, '--allowedTools', [...ALLOWED, ...extraTools].join(',')], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    let err = ''
    const timer = setTimeout(() => child.kill('SIGTERM'), timeoutMs)
    child.stdout.on('data', (d) => (out += d))
    child.stderr.on('data', (d) => (err += d))
    child.on('error', (e) => {
      clearTimeout(timer)
      done({ code: 127, out, err: String(e.message) })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      done({ code: code ?? 1, out, err })
    })
  })
}

if (args.includes('--check')) {
  log('asking headless Claude which ForeFlight tools it can see…')
  const r = await claude(
    'List the exact names of every tool you have whose description mentions ForeFlight, flight plans or flight briefings. If you have a ToolSearch tool, search "flight briefing" and "flight plans" first. Reply with ONLY a JSON array of names, or [] if there are none.',
    { timeoutMs: 120000 }
  )
  const text = (r.out || r.err).trim()
  if (r.code !== 0) {
    console.error(`\nClaude did not run (exit ${r.code}): ${text.slice(0, 400)}\n\nFix: run \`claude\` in a terminal and use /login, then try --check again.`)
    process.exit(1)
  }
  const names = (() => {
    try {
      return JSON.parse(text.slice(text.indexOf('['), text.lastIndexOf(']') + 1))
    } catch {
      return null
    }
  })()
  if (!names?.length) {
    console.error(`\nClaude is logged in but sees no ForeFlight tools.\nReply was: ${text.slice(0, 300)}\n\nFix: enable the ForeFlight connector for this Claude account (claude.ai → Settings → Connectors), then try --check again.`)
    process.exit(1)
  }
  const servers = [...new Set(names.map((n) => String(n).split('__').slice(0, 2).join('__')))]
  console.log(`\nOK. ForeFlight tools visible: ${names.length}\nServer prefix(es): ${servers.join(', ')}`)
  if (!servers.some((s) => ALLOWED.includes(s))) {
    console.log(`\nAdd this line to .env.local so jobs are allowed to call them:\nFLIGHT_BRIDGE_ALLOWED_TOOLS=Bash(node:*),Read,Write,ToolSearch,Skill,${servers.join(',')}`)
  }
  process.exit(0)
}

const url = process.env.NEXT_PUBLIC_SUPABASE_URL
const key = process.env.SUPABASE_SERVICE_ROLE_KEY
if (!url || !key) {
  console.error('flight-bridge: Supabase URL / service key missing from .env.local')
  process.exit(1)
}
const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } })

async function ownerId() {
  const email = (process.env.FLIGHT_BRIEF_OWNER_EMAIL || (process.env.ADMIN_EMAILS || '').split(',')[0] || '').trim().toLowerCase()
  for (let page = 1; page <= 20; page++) {
    const { data, error } = await db.auth.admin.listUsers({ page, perPage: 200 })
    if (error) throw new Error(error.message)
    const hit = data.users.find((u) => u.email?.toLowerCase() === email)
    if (hit) return hit.id
    if (data.users.length < 200) break
  }
  throw new Error(`no ClubHanger account for ${email}`)
}

// Only the owner's jobs: the ForeFlight account behind this Claude login is theirs.
const owner = await ownerId()

async function runJob(job) {
  log(`job ${job.id.slice(0, 8)} ${job.kind} → Claude`)
  const r = await claude(`Use the flight-brief skill in queue mode to process exactly one job: ${job.id} (kind: ${job.kind}). Follow the skill's "Queue mode" section. Finish by printing DONE or FAILED: <reason>.`)
  const { data: after } = await db.from('flight_jobs').select('status').eq('id', job.id).maybeSingle()
  if (after?.status === 'done' || after?.status === 'error') {
    log(`job ${job.id.slice(0, 8)} ${after.status}`)
    return
  }
  // Claude exited without closing the job: record why so the page stops waiting.
  const why = r.code === 0 ? `Claude finished without completing the job: ${r.out.trim().slice(-200)}` : `Claude exited ${r.code}: ${(r.err || r.out).trim().slice(-200)}`
  await db.from('flight_jobs').update({ status: 'error', error: why.slice(0, 500), finished_at: new Date().toISOString() }).eq('id', job.id)
  log(`job ${job.id.slice(0, 8)} error — ${why}`)
}

log(`bridge up (model ${MODEL}). Waiting for jobs from /brief…`)
for (;;) {
  const { data: jobs, error } = await db.from('flight_jobs').select('id, kind, created_at').eq('user_id', owner).eq('status', 'queued').order('created_at').limit(5)
  if (error) log('poll error:', error.message)
  // Chat first: someone is sitting at the page waiting for it.
  const ordered = (jobs ?? []).sort((a, b) => Number(b.kind === 'chat') - Number(a.kind === 'chat'))
  for (const job of ordered) await runJob(job)
  if (args.includes('--once') && !ordered.length) break
  if (!ordered.length) await new Promise((r) => setTimeout(r, POLL_MS))
}
