import test from 'node:test'
import assert from 'node:assert/strict'
import { splitReviewed } from './keep-published.mjs'

const row = (source_id, source = 'craigslist-partnerships') => ({ source, source_id, status: 'admin' })

test('published and closed ads are only marked as seen', () => {
  const { write, seenIds } = splitReviewed(
    [row('1'), row('2'), row('3'), row('4')],
    [
      { id: 'a', ...row('1'), status: 'active' },
      { id: 'b', ...row('2'), status: 'closed' },
      { id: 'c', ...row('3'), status: 'admin' },
    ],
  )
  assert.deepEqual(seenIds, ['a', 'b'])
  assert.deepEqual(write.map((r) => r.source_id), ['3', '4'])
})

test('the same ad id on another source is a different ad', () => {
  const { write, seenIds } = splitReviewed(
    [row('1', 'barnstormers-partnerships')],
    [{ id: 'a', ...row('1'), status: 'active' }],
  )
  assert.deepEqual(seenIds, [])
  assert.equal(write.length, 1)
})
