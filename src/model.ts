export type Point = { x: number; y: number }
export type Rect = Point & { w: number; h: number }
export type Tile = { bounds: Rect; width: number; height: number }
export type Scene = {
  id: number
  bounds: Rect
  displays: Rect[]
  windows: Rect[]
  tiles: Tile[]
  cursor: [number, number]
  pin: boolean
  long?: boolean
  card?: string | null
  restored?: boolean
  cardOpacity?: number
  model?: PinModel
  capture_ms: number
  regions?: Rect[]
  repeat?: boolean
}
export type Tool =
  | 'select'
  | 'rect'
  | 'ellipse'
  | 'line'
  | 'arrow'
  | 'pen'
  | 'highlighter'
  | 'number'
  | 'text'
  | 'mosaic'
  | 'blur'
  | 'cover'
export type Style = { color: string; size: number }
export type Mark = Style & {
  id: number
  kind: Tool
  a: Point
  b: Point
  points?: Point[]
  text?: string
}
export type History = { items: Mark[]; before: Mark[][]; after: Mark[][] }
export type PinModel = {
  history: History
  opacity: number
  normal: number
  compact: boolean
  zoom: number
  turn?: number
  flipX?: boolean
  flipY?: boolean
}
export type Beautify = {
  enabled: boolean
  padding: number
  radius: number
  shadow: number
  bg: string
}
export const beautifyPresets: { id: string; label: string; css: string; stops: [string, string] | null }[] = [
  { id: 'sky', label: '晴空', css: 'linear-gradient(135deg, #6384ff, #8fc5ff)', stops: ['#6384ff', '#8fc5ff'] },
  { id: 'sunset', label: '晚霞', css: 'linear-gradient(135deg, #ff7c6e, #ffd07a)', stops: ['#ff7c6e', '#ffd07a'] },
  { id: 'mint', label: '薄荷', css: 'linear-gradient(135deg, #2ec59e, #7ee8cf)', stops: ['#2ec59e', '#7ee8cf'] },
  { id: 'violet', label: '暮紫', css: 'linear-gradient(135deg, #6c5ce7, #d084ff)', stops: ['#6c5ce7', '#d084ff'] },
  { id: 'slate', label: '深岩', css: 'linear-gradient(135deg, #1b2438, #334366)', stops: ['#1b2438', '#334366'] },
  { id: 'paper', label: '素纸', css: 'linear-gradient(135deg, #f3f5fa, #e3e8f4)', stops: ['#f3f5fa', '#e3e8f4'] },
  { id: 'midnight', label: '极夜', css: 'linear-gradient(135deg, #0d1323, #1d2d50)', stops: ['#0d1323', '#1d2d50'] },
  { id: 'transparent', label: '透明底', css: 'repeating-conic-gradient(#d8e0ef 0 25%, #fff 0 50%) 50% / 12px 12px', stops: null },
]
export const beautifyDefaults: Beautify = {
  enabled: false,
  padding: 36,
  radius: 14,
  shadow: 24,
  bg: 'sky',
}
export type TranslateProvider = 'bing' | 'google' | 'openai' | 'deepl'
export type TranslateSettings = {
  provider: TranslateProvider
  target: string
  fallback: string
  openai_url: string
  openai_key: string
  openai_model: string
  openai_vision: boolean
  deepl_key: string
  deepl_url: string
}
export const translateDefaults: TranslateSettings = {
  provider: 'bing',
  target: 'zh-Hans',
  fallback: 'en',
  openai_url: 'https://api.openai.com/v1',
  openai_key: '',
  openai_model: 'gpt-4o-mini',
  openai_vision: false,
  deepl_key: '',
  deepl_url: '',
}
export type PinState = Omit<PinModel, 'history'> & {
  objects: Mark[]
  frames: number[][]
  cursor: number
}
// A long pen stroke occurs in many undo snapshots. Send each immutable version once.
export function packPin({ history, ...view }: PinModel): PinState {
  const objects: Mark[] = [],
    ids = new Map<Mark, number>()
  const frames = [...history.before, history.items, ...history.after].map((row) =>
    row.map((m) => {
      let id = ids.get(m)
      if (id === undefined) {
        id = objects.push(m) - 1
        ids.set(m, id)
      }
      return id
    }),
  )
  return { ...view, objects, frames, cursor: history.before.length }
}
export function unpackPin({ objects, frames, cursor, ...view }: PinState): PinModel {
  const rows = frames.map((row) => row.map((id) => objects[id]))
  return {
    ...view,
    history: { before: rows.slice(0, cursor), items: rows[cursor], after: rows.slice(cursor + 1) },
  }
}
export type Settings = {
  keys: string[]
  toggle_pins?: string
  folder: string
  theme: string
  save_format?: 'png' | 'jpg' | 'webp'
  jpeg_quality?: number
  autostart?: boolean
  snap: boolean
  window_only?: boolean
  manual_ocr?: boolean
  history?: { limit: number; mb: number }
  translate?: TranslateSettings
  notices: string[]
  tools?: Tool[]
}
export const defaultTools: Tool[] = ['rect', 'arrow', 'pen', 'text', 'number', 'mosaic']
export const toolNames: Record<Tool, string> = {
  select: '选择 / 移动',
  rect: '矩形',
  ellipse: '椭圆',
  arrow: '箭头',
  pen: '画笔',
  highlighter: '荧光笔',
  line: '直线',
  text: '文字',
  number: '序号',
  cover: '实色遮挡',
  mosaic: '马赛克',
  blur: '模糊',
}
export const clamp = (n: number, a: number, b: number) => Math.min(b, Math.max(a, n))
export const plus = (a: Point, b: Point) => ({ x: a.x + b.x, y: a.y + b.y })
export const diff = (a: Point, b: Point) => ({ x: a.x - b.x, y: a.y - b.y })
export const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)
export const end = (r: Rect) => ({ x: r.x + r.w, y: r.y + r.h })
export const rect = (a: Point, b: Point): Rect => ({
  x: Math.min(a.x, b.x),
  y: Math.min(a.y, b.y),
  w: Math.abs(a.x - b.x),
  h: Math.abs(a.y - b.y),
})
export const contains = (r: Rect, p: Point) =>
  p.x >= r.x && p.y >= r.y && p.x < r.x + r.w && p.y < r.y + r.h
