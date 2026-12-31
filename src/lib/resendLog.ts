// What Resend says we actually sent. Server-only: these are people's addresses.
const RESEND_API = 'https://api.resend.com/emails'
/** Copies an admin sent to themselves from the admin pages. */
const TEST_SUBJECT = /^\[(Preview|Test)\]/

export type SentEmail = { id: string; to: string[]; subject: string; status: string; at: string | null; test: boolean }

/** The Resend account also sends for other projects, so keep to our sender. */
function isOurs(from: unknown): boolean {
  const domain = (process.env.ALERTS_FROM_EMAIL || 'alerts@clubhanger.com').match(/@([\w.-]+)/)?.[1] ?? 'clubhanger.com'
  return String(from ?? '').toLowerCase().includes(`@${domain.toLowerCase()}`)
}

/** Resend writes "2026-08-08 18:47:40.030000+00", which Date can't read. */
export function resendDate(v: unknown): string | null {
  const d = new Date(String(v ?? '').replace(' ', 'T').replace(/(\.\d{3})\d+/, '$1').replace(/\+00(:00)?$/, 'Z'))
  return Number.isNaN(d.getTime()) ? null : d.toISOString()
}

async function get(path: string): Promise<Record<string, unknown> | null> {
  const key = process.env.RESEND_API_KEY
  if (!key) return null
  try {
    const res = await fetch(RESEND_API + path, { headers: { Authorization: `Bearer ${key}` }, cache: 'no-store' })
    if (!res.ok) {
      console.error('[resendLog] Resend answered', res.status)
      return null
    }
    return await res.json()
  } catch (err) {
    console.error('[resendLog] request failed:', err)
    return null
  }
}

/** Newest first, or null when Resend can't be read. */
export async function listSentEmails(): Promise<SentEmail[] | null> {
  const json = await get('?limit=100')
  if (!json) return null
  return ((json.data ?? []) as Record<string, unknown>[])
    .filter((r) => isOurs(r.from))
    .map((r) => {
      const subject = String(r.subject ?? '(no subject)')
      return {
        id: String(r.id),
        to: [r.to ?? []].flat().map(String),
        subject,
        status: String(r.last_event ?? 'sent').replace(/_/g, ' '),
        at: resendDate(r.created_at),
        test: TEST_SUBJECT.test(subject),
      }
    })
}

export async function getSentEmailHtml(id: string): Promise<string | null> {
  const r = await get(`/${encodeURIComponent(id)}`)
  if (!r || !isOurs(r.from)) return null
  if (r.html) return String(r.html)
  return `<!doctype html><meta charset="utf-8"><pre style="white-space:pre-wrap">${String(r.text ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')}</pre>`
}
