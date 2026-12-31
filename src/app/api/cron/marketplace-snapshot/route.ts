import { NextRequest } from 'next/server'
import type { SupabaseClient } from '@supabase/supabase-js'
import { createAdminClient } from '@/lib/supabase-admin'
import { CAPTURE_SELFCHECK_EMAIL } from '@/lib/alertCaptureSelfCheck'
import { isSeedProfile } from '@/lib/seedProfiles'
import { countBy, summarizeOutreach, windowed, type SnapshotMessage, type SnapshotThread } from '@/lib/marketplaceSnapshot'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const PAGE = 1000

type Row = Record<string, unknown>
const str = (v: unknown) => (typeof v === 'string' ? v : null)

/** Every row of a query, paged past PostgREST's 1,000-row default. Throws on error. */
async function readAll<T = Row>(admin: SupabaseClient, table: string, columns: string, onlyPosted = false): Promise<T[]> {
  const rows: T[] = []
  for (let from = 0; ; from += PAGE) {
    let q = admin.from(table).select(columns)
    if (onlyPosted) q = q.not('poster_id', 'is', null)
    const { data, error } = await q.order('id').range(from, from + PAGE - 1)
    if (error) throw new Error(`${table}: ${error.message}`)
    rows.push(...((data ?? []) as T[]))
    if (!data || data.length < PAGE) return rows
  }
}

/** The team's own account ids, so our testing is not reported as members' activity. */
async function teamIds(admin: SupabaseClient): Promise<Set<string>> {
  const emails = new Set(
    (process.env.ADMIN_EMAILS ?? '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean)
  )
  const ids = new Set<string>()
  for (let page = 1; emails.size > 0; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: PAGE })
    if (error) throw new Error(`users: ${error.message}`)
    for (const u of data.users) if (u.email && emails.has(u.email.toLowerCase())) ids.add(u.id)
    if (data.users.length < PAGE) break
  }
  return ids
}

/**
 * Daily marketplace counts (alerts, posts, outreach and replies) written as one
 * `marketplace-snapshot {json}` line to the runtime log, where the daily report
 * reads it. The route is reachable without a secret when CRON_SECRET is unset,
 * so the numbers go to the log only and the response says nothing but ok.
 * Reads only; a section that fails is logged as an error, never as zero.
 */
export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET
  if (secret && req.headers.get('authorization') !== `Bearer ${secret}`) return new Response('Unauthorized', { status: 401 })

  const admin = createAdminClient()
  const now = Date.now()
  const out: Record<string, unknown> = {}
  const section = async (name: string, read: () => Promise<unknown>) => {
    try {
      out[name] = await read()
    } catch (err) {
      out[name] = { error: err instanceof Error ? err.message : 'failed' }
    }
  }

  let team = new Set<string>()
  await section('team', async () => {
    team = await teamIds(admin)
    return { accounts: team.size, configured: Boolean(process.env.ADMIN_EMAILS) }
  })
  const isTeam = (id: unknown) => typeof id === 'string' && team.has(id)

  // Seed listings are ours: outreach to them is real, but the owner is us.
  const seedIds = new Set<string>()

  await section('alerts', async () => {
    // '*' because several alert columns may not be migrated in every database.
    const teamEmails = new Set((process.env.ADMIN_EMAILS ?? '').split(',').map((e) => e.trim().toLowerCase()))
    const rows = (await readAll(admin, 'alerts', '*')).filter((r) => {
      const email = (str(r.email) ?? '').toLowerCase()
      return email !== CAPTURE_SELFCHECK_EMAIL.toLowerCase() && !teamEmails.has(email)
    })
    const live = rows.filter((r) => r.status === 'active' || r.status === 'confirmed')
    return {
      created: windowed(rows.map((r) => str(r.created_at)), now),
      confirmed: windowed(rows.map((r) => str(r.confirmed_at)), now),
      byStatus: countBy(rows.map((r) => str(r.status))),
      liveSubscribers: new Set(live.map((r) => str(r.email)?.toLowerCase())).size,
      liveKind: countBy(live.map((r) => (str(r.source_path) ?? '').split(/[/?]/)[1] || 'all')),
    }
  })

  await section('posts', async () => {
    const [partnerships, seekers, aircraft] = await Promise.all([
      readAll(admin, 'partnerships', 'id, created_at, status, poster_id, contact_email, source_url'),
      readAll(admin, 'partnership_seekers', 'id, created_at, status, poster_id, contact_email'),
      readAll(admin, 'aircraft_for_sale', 'id, created_at, status, poster_id', true),
    ])
    const describe = (rows: Row[]) => {
      const mine = rows.filter((r) => {
        const seed = isSeedProfile({ source_url: str(r.source_url), contact_email: str(r.contact_email) } as Parameters<typeof isSeedProfile>[0])
        if (seed) seedIds.add(String(r.id))
        return r.poster_id && !seed && !isTeam(r.poster_id)
      })
      return { byMembers: windowed(mine.map((r) => str(r.created_at)), now), status: countBy(mine.map((r) => str(r.status))) }
    }
    return { partnerships: describe(partnerships), seekers: describe(seekers), aircraft: describe(aircraft) }
  })

  await section('outreach', async () => {
    const [threads, messages] = await Promise.all([
      readAll<SnapshotThread & Row>(admin, 'threads', '*'),
      // Never the message body: this only needs who wrote and when.
      readAll<SnapshotMessage>(admin, 'messages', 'id, thread_id, sender_id, created_at'),
    ])
    const real = threads.filter((t) => !isTeam(t.inquirer_id))
    const toUs = real.filter((t) => isTeam(t.owner_id) || seedIds.has(String(t.partnership_id)) || seedIds.has(String(t.seeker_id)))
    const toMembers = real.filter((t) => !toUs.includes(t))
    return {
      toMembers: summarizeOutreach(toMembers, messages, now),
      toSeedOrTeamListings: summarizeOutreach(toUs, messages, now),
      fromTeam: threads.length - real.length,
    }
  })

  console.log(`marketplace-snapshot ${JSON.stringify(out)}`)
  return Response.json({ ok: true })
}