export function intersection(a: Rect, b: Rect): Rect | null {
  const x = Math.max(a.x, b.x),
    y = Math.max(a.y, b.y),
    w = Math.min(a.x + a.w, b.x + b.w) - x,
    h = Math.min(a.y + a.h, b.y + b.h) - y
  return w > 0 && h > 0 ? { x, y, w, h } : null
}
export function offset(r: Rect, delta: Point, space: Rect) {
  return {
    ...r,
    x: clamp(r.x + delta.x, space.x, space.x + space.w - r.w),
    y: clamp(r.y + delta.y, space.y, space.y + space.h - r.h),
  }
}
export function resize(r: Rect, edge: string, p: Point, space: Rect) {
  let x = r.x,
    y = r.y,
    X = x + r.w,
    Y = y + r.h
  if (edge.includes('w')) x = clamp(p.x, space.x, X - 1)
  if (edge.includes('e')) X = clamp(p.x, x + 1, space.x + space.w)
  if (edge.includes('n')) y = clamp(p.y, space.y, Y - 1)
  if (edge.includes('s')) Y = clamp(p.y, y + 1, space.y + space.h)
  return { x, y, w: X - x, h: Y - y }
}
export function handles(r: Rect): [string, Point][] {
  const { x, y, w, h } = r
  return [
    ['nw', { x, y }],
    ['n', { x: x + w / 2, y }],
    ['ne', { x: x + w, y }],
    ['e', { x: x + w, y: y + h / 2 }],
    ['se', { x: x + w, y: y + h }],
    ['s', { x: x + w / 2, y: y + h }],
    ['sw', { x, y: y + h }],
    ['w', { x, y: y + h / 2 }],
  ]
}
export function target(s: Scene, p: Point, snap: boolean): Rect {
  const monitor = s.displays.find((r) => contains(r, p)) ?? s.bounds
  const win = snap ? s.windows.find((r) => contains(r, p)) : null
  return (win && intersection(win, s.bounds)) || monitor
}
export function scaleFor(s: Scene, r: Rect) {
  return Math.max(
    1,
    ...s.tiles.filter((t) => intersection(t.bounds, r)).map((t) => t.width / t.bounds.w),
  )
}
export function rasterSize(s: Scene, r: Rect) {
  const k = scaleFor(s, r)
  return { w: Math.round(r.w * k), h: Math.round(r.h * k) }
}
export function translate(m: Mark, d: Point): Mark {
  return { ...m, a: plus(m.a, d), b: plus(m.b, d), points: m.points?.map((p) => plus(p, d)) }
}
export function localize(h: History, r: Rect): History {
  const memo = new Map<Mark, Mark>()
  const f = (marks: Mark[]) =>
    marks.map((m) => {
      let moved = memo.get(m)
      if (!moved) {
        moved = translate(m, { x: -r.x, y: -r.y })
        memo.set(m, moved)
      }
      return moved
    })
  return { before: h.before.map(f), items: f(h.items), after: h.after.map(f) }
}
export function empty(): History {
  return { items: [], before: [], after: [] }
}
export function commit(h: History, items: Mark[]): History {
  const before = [...h.before.slice(-99), h.items]
  const seen = new Set(items)
  let bytes = 0
  for (let i = before.length - 1; i >= 0; i--) {
    bytes += before[i].length * 8
    for (const m of before[i])
      if (!seen.has(m)) {
        bytes += 192 + (m.text?.length ?? 0) * 2 + (m.points?.length ?? 0) * 48
        seen.add(m)
      }
    if (bytes > 32 * 1024 * 1024) {
      before.splice(0, i + 1)
      break
    }
  }
  return { items, before, after: [] }
}
export function back(h: History, redo = false): History {
  const src = redo ? h.after : h.before
  if (!src.length) return h
  const items = src[src.length - 1]
  return redo
    ? { items, before: [...h.before, h.items], after: h.after.slice(0, -1) }
    : { items, before: h.before.slice(0, -1), after: [...h.after, h.items] }
}
export function lineDistance(p: Point, a: Point, b: Point) {
  const d = diff(b, a),
    q = diff(p, a),
    t = clamp((d.x * q.x + d.y * q.y) / (d.x * d.x + d.y * d.y || 1), 0, 1)
  return distance(p, { x: a.x + d.x * t, y: a.y + d.y * t })
}
export const textSize = (m: Mark) => Math.max(12, Math.round(13 + 2 * m.size))
export const radius = (m: Mark) => Math.max(10, 9 + m.size * 1.5)
export function box(m: Mark): Rect {
  const { a, b } = m
  if (m.kind === 'number') {
    const r = radius(m)
    return { x: a.x - r, y: a.y - r, w: r * 2, h: r * 2 }
  }
  if (m.points?.length) {
    let x = a.x,
      y = a.y,
      X = x,
      Y = y
    for (const p of m.points) {
      x = Math.min(x, p.x)
      X = Math.max(X, p.x)
      y = Math.min(y, p.y)
      Y = Math.max(Y, p.y)
    }
    return { x, y, w: X - x, h: Y - y }
  }
  return rect(a, b)
}
export function hit(m: Mark, p: Point, tolerance = 5) {
  const b = box(m),
    pad = tolerance + m.size / 2
  if (p.x < b.x - pad || p.y < b.y - pad || p.x > b.x + b.w + pad || p.y > b.y + b.h + pad)
    return false
  if (m.kind === 'arrow' || m.kind === 'line') return lineDistance(p, m.a, m.b) < pad
  if (m.kind === 'pen' || m.kind === 'highlighter')
    return (m.points ?? []).some(
      (pt, i, list) =>
        lineDistance(p, i ? list[i - 1] : pt, pt) < pad + (m.kind === 'highlighter' ? m.size : 0),
    )
  if (m.kind === 'ellipse')
    return (
      (Math.abs(
        Math.hypot((p.x - b.x - b.w / 2) / (b.w / 2 || 1), (p.y - b.y - b.h / 2) / (b.h / 2 || 1)) -
          1,
      ) *
        Math.min(b.w, b.h)) /
        2 <
      pad
    )
  if (m.kind === 'rect')
    return (
      Math.min(
        Math.abs(p.x - b.x),
        Math.abs(p.y - b.y),
        Math.abs(p.x - b.x - b.w),
        Math.abs(p.y - b.y - b.h),
      ) <= pad
    )
  return true
}
export function orientedSize(w: number, h: number, turn = 0) {
  return ((turn % 4) + 4) % 4 % 2 === 1 ? { w: h, h: w } : { w, h }
}
// Map normalized [0..1] display coordinates back to original document [0..1]
// coordinates under clockwise 90° turns and optional flips.
export function inverseTransformUnit(u: number, v: number, turn = 0, flipX = false, flipY = false) {
  let x = flipX ? 1 - u : u
  let y = flipY ? 1 - v : v
  const t = ((turn % 4) + 4) % 4
  if (t === 1) return { u: y, v: 1 - x }
  if (t === 2) return { u: 1 - x, v: 1 - y }
  if (t === 3) return { u: 1 - y, v: x }
  return { u: x, v: y }
}
export function transformUnit(u: number, v: number, turn = 0, flipX = false, flipY = false) {
  const t = ((turn % 4) + 4) % 4
  let x = u,
    y = v
  if (t === 1) {
    x = 1 - v
    y = u
  } else if (t === 2) {
    x = 1 - u
    y = 1 - v
  } else if (t === 3) {
    x = v
    y = 1 - u
  }
  return { u: flipX ? 1 - x : x, v: flipY ? 1 - y : y }
}
export function placement(r: Rect, width: number, height: number, vw: number, vh: number) {
  const left = clamp(r.x + r.w - width, 6, Math.max(6, vw - width - 6))
  const y = r.y + r.h + 10
  const top =
    y + height <= vh - 6
      ? y
      : r.y - height >= 16
        ? r.y - height - 10
        : clamp(r.y + r.h - height - 10, 6, Math.max(6, vh - height - 6))
  return { left, top }
}
