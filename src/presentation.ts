import { back, clamp, commit, empty, hit, type Mark, type Point, type Rect } from './model.ts'

export type Lens = {
  device: number
  x: number
  y: number
  size: number
  border: number
  round: boolean
  color: string
  mirror: boolean
  turn: number
}
export const lensDefaults = (device: number, index: number): Lens => ({
  device,
  x: index === 0 ? 0.965 : 0.035,
  y: 0.95,
  size: 24,
  border: 3,
  round: true,
  color: '#ffffff',
  mirror: true,
  turn: 0,
})
export function lensBox(area: Rect, lens: Lens): Rect {
  const ratio = lens.round ? 1 : lens.turn % 2 ? 9 / 16 : 16 / 9
  const w = Math.min((area.w * lens.size) / 100, area.h * ratio * 0.9)
  const h = w / ratio
  return { x: area.x + (area.w - w) * lens.x, y: area.y + (area.h - h) * lens.y, w, h }
}
export function dragLens(area: Rect, box: Rect, p: Point) {
  return {
    x: clamp((p.x - area.x) / Math.max(1, area.w - box.w), 0, 1),
    y: clamp((p.y - area.y) / Math.max(1, area.h - box.h), 0, 1),
  }
}

export type Hint = { at: number; label: string; shortcut: boolean }
export type HintStyle = {
  shortcuts: boolean
  navigation: boolean
  top: boolean
  light: boolean
  size: number
  hold: number
}
export const hintDefaults: HintStyle = {
  shortcuts: true,
  navigation: true,
  top: false,
  light: false,
  size: 52,
  hold: 1400,
}

export function caption(items: Hint[], style: HintStyle, time: number) {
  let lo = 0,
    hi = items.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (items[mid].at <= time) lo = mid + 1
    else hi = mid
  }
  for (let i = lo - 1; i >= 0 && time - items[i].at < style.hold; --i) {
    if (items[i].shortcut ? style.shortcuts : style.navigation) return items[i].label
  }
  return ''
}

export type Brush = {
  tool: 'pen' | 'highlighter' | 'arrow' | 'rect' | 'ellipse' | 'number' | 'eraser'
  color: string
  size: number
}
export type InkAction = 'set' | 'undo' | 'redo' | 'clear'
export const firstBrush: Brush = { tool: 'pen', color: '#ff415c', size: 4 }

// Use the screenshot editor's geometry, immutable history and hit tests.
// Erasing a gesture (even across several strokes) takes one undo step.
export class Ink {
  history = empty()
  draft?: Mark
  erased?: Set<Mark>
  private seq = 0
  get marks() {
    const { items } = this.history
    if (this.erased) return items.filter((m) => !this.erased!.has(m))
    return this.draft ? [...items, this.draft] : items
  }
  cancel() {
    this.draft = undefined
    this.erased = undefined
  }
  action(kind: InkAction) {
    this.cancel()
    if (kind === 'undo' || kind === 'redo') this.history = back(this.history, kind === 'redo')
    else if (kind === 'clear' && this.history.items.length) this.history = commit(this.history, [])
  }
  start({ tool, size, color }: Brush, p: Point) {
    this.cancel()
    if (tool === 'eraser') {
      this.erased = new Set()
      this.move(p)
      return
    }
    const m: Mark = { id: ++this.seq, kind: tool, a: p, b: p, size, color }
    if (tool === 'pen' || tool === 'highlighter') m.points = [p]
    if (tool === 'number')
      m.text = String(
        1 +
          Math.max(
            0,
            ...this.history.items.filter((x) => x.kind === 'number').map((x) => Number(x.text)),
          ),
      )
    this.draft = m
  }
  move(p: Point, shift = false) {
    if (this.erased) {
      for (const item of this.history.items) if (hit(item, p, 9)) this.erased.add(item)
      return
    }
    const m = this.draft
    if (!m) return
    if (m.kind === 'number') {
      m.a = m.b = p
      return
    }
    if (m.points) {
      if (m.points.length < 16384 && Math.hypot(m.b.x - p.x, m.b.y - p.y) > 0.6) m.points.push(p)
    } else if (shift) {
      const dx = p.x - m.a.x,
        dy = p.y - m.a.y
      if (m.kind === 'arrow') {
        const angle = (Math.round((Math.atan2(dy, dx) * 4) / Math.PI) * Math.PI) / 4
        const d = Math.hypot(dx, dy)
        p = { x: m.a.x + d * Math.cos(angle), y: m.a.y + d * Math.sin(angle) }
      } else {
        const side = Math.max(Math.abs(dx), Math.abs(dy))
        p = { x: m.a.x + (Math.sign(dx) || 1) * side, y: m.a.y + (Math.sign(dy) || 1) * side }
      }
    }
    m.b = p
  }
  end() {
    if (this.draft || this.erased?.size) this.history = commit(this.history, this.marks)
    this.cancel()
  }
}
