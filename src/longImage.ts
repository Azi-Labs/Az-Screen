import { invoke } from '@tauri-apps/api/core'
import { clamp, type Rect, type Point, type Mark, type Scene } from './model'
import { damage, paint, raster, type Raster } from './render'
import { recognize, type Line, type Action } from './bridge'

export type Progress = {
  token: number
  w: number
  h: number
  horizontal: boolean
  revision: number
  pos: number
  viewport: number
  finished: boolean
  confidence: number
  auto: boolean
  paused: boolean
  matched: boolean
  undo: boolean
  docked: boolean
  hint: string
}
export type Finish = Action | 'edit' | 'ocr' | 'text'
export type LongArgs = { id: number; token: number }
const budget = 12 * 1024 * 1024
export const dimensions = (p: Progress) => (p.horizontal ? [p.h, p.w] : [p.w, p.h])

// Use bounded, full-resolution pages. Marks and OCR coordinates always refer
// to the complete document, including when only one page is resident.
export class LongImage {
  readonly whole: Rect
  readonly parts: number
  readonly args: LongArgs
  readonly pageSize: number
  readonly horizontal: boolean
  readonly length: number
  page = 0
  current!: Raster
  scrollX = 0
  scrollY = 0
  multiplier = 1
  confirm?: 'copy' | 'pin'
  saving = ''
  constructor(
    readonly source: Scene,
    readonly result: Progress,
    readonly monitor: Rect,
    readonly action: Finish,
    readonly back: () => void,
    private ticket?: Promise<number>,
  ) {
    this.args = { id: source.id, token: result.token }
    this.whole = { x: 0, y: 0, w: result.w, h: result.h }
    this.horizontal = result.horizontal
    const [across, length] = dimensions(result)
    this.length = length
    const cap = Math.min(16384, Math.floor(budget / across))
    this.parts = Math.ceil(length / cap)
    this.pageSize = Math.ceil(length / this.parts)
  }
  takeTicket() {
    const ticket = this.ticket
    this.ticket = undefined
    return ticket
  }
  get viewport() {
    const b = this.source.bounds,
      r = this.monitor
    return {
      x: ((r.x - b.x) * innerWidth) / b.w,
      y: ((r.y - b.y) * innerHeight) / b.h,
      w: (r.w * innerWidth) / b.w,
      h: (r.h * innerHeight) / b.h,
    }
  }
  get fit() {
    const v = this.viewport
    return Math.min(
      1,
      Math.max(0.01, this.horizontal ? (v.h - 136) / this.whole.h : (v.w - 48) / this.whole.w),
    )
  }
  get scale() {
    return this.fit * this.multiplier
  }
  get origin() {
    const v = this.viewport,
      r = this.current.tile.bounds,
      k = this.scale
    return {
      x: v.x + Math.max(18, (v.w - r.w * k) / 2) - this.scrollX - r.x * k,
      y: v.y + Math.max(54, (v.h - r.h * k) / 2) - this.scrollY - r.y * k,
    }
  }
  move(dx: number, dy: number) {
    const v = this.viewport,
      r = this.current.tile.bounds
    this.scrollX = clamp(this.scrollX + dx, 0, Math.max(0, r.w * this.scale - v.w + 36))
    this.scrollY = clamp(this.scrollY + dy, 0, Math.max(0, r.h * this.scale - v.h + 136))
  }
  pan(by: number) {
    this.move(this.horizontal ? by : 0, this.horizontal ? 0 : by)
  }
  zoom(p: Point, delta: number) {
    const before = this.origin,
      prev = this.scale
    this.multiplier = clamp(this.multiplier * (delta < 0 ? 1.12 : 1 / 1.12), 0.1, 3 / this.fit)
    const after = this.origin
    this.move(
      after.x + ((p.x - before.x) * this.scale) / prev - p.x,
      after.y + ((p.y - before.y) * this.scale) / prev - p.y,
    )
  }
  locate(p: Point) {
    const r = this.current.tile.bounds,
      { x, y } = this.origin
    return {
      x: clamp(Math.round((p.x - x) / this.scale), r.x, r.x + r.w - 1),
      y: clamp(Math.round((p.y - y) / this.scale), r.y, r.y + r.h - 1),
    }
  }
  rect(start: number, count: number): Rect {
    return this.horizontal
      ? { x: start, y: 0, w: count, h: this.whole.h }
      : { x: 0, y: start, w: this.whole.w, h: count }
  }
  async pixels(rect: Rect) {
    const bytes = await invoke<ArrayBuffer>('scroll_pixels', { ...this.args, rect })
    return raster({ bounds: rect, width: rect.w, height: rect.h }, bytes)
  }
  async load(page: number) {
    const start = page * this.pageSize
    const next = await this.pixels(this.rect(start, Math.min(this.length - start, this.pageSize)))
    this.page = page
    this.current = next
    this.scrollX = 0
    this.scrollY = 0
  }
  async composed(r: Rect, marks: Mark[]) {
    const { canvas } = await this.pixels(r)
    if (!marks.length) return canvas
    const image = document.createElement('canvas')
    paint(image, canvas, r, marks)
    canvas.width = 0
    return image
  }
  async read(scene: Scene, marks: Mark[], live: () => boolean) {
    const out: Line[] = []
    const [across] = dimensions(this.result)
    const step = Math.min(3000, Math.floor(budget / across) - 192)
    for (let i = 0; i < this.length; i += step) {
      if (!live()) throw Error('expired')
      const a = Math.max(0, i - 96),
        b = Math.min(this.length, i + step + 96)
      const r = this.rect(a, b - a)
      const frame = await this.composed(r, marks)
      const rows = await recognize(scene, r, frame)
      frame.width = 0
      for (const l of rows) {
        const middle = a + (this.horizontal ? l.x + l.w / 2 : l.y + l.h / 2) * (b - a)
        if (middle < i || middle >= i + step) continue
        const mapped = {
          ...l,
          x: (r.x + l.x * r.w) / this.whole.w,
          y: (r.y + l.y * r.h) / this.whole.h,
          w: (l.w * r.w) / this.whole.w,
          h: (l.h * r.h) / this.whole.h,
        }
        if (
          !out
            .slice(-12)
            .some(
              (v) =>
                v.text === l.text &&
                Math.abs(v.y - mapped.y) < mapped.h * 0.48 &&
                Math.abs(v.x - mapped.x) < mapped.w * 0.48,
            )
        )
          out.push(mapped)
      }
    }
    if (this.horizontal)
      out.sort((a, b) => (Math.abs(a.y - b.y) < Math.min(a.h, b.h) * 0.45 ? a.x - b.x : a.y - b.y))
    return out
  }
  async save(action: 'save' | 'quick', marks: Mark[], render: () => void) {
    const file = (kind: string) => invoke<string>('scroll_save', { ...this.args, kind })
    if (!(await file(action))) return ''
    try {
      const { w, h } = this.whole
      const bounds = marks.map((m) => damage(m, m))
      const step = Math.min(256, Math.floor((4 * 1024 * 1024) / w))
      for (let y = 0; y < h; y += step) {
        const rows = Math.min(h - y, step)
        // Leave unchanged rows in native storage. The header alone tells
        // the encoder to copy this band directly without a webview round trip.
        const paintBand = bounds.some((r) => r.y < y + rows && r.y + r.h > y)
        const body = new Uint8Array(24 + (paintBand ? rows * w * 4 : 0))
        const view = new DataView(body.buffer)
        ;[this.args.id, this.args.token, y].forEach((v, i) =>
          view.setBigUint64(i * 8, BigInt(v), true),
        )
        if (paintBand) {
          // Supply the filter kernel and stroke edges with pixels on both sides
          // of every stripe. Only its owned interior is sent to the encoder.
          for (let x = 0; x < w; x += 4096) {
            const left = Math.max(0, x - 128),
              top = Math.max(0, y - 128)
            const width = Math.min(4096, w - x)
            const r = {
              x: left,
              y: top,
              w: Math.min(w, x + width + 128) - left,
              h: Math.min(h, y + rows + 128) - top,
            }
            const image = await this.composed(r, marks)
            const bytes = image.getContext('2d')!.getImageData(x - left, y - top, width, rows).data
            for (let row = 0; row < rows; row++)
              body.set(
                bytes.subarray(row * width * 4, (row + 1) * width * 4),
                24 + (row * w + x) * 4,
              )
            image.width = 0
          }
        }
        await invoke('scroll_write', body)
        this.saving = '保存长图 ' + Math.round(((y + rows) / h) * 100) + '%'
        render()
      }
      return await file('finish')
    } catch (e) {
      await file('abort').catch(() => {})
      throw e
    } finally {
      this.saving = ''
    }
  }
}
