import test from 'node:test'
import assert from 'node:assert/strict'
import { partnershipFromForSale, shareOffer, shareSize } from './for-sale-shares.mjs'

const offer = (title, description = '') => shareOffer({ title, description })

test('finds ads that sell a piece of the plane', () => {
  for (const [title, description] of [
    ['1976 BEECHCRAFT SPORT 150', '$13,333 · FRACTIONAL OWNERSHIP OFFERED · 1/6 shares. Jefferson County Airport'],
    ['1980 CESSNA 180K', 'PARTNERSHIP OFFERED · 1 share Hangared at KBVU.'],
    ['1/3 SHARE, 1964 S35 BONANZA', '$69,000 · ENTERTAINING OFFERS · IO-550'],
    ['1/4 SHARE 1963 PA28-150 180HP', '$23,000 · FOR SALE · 1/4 share,63 PA28150'],
    ['25% PARTNERSHIP OF CESSNA 182', ''],
    ['PARTNERSHIP - 1967 C172H - N03', 'PARTNER WANTED · 1/3 to 1/4 share in 1967 C172H'],
    ['2001 MOONEY M20S', 'PARTNERSHIP OFFERED · 1/3 M20S. Better than any flying club.'],
  ]) assert.equal(offer(title, description), 'share', title)
})

test('finds whole planes whose owner would take a partner', () => {
  for (const [title, description] of [
    ['1954 C180', 'Ideally looking for 1-2 co-owners, but open to selling completely'],
    ['1973 PIPER ARROW', 'A 50/50 partnership will be considered'],
    ['CESSNA 150E', 'Full logs. Can discuss for partnership'],
    ['1966 CHEROKEE 180', 'Open to additional partners for partial ownership.'],
    ['LANCAIR ES SALE OR PARTNER BAZ', 'PRICE REDUCED'],
    ['L-29 FOR SALE', 'Partnership opportunities are available'],
  ]) assert.equal(offer(title, description), 'open', title)
})

test('ignores ads that only mention partners, shares, percentages or clubs', () => {
  for (const [title, description] of [
    ['CESSNA 172F', "Motivated seller due to my plane partner's passing"],
    ['1967 CESSNA 172H PROJECT', 'selling after shop partnership ended'],
    ['ROTAX 503', 'Running good prior to the partnership split up.'],
    ['1958 BEECHCRAFT J35', 'seller fractional partner on new aircraft'],
    ['PA30B TWIN COMANCHE', 'My faithful business partner for 40 years.'],
    ['TRAVEL AIR S6000B', 'Fun to load up and share with your friends!'],
    ['50X50 INSULATED HANGER $40K', 'Hangar Share: 50% interest in LLC-owned 50x50 hangar'],
    ['HUB CAPS 9 1/4 "', 'Composite hub caps'],
    ['CESS 177RG', 'Own this with just 15% Down'],
    ['ST. LOUIS FLYING CLUB SHARE', 'PARTNERSHIP OFFERED · Equity share available'],
    ['1/12 SHARE KSEE 2 PIPERS', '1/12 flying club share KSEE'],
    ['LOOKING FOR PARNT TO TURN FLIP', 'loking for a partner to build an sale airplane'],
  ]) assert.equal(offer(title, description), null, title)
})

test('reads the share size from the title before the body', () => {
  assert.equal(shareSize('1/2 RV-10 SHARE', 'split 1/4 each'), '1/2')
  assert.equal(shareSize('25% CESSNA 172 SHARE', ''), '1/4')
  assert.equal(shareSize('CESSNA', '1/6 shares'), 'other')
})

const known = (icao) => ['KBVU', 'KTIW'].includes(icao)

test('keeps the asking price as buy-in only when a share is for sale', () => {
  const ad = { source_id: '1', source_url: 'https://x', make: 'Cessna', state: 'NV', location: 'Henderson, NV' }
  const share = partnershipFromForSale(
    { ...ad, title: '25% OF CESSNA 182', description: 'PARTNERSHIP OFFERED · based at KBVU', asking_price: 49500 },
    { isKnownAirport: known },
  )
  assert.equal(share.buy_in_price, 49500)
  assert.equal(share.home_airport, 'KBVU')
  assert.equal(share.share_type, '1/4')
  assert.equal(share.city, 'Henderson')
  assert.equal(share.source, 'barnstormers-partnerships')

  const open = partnershipFromForSale(
    { ...ad, title: '1954 C180', description: 'At KTIW. Looking for 1-2 co-owners', asking_price: 160000 },
    { isKnownAirport: known },
  )
  assert.equal(open.buy_in_price, null)
  assert.equal(open.home_airport, 'KTIW')
})

test('a dry hourly rate is not saved as wet', () => {
  const row = (description) => partnershipFromForSale({ source_id: '1', title: '1/5 SHARE CHEROKEE', description })
  assert.equal(row('$50 monthly, $45/hour dry').hourly_wet, null)
  assert.equal(row('$125/hour wet').hourly_wet, 125)
})
