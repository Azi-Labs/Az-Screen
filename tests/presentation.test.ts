import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  lensDefaults,
  lensBox,
  dragLens,
  caption,
  hintDefaults,
  Ink,
  firstBrush,
} from '../src/presentation.ts'

test('lens anchor is independent of zoom, aspect and display origin', () => {
  const area = { x: -870, y: 50, w: 800, h: 480 }
  const lens = lensDefaults(0, 0)
  const box = lensBox(area, lens)
  assert.equal(box.w, box.h)
  const pos = dragLens(area, box, { x: -1900, y: 9000 })
  assert.deepEqual(pos, { x: 0, y: 1 })
  const placed = lensBox(area, { ...lens, ...pos, turn: 1, round: false })
  assert.equal(placed.x, -870)
  assert.equal(placed.h + placed.y, 530)
  assert.equal(placed.w / placed.h, 9 / 16)
  const small = lensBox({ x: 0, y: 0, w: 800, h: 32 }, { ...lens, turn: 1, round: false, size: 50 })
  assert.ok(small.y + small.h <= 32 && small.h > 0)
})
test('caption follows original clock on reverse seek and skips hidden categories', () => {
  const events = [
    { at: 500, label: 'Ctrl + V', shortcut: true },
    { at: 750, label: 'Enter', shortcut: false },
  ]
  assert.equal(caption(events, hintDefaults, 749), 'Ctrl + V')
  assert.equal(caption(events, hintDefaults, 750), 'Enter')
  assert.equal(caption(events, hintDefaults, 2150), '')
  assert.equal(caption(events, { ...hintDefaults, navigation: false }, 830), 'Ctrl + V')
  assert.equal(caption(events, { ...hintDefaults, navigation: false, shortcuts: false }, 830), '')
  assert.equal(caption(events, hintDefaults, 20), '')
})
test('eraser commits a single reversible gesture and canceled ink stays out', () => {
  const ink = new Ink()
  for (const y of [30, 70]) {
    ink.start(firstBrush, { x: 0, y })
    ink.move({ x: 100, y })
    ink.end()
  }
  ink.start({ ...firstBrush, tool: 'eraser' }, { x: 40, y: 30 })
  ink.move({ x: 60, y: 70 })
  assert.equal(ink.marks.length, 0)
  ink.end()
  ink.action('undo')
  assert.equal(ink.marks.length, 2)
  ink.action('redo')
  assert.equal(ink.marks.length, 0)
  ink.action('undo')
  ink.start(firstBrush, { x: 40, y: 30 })
  ink.cancel()
  assert.equal(ink.marks.length, 2)
  ink.action('clear')
  assert.equal(ink.marks.length, 0)
  ink.action('undo')
  assert.equal(ink.marks.length, 2)
})
test('constrained shapes, arrows and number sequence', () => {
  const ink = new Ink()
  for (const tool of ['rect', 'ellipse', 'arrow', 'number', 'number'] as const) {
    ink.start({ ...firstBrush, tool }, { x: 1, y: 1 })
    ink.move({ x: 140, y: 25 }, true)
    ink.end()
  }
  assert.deepEqual(ink.marks[0].b, { x: 140, y: 140 })
  assert.deepEqual(ink.marks[1].b, { x: 140, y: 140 })
  assert.equal(ink.marks[2].b.y, 1)
  assert.equal(ink.marks[4].text, '2')
  ink.action('clear')
  ink.start({ ...firstBrush, tool: 'number' }, { x: 100, y: 20 })
  ink.end()
  assert.equal(ink.marks[0].text, '1')
})
