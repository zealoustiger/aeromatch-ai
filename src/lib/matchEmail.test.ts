/** Run: node --experimental-strip-types --test src/lib/matchEmail.test.ts */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isWantedPost, matchForEmail } from './matchEmail.ts'
import type { Partnership, PartnershipSeeker } from './types.ts'

const NOW = new Date('2026-12-30T00:00:00Z')
const COORDS = {
  KRHV: { lat: 37.3329, lng: -121.8198 },
  KSQL: { lat: 37.5119, lng: -122.2495 },
  KLNA: { lat: 26.593, lng: -80.0851 },
  KTMB: { lat: 25.6479, lng: -80.4328 },
}
const pilot = (o: object = {}) =>
  ({
    id: 's1', poster_id: 'u1', contact_email: 'pilot@mail.test', title: 'IFR pilot seeking 1/4 or 1/3 share',
    home_airport: 'KRHV', willing_to_travel_nm: 50, total_hours: 250, ratings_held: ['PPL', 'IFR'],
    aircraft_category: 'sel', ...o,
  }) as unknown as PartnershipSeeker
const share = (o: object = {}) =>
  ({
    id: 'p1', poster_id: 'u2', contact_email: 'owner@mail.test', title: '2000 Cessna 182S 1/3 Share', make: 'Cessna',
    model: '182S', year: 2000, home_airport: 'KSQL', share_type: '1/3', buy_in_price: 40000,
    created_at: '2026-06-14T00:00:00Z', ...o,
  }) as unknown as Partnership
const match = (s: object = {}, p: object = {}) => matchForEmail(pilot(s), share(p), COORDS, NOW)

test('a real fit explains itself to both sides', () => {
  const v = match()!
  assert.equal(Math.round(v.miles), 27)
  assert.deepEqual(v.pilot.why, ['About 27 miles from KRHV', '1/3 share, a size you asked for'])
  assert.deepEqual(v.owner.why, ['About 27 miles from KSQL', 'Asked for a 1/3 share'])
})

test('distance: stated radius, the 100-mile default, and unknown airports', () => {
  const far = { home_airport: 'KTMB' }
  assert.equal(match({ home_airport: 'KLNA', willing_to_travel_nm: 25 }, far), null)
  assert.ok(match({ home_airport: 'KLNA', willing_to_travel_nm: null }, far))
  assert.equal(match({ willing_to_travel_nm: null }, far), null)
  assert.equal(match({}, { home_airport: 'KZZZ' }), null)
  assert.ok(match({ home_airport: 'KLNA', additional_airports: ['KRHV'] }))
})

test('model wishes match variants, not longer numbers', () => {
  assert.ok(match({ preferred_models: '172, 182' }))
  assert.ok(match({ preferred_models: 'C182' }))
  assert.equal(match({ preferred_models: '18' }), null)
  assert.equal(match({ preferred_models: 'SR22' }), null)
  assert.ok(match({ preferred_models: 'Bonanza' }, { make: 'Beechcraft', model: 'V-Tail Bonanza' }))
  assert.ok(match({ preferred_models: 'any' }))
})

test('budget, hours, ratings, share size and twins rule a match out', () => {
  assert.equal(match({ max_buy_in: 10000 }), null)
  assert.equal(match({}, { min_hours: 500 }), null)
  assert.equal(match({ ratings_held: null }, { ratings_required: ['Type Rating Required'] }), null)
  assert.equal(match({}, { share_type: '1/2' }), null)
  assert.ok(match({ title: 'Seeking 1/2 to 1/4 Share' }))
  assert.equal(match({}, { model: 'Baron' }), null)
  assert.match(match({}, { share_type: 'other' })!.pilot.check.join(), /share size is not listed/)
})

test('demo posts, own posts, wanted ads and old imports are left out', () => {
  assert.equal(match({ poster_id: null }), null)
  assert.equal(match({}, { contact_email: 'x@example.com' }), null)
  assert.equal(match({}, { poster_id: 'u1' }), null)
  assert.equal(match({}, { contact_email: 'Pilot@mail.test' }), null)
  const imported = { poster_id: null, source_url: 'https://x.test' }
  assert.equal(match({}, { ...imported, posted_at: '2025-06-01' }), null)
  assert.match(match({}, { ...imported, posted_at: '2026-05-03' })!.pilot.check.join(), /May 2026/)
})

test('wanted ads are told apart from partner-wanted offers', () => {
  for (const t of ['Cessna 182 (T) 1/4 Share Wanted at KRHV', 'Wanted: IFR lease', 'CFI Seeking Aerobatics Partnership'])
    assert.equal(isWantedPost(t), true, t)
  for (const t of ['Partner wanted for 1/2 share', 'Seeking partner for 182 partnership', '1966 Piper Cherokee 140'])
    assert.equal(isWantedPost(t), false, t)
})
