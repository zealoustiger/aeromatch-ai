import { test } from 'node:test'
import assert from 'node:assert/strict'
import { listingPath, parseListingPath, recordListingView } from './listingViews.ts'

const ID = 'c9fea074-e05d-4a1b-8c2d-0123456789ab'

test('each listing page maps to its type and back', () => {
  for (const type of ['partnership', 'seeker', 'aircraft'] as const) {
    assert.deepEqual(parseListingPath(listingPath(type, ID)), { type, id: ID })
  }
  assert.deepEqual(parseListingPath(`/partnerships/${ID.toUpperCase()}/`), { type: 'partnership', id: ID })
})

test('other pages are not listing views', () => {
  for (const p of ['/', '/partnerships', '/partnerships/new', '/partnerships/seeking', `/partnerships/${ID}/edit`, `/aircraft/${ID}`, `/x/partnerships/${ID}`, null, 5]) {
    assert.equal(parseListingPath(p), null)
  }
})

test('a failed count never throws', async () => {
  const quiet = console.error
  console.error = () => {}
  try {
    const target = { type: 'seeker' as const, id: ID }
    await recordListingView({ rpc: async () => ({ error: { message: 'missing function' } }) } as never, target, null)
    await recordListingView({ rpc: async () => { throw new Error('offline') } } as never, target, null)
  } finally {
    console.error = quiet
  }
})
