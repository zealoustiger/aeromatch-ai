import { haversineNm, resolveAirportCoords } from '@/lib/airports'
import { isMemberPost } from '@/lib/memberPosts'
import { createPublicSupabaseClient } from '@/lib/supabase-public'

/**
 * How many real members have a live "looking for a share" post within
 * `radiusNm` of a point. Demo and team posts never count: this number is shown
 * to plane owners as demand, so it must only include pilots who are looking.
 */
export async function countMemberSeekersNear(lat: number, lng: number, radiusNm = 50): Promise<number> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  if (!url || url === 'https://placeholder.supabase.co') return 0
  try {
    const supabase = await createPublicSupabaseClient()
    const { data } = await supabase
      .from('partnership_seekers')
      .select('poster_id, contact_email, home_airport')
      .eq('status', 'active')
      .not('poster_id', 'is', null)
      .limit(1000)
    const members = (data ?? []).filter((s) => s.home_airport && isMemberPost(s))
    const coords = await resolveAirportCoords(members.map((s) => s.home_airport as string))
    const near = members.filter((s) => {
      const at = coords[String(s.home_airport).trim().toUpperCase()]
      return at && haversineNm(lat, lng, at.lat, at.lng) <= radiusNm
    })
    return new Set(near.map((s) => s.poster_id)).size
  } catch {
    return 0
  }
}
