import { test } from 'node:test'
import assert from 'node:assert/strict'
import { groupOcrLines } from '../src/translate.ts'
import { inverseTransformUnit, orientedSize, transformUnit } from '../src/model.ts'

test('groupOcrLines merges wrapped paragraphs while keeping separate columns distinct', () => {
  const blocks = groupOcrLines([
    { x: 0.05, y: 0.1, w: 0.35, h: 0.04, text: 'Hello world' },
    { x: 0.05, y: 0.15, w: 0.3, h: 0.04, text: 'from Az-Screen.' },
    { x: 0.6, y: 0.1, w: 0.3, h: 0.04, text: 'Right column' },
    { x: 0.05, y: 0.4, w: 0.3, h: 0.04, text: '第二段中文' },
    { x: 0.05, y: 0.45, w: 0.28, h: 0.04, text: '紧接着下一行' },
  ])
  assert.equal(blocks.length, 3)
  assert.equal(blocks[0].text, 'Hello world from Az-Screen.')
  assert.equal(blocks[1].text, 'Right column')
  assert.equal(blocks[2].text, '第二段中文紧接着下一行')
  assert.ok(blocks[0].h >= 0.089)
})

test('dihedral pin transforms round-trip accurately across all 16 turn/flip states', () => {
  assert.deepEqual(orientedSize(800, 500, 0), { w: 800, h: 500 })
  assert.deepEqual(orientedSize(800, 500, 1), { w: 500, h: 800 })
  assert.deepEqual(orientedSize(800, 500, 2), { w: 800, h: 500 })
  assert.deepEqual(orientedSize(800, 500, 3), { w: 500, h: 800 })

  const sample = { u: 0.23, v: 0.71 }
  for (const turn of [0, 1, 2, 3]) {
    for (const flipX of [false, true]) {
      for (const flipY of [false, true]) {
        const fwd = transformUnit(sample.u, sample.v, turn, flipX, flipY)
        const inv = inverseTransformUnit(fwd.u, fwd.v, turn, flipX, flipY)
        assert.ok(Math.abs(inv.u - sample.u) < 1e-9, `u mismatch for ${turn}/${flipX}/${flipY}`)
        assert.ok(Math.abs(inv.v - sample.v) < 1e-9, `v mismatch for ${turn}/${flipX}/${flipY}`)
      }
    }
  }
})
