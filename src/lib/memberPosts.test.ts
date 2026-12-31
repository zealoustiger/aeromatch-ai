import test from 'node:test'
import assert from 'node:assert/strict'
import { isMemberPost, memberCardsFirst, memberPostsFirst } from './memberPosts.ts'

test('a post is a member post only when a real account posted it', () => {
  assert.equal(isMemberPost({ poster_id: 'u1', contact_email: 'pilot@somewhere.net' }), true)
  assert.equal(isMemberPost({ poster_id: 'u1' }), true)
  assert.equal(isMemberPost({ poster_id: null, source_url: 'https://x.test/1' }), false)
  assert.equal(isMemberPost({ poster_id: 'u1', contact_email: 'Marcus@Example.com' }), false)
})

test('member posts lead, newest first in each group', () => {
  const rows = [
    { id: 'imported-new', poster_id: null, at: '2026-12-28' },
    { id: 'member-old', poster_id: 'u1', at: '2026-12-01' },
    { id: 'imported-old', poster_id: null, at: '2026-12-02' },
    { id: 'demo', poster_id: 'u0', contact_email: 'a@example.com', at: '2026-12-29' },
    { id: 'member-new', poster_id: 'u2', at: '2026-12-20' },
  ]
  assert.deepEqual(
    memberPostsFirst(rows, (r) => r.at).map((r) => r.id),
    ['member-new', 'member-old', 'demo', 'imported-new', 'imported-old']
  )
})

test('cards keep their order apart from member posts moving up', () => {
  const cards = [{ id: 1 }, { id: 2, memberPost: true }, { id: 3, memberPost: false }]
  assert.deepEqual(memberCardsFirst(cards).map((c) => c.id), [2, 1, 3])
})
