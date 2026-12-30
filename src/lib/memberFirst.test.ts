/** Run: node --experimental-strip-types --test src/lib/memberFirst.test.ts */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { rankMemberFirst } from './memberFirst.ts'
import { radiusBox } from './radiusBox.ts'

const row = (id: string, member: boolean, score: number) => ({ id, member, score })
const ids = (rows: { id: string }[]) => rows.map((r) => r.id).join('')

test('a thin member post outranks a fuller demo or imported one', () => {
  const out = rankMemberFirst([row('a', false, 4), row('b', true, 1)], (r) => r.member, (r) => r.score)
  assert.equal(ids(out), 'ba')
})

test('score then input order decide inside each group', () => {
  const rows = [row('a', true, 2), row('b', true, 3), row('c', false, 1), row('d', false, 1), row('e', true, 2)]
  assert.equal(ids(rankMemberFirst(rows, (r) => r.member, (r) => r.score)), 'baecd')
})

test('radius box around KRHV holds KPAO and KSQL, and leaves out KLAX', () => {
  const box = radiusBox(37.3329, -121.8198, 75 / 1.15078)
  const has = (lat: number, lng: number) =>
    lat >= box.minLat && lat <= box.maxLat && lng >= box.minLng! && lng <= box.maxLng!
  assert.ok(has(37.4611, -122.115))
  assert.ok(has(37.5119, -122.2495))
  assert.ok(!has(33.9425, -118.4081))
})

test('longitude filter is dropped when the box crosses the date line', () => {
  assert.equal(radiusBox(51.9, -179.5, 100).minLng, null)
})
