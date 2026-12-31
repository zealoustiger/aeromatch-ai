import { NextRequest } from 'next/server'
import { getAdminEmail, isListedAdmin } from '@/lib/admin-auth'
import { getSentEmailHtml } from '@/lib/resendLog'

export const dynamic = 'force-dynamic'

/** The exact message that went out, for the sent history on /admin/emails. */
export async function GET(req: NextRequest) {
  if (!isListedAdmin(await getAdminEmail())) return new Response('Not found', { status: 404 })
  const id = req.nextUrl.searchParams.get('id')
  const html = id ? await getSentEmailHtml(id) : null
  if (!html) return new Response('Not found', { status: 404 })
  return new Response(html, {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'private, no-store',
      // A sent email can quote what a stranger wrote, so nothing in it may run.
      'content-security-policy': "sandbox allow-popups; default-src 'none'; img-src https: data:; style-src 'unsafe-inline'",
      'x-robots-tag': 'noindex',
    },
  })
}
