import test from 'node:test'
import assert from 'node:assert/strict'
import { colorValue, joinLines, intersecting, fragment } from '../src/recognition.ts'

test('Only complete clipboard color values create a swatch', () => {
  assert.deepEqual(colorValue(' #36f '), {
    hex: '#3366FF',
    rgb: 'rgb(51, 102, 255)',
    hsl: 'hsl(225, 100%, 60%)',
    hsv: 'hsv(225, 80%, 100%)',
  })
  assert.equal(colorValue('RGB(255, 0, 8)')?.hex, '#FF0008')
  for (const text of ['订单 #123', 'abc', '202612', 'rgb(256,0,0)', '#xyz', 'rgb(0,0,1) + test'])
    assert.equal(colorValue(text), undefined)
})
test('Paragraphs and punctuation survive optional line joining', () => {
  assert.equal(joinLines('第一行\r\n第二行\n\nEnglish\nwords'), '第一行第二行\n\nEnglish words')
  assert.equal(joinLines('parti-\ncular\nexample\n!'), 'particular example!')
})
test('Box and click retain OCR reading order, exclude nearby rows', () => {
  const rows = [
    { x: 0.1, y: 0.1, w: 0.5, h: 0.08 },
    { x: 0.2, y: 0.2, w: 0.38, h: 0.04 },
    { x: 0.13, y: 0.3, w: 0.26, h: 0.08 },
  ]
  assert.deepEqual(intersecting(rows, { x: 0.28, y: 0.15, w: 0, h: 0 }), [0])
  assert.deepEqual(intersecting(rows, { x: 0.24, y: 0.13, w: 0.2, h: 0.14 }), [0, 1])
  assert.deepEqual(intersecting(rows, { x: 0.89, y: 0.95, w: 0, h: 0 }), [])
})

test('Select substrings in either direction, including mixed-width Unicode', () => {
  const width = (c: string) => (c === 'A' ? 1 : 2)
  assert.deepEqual(fragment('A中🙂', 0.6, 0.2, width), { text: '中', left: 0.2, width: 0.4 })
  assert.equal(fragment('A中🙂', 0.6, 1, width)?.text, '🙂')
})
