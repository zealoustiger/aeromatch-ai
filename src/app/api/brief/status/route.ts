import { NextRequest } from 'next/server'
import { createServerSupabaseClient } from '@/lib/supabase-server'
import { getRecentJobs } from '@/lib/brief/server'

export const dynamic = 'force-dynamic'

/**
 * Poll target for the /brief pages: the signed-in pilot's open jobs, their
 * most recent finished ones, and (with ?brief=<id>) that brief's chat thread.
 * RLS scopes every row to the caller, so there is nothing to authorize here
 * beyond being signed in.
 */
export async function GET(req: NextRequest) {
  const supabase = await createServerSupabaseClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return Response.json({ error: 'unauthorized' }, { status: 401 })
  const briefId = req.nextUrl.searchParams.get('brief')
  const [jobs, chat] = await Promise.all([
    getRecentJobs(supabase),
    briefId && /^[0-9a-f-]{36}$/i.test(briefId)
      ? Promise.all([
          supabase.from('flight_chat_messages').select('id, role, content, created_at').eq('brief_id', briefId).order('created_at'),
          supabase.from('flight_jobs').select('id, status, error, created_at').eq('brief_id', briefId).eq('kind', 'chat').order('created_at', { ascending: false }).limit(1),
        ])
      : null,
  ])
  return Response.json(
    {
      jobs,
      messages: chat?.[0].data ?? [],
      chatJob: chat?.[1].data?.[0] ?? null,
    },
    { headers: { 'cache-control': 'no-store' } }
  )
}
