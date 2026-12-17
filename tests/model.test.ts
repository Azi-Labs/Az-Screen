import { test } from 'node:test'
import { packPin, unpackPin } from '../src/model.ts'
import assert from 'node:assert/strict'
import {
  empty,
  back,
  box,
  commit,
  contains,
  handles,
  hit,
  intersection,
  localize,
  offset,
  placement,
  rasterSize,
  resize,
  target,
  translate,
  type Scene,
  type Mark,
} from '../src/model.ts'
const left = { x: -1920, y: 120, w: 1920, h: 1080 },
  right = { x: 0, y: 0, w: 1728, h: 1117 }
const bounds = { x: -1920, y: 0, w: 3648, h: 1200 }
const cross = { x: -100, y: 160, w: 200, h: 300 }
const scene: Scene = {
  id: 1,
  pin: false,
  capture_ms: 0,
  cursor: [0, 0],
  bounds,
  displays: [left, right],
  windows: [cross, left],
  tiles: [
    { bounds: left, width: 1920, height: 1080 },
    { bounds: right, width: 3456, height: 2234 },
  ],
}
const arrow: Mark = {
  id: 1,
  kind: 'arrow',
  a: { x: -52, y: 199 },
  b: { x: 10, y: 227 },
  size: 3,
  color: '#ff4444',
}
test('1× + 2× export uses the highest intersecting scale; touching an edge does not include it', () => {
  assert.deepEqual(rasterSize(scene, cross), { w: 400, h: 600 })
  assert.deepEqual(rasterSize(scene, { ...cross, w: 100 }), { w: 100, h: 300 })
  assert.deepEqual(rasterSize(scene, right), { w: 3456, h: 2234 })
  assert.equal(intersection(right, left), null)
  assert.equal(contains(left, { x: 0, y: 133 }), false)
})
test('frontmost window wins, snap can be disabled, fallback respects monitor', () => {
  assert.deepEqual(target(scene, arrow.a, true), cross)
  assert.deepEqual(target(scene, arrow.a, false), left)
  assert.deepEqual(target(scene, { x: 1000, y: 40 }, true), right)
})
test('eight handles respect virtual screen edges and enforce one pixel minimum', () => {
  assert.equal(handles(cross).length, 8)
  assert.deepEqual(resize(cross, 'nw', { x: 820, y: 700 }, bounds), { x: 99, y: 459, w: 1, h: 1 })
  assert.deepEqual(resize(cross, 'sw', { x: -3400, y: 3000 }, bounds), {
    x: -1920,
    y: 160,
    w: 2020,
    h: 1040,
  })
  assert.deepEqual(offset(cross, { x: 2000, y: -999 }, bounds), { x: 1528, y: 0, w: 200, h: 300 })
})
test('new commit after undo truncates redo without changing original history', () => {
  const h = commit(empty(), [arrow])
  const changed = commit(h, [translate(arrow, { x: 10, y: 5 })])
  assert.deepEqual(back(changed).items, h.items)
  assert.deepEqual(back(back(changed), true).items, changed.items)
  const fork = commit(back(changed), [])
  assert.equal(back(fork, true), fork)
  assert.equal(changed.items[0].a.x, -42)
})
test('pin retains paths, positions and redo across a negative origin', () => {
  const pen: Mark = { ...arrow, kind: 'pen', id: 2, points: [arrow.a, arrow.b] }
  const original = back(commit(commit(empty(), [arrow]), [arrow, pen]))
  const pin = localize(original, cross)
  assert.deepEqual(pin.items[0].a, { x: 48, y: 39 })
  assert.deepEqual(back(pin, true).items[1].points?.[1], { x: 110, y: 67 })
  assert.equal(original.items[0].a.x, -52)
})
test('precise mark selection leaves the interior of a rectangle free', () => {
  assert.equal(hit(arrow, { x: -21, y: 213 }), true)
  assert.equal(hit({ ...arrow, kind: 'rect' }, { x: -21, y: 213 }), false)
  assert.equal(hit({ ...arrow, kind: 'cover' }, { x: -21, y: 213 }), true)
  assert.equal(box({ ...arrow, kind: 'number' }).w, 27)
})
test('toolbar avoids screen edges and flips above short selections', () => {
  const r = placement({ x: 880, y: 700, w: 120, h: 30 }, 530, 80, 1000, 760)
  assert.equal(r.left, 464)
  assert.equal(r.top, 610)
  const full = placement({ x: 0, y: 0, w: 900, h: 600 }, 520, 80, 900, 600)
  assert.ok(full.top >= 6 && full.top + 80 <= 600)
})
test('bounded undo and redo', () => {
  let h = empty()
  for (let i = 0; i < 160; i++) h = commit(h, [{ ...arrow, id: i }])
  assert.equal(h.before.length, 100)
  for (let i = 0; i < 110; i++) h = back(h)
  assert.equal(h.items[0].id, 59)
  assert.equal(h.after.length, 100)
})
test('editable pin transport deduplicates unchanged marks and preserves redo', () => {
  let h = empty()
  for (let i = 0; i < 80; i++) h = commit(h, [...h.items, { ...arrow, id: i }])
  const view = { history: back(h), compact: false, normal: 345, zoom: 0.5, opacity: 0.75 }
  const archive = packPin(view)
  assert.equal(archive.objects.length, 80)
  const decoded = unpackPin(JSON.parse(JSON.stringify(archive)))
  assert.deepEqual(decoded, view)
  assert.equal(back(decoded.history, true).items.length, 80)
})
