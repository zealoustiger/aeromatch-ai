/**
 * Counts behind the daily marketplace report: alerts, posts, and whether
 * outreach gets an answer. Pure (no I/O) so it can be unit-tested; the queries
 * live in /api/cron/marketplace-snapshot. Output is counts only: it is written
 * to the runtime log, so no emails, names, ids or message text may enter it.
 */

const DAY_MS = 86_400_000

export interface Windowed {
  last24h: number
  last7d: number
  prior7d: number
  last30d: number
  allTime: number
}

export function windowed(dates: (string | null | undefined)[], nowMs: number): Windowed {
  const w: Windowed = { last24h: 0, last7d: 0, prior7d: 0, last30d: 0, allTime: 0 }
  for (const d of dates) {
    const t = d ? Date.parse(d) : NaN
    if (!Number.isFinite(t)) continue
    const age = nowMs - t
    w.allTime++
    if (age <= DAY_MS) w.last24h++
    if (age <= 7 * DAY_MS) w.last7d++
    else if (age <= 14 * DAY_MS) w.prior7d++
    if (age <= 30 * DAY_MS) w.last30d++
  }
  return w
}

export interface SnapshotThread {
  id: string
  created_at: string
  inquirer_id: string
  owner_id: string
}

export interface SnapshotMessage {
  thread_id: string
  sender_id: string
  created_at: string
}

export interface OutreachSummary {
  /** Conversations opened, including ones where nothing was ever sent. */
  opened: Windowed
  /** Conversations where the inquirer actually wrote. */
  sent: Windowed
  /** …and the listing owner wrote back afterwards: a successful outreach. */
  answered: Windowed
  /** …and the inquirer then wrote again. */
  backAndForth: Windowed
  /** Sent, no owner reply yet. */
  waiting: number
  oldestWaitingDays: number | null
  medianHoursToReply: number | null
}

/**
 * Every window counts by when the outreach started (its first inquirer message,
 * or the thread's creation for `opened`), so answered/sent compare like with like.
 */
export function summarizeOutreach(
  threads: SnapshotThread[],
  messages: SnapshotMessage[],
  nowMs: number
): OutreachSummary {
  const byThread = new Map<string, SnapshotMessage[]>()
  for (const m of messages) {
    const list = byThread.get(m.thread_id)
    if (list) list.push(m)
    else byThread.set(m.thread_id, [m])
  }
  const sent: string[] = []
  const answered: string[] = []
  const backAndForth: string[] = []
  const replyHours: number[] = []
  let waiting = 0
  let oldestWaitingMs: number | null = null

  for (const t of threads) {
    const msgs = (byThread.get(t.id) ?? []).sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))
    const firstAsk = msgs.findIndex((m) => m.sender_id === t.inquirer_id)
    if (firstAsk === -1) continue
    const start = msgs[firstAsk].created_at
    sent.push(start)
    const reply = msgs.findIndex((m, i) => i > firstAsk && m.sender_id === t.owner_id)
    if (reply === -1) {
      waiting++
      oldestWaitingMs = Math.max(oldestWaitingMs ?? 0, nowMs - Date.parse(start))
      continue
    }
    answered.push(start)
    replyHours.push((Date.parse(msgs[reply].created_at) - Date.parse(start)) / 3_600_000)
    if (msgs.some((m, i) => i > reply && m.sender_id === t.inquirer_id)) backAndForth.push(start)
  }

  replyHours.sort((a, b) => a - b)
  const mid = replyHours.length >> 1
  const median = !replyHours.length
    ? null
    : replyHours.length % 2
      ? replyHours[mid]
      : (replyHours[mid - 1] + replyHours[mid]) / 2

  return {
    opened: windowed(threads.map((t) => t.created_at), nowMs),
    sent: windowed(sent, nowMs),
    answered: windowed(answered, nowMs),
    backAndForth: windowed(backAndForth, nowMs),
    waiting,
    oldestWaitingDays: oldestWaitingMs === null ? null : Math.floor(oldestWaitingMs / DAY_MS),
    medianHoursToReply: median === null ? null : Math.round(median * 10) / 10,
  }
}

/** How many rows carry each value of a field. */
export function countBy(values: (string | null | undefined)[]): Record<string, number> {
  const out: Record<string, number> = {}
  for (const v of values) out[v || 'unknown'] = (out[v || 'unknown'] ?? 0) + 1
  return out
}
