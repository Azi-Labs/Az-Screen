import {
  beautifyPresets,
  box,
  intersection,
  orientedSize,
  radius,
  rasterSize,
  textSize,
} from './model'
import type { Beautify, Scene, Point, Rect, Mark, Tile } from './model'
export type Raster = { tile: Tile; canvas: HTMLCanvasElement }
type Ctx = CanvasRenderingContext2D
function canvas(width: number, height: number) {
  if (!width || !height || width > 16384 || height > 16384 || width * height > 67108864)
    throw Error('选区过大，请缩小范围')
  const c = document.createElement('canvas')
  c.width = width
  c.height = height
  return c
}
export function raster(tile: Tile, rgba: ArrayBuffer): Raster {
  const canvasEl = canvas(tile.width, tile.height)
  const data = new ImageData(new Uint8ClampedArray(rgba), tile.width, tile.height)
  canvasEl.getContext('2d', { willReadFrequently: true })!.putImageData(data, 0, 0)
  return { tile, canvas: canvasEl }
}
export function pixel(rasters: Raster[], p: Point) {
  for (const { tile, canvas } of rasters) {
    const b = tile.bounds,
      x = Math.floor(((p.x - b.x) * tile.width) / b.w),
      y = Math.floor(((p.y - b.y) * tile.height) / b.h)
    if (x < 0 || y < 0 || x >= tile.width || y >= tile.height) continue
    const ctx = canvas.getContext('2d')!
    const [r, g, blue] = ctx.getImageData(x, y, 1, 1).data
    const hex =
      '#' +
      [r, g, blue]
        .map((c) => c.toString(16).padStart(2, '0'))
        .join('')
        .toUpperCase()
    return { hex, rgb: `rgb(${r}, ${g}, ${blue})`, canvas, x, y }
  }
}
export function baseImage(scene: Scene, rasters: Raster[], region: Rect) {
  const size = rasterSize(scene, region),
    c = canvas(size.w, size.h),
    ctx = c.getContext('2d')!
  for (const { tile, canvas: original } of rasters) {
    const b = tile.bounds,
      i = intersection(b, region)
    if (!i) continue
    const sx = tile.width / b.w,
      sy = tile.height / b.h
    const edgeX = (v: number) => Math.round(((v - region.x) * c.width) / region.w)
    const edgeY = (v: number) => Math.round(((v - region.y) * c.height) / region.h)
    const x = edgeX(i.x),
      y = edgeY(i.y)
    ctx.drawImage(
      original,
      (i.x - b.x) * sx,
      (i.y - b.y) * sy,
      i.w * sx,
      i.h * sy,
      x,
      y,
      edgeX(i.x + i.w) - x,
      edgeY(i.y + i.h) - y,
    )
  }
  return c
}
export const font = (n: number) =>
  `600 ${n}px "Segoe UI", "PingFang SC", "Microsoft YaHei UI", sans-serif`
export function textRect(text: string, size: number) {
  const ctx = canvas(1, 1).getContext('2d')!
  ctx.font = font(size)
  const lines = text.split('\n')
  return {
    w: Math.max(1, ...lines.map((l) => ctx.measureText(l).width)),
    h: lines.length * size * 1.32,
  }
}
function filter(ctx: Ctx, m: Mark, region: Rect) {
  const r = intersection(region, box(m))
  if (!r) return
  const xk = ctx.canvas.width / region.w,
    yk = ctx.canvas.height / region.h
  // Anchor the sampling grid to the mark, even when a long export renders
  // only one stripe with a halo. Adjacent stripes must use identical cells.
  const full = box(m)
  const unit = Math.max(3, Math.floor((m.size + 3) * xk * 1.6))
  function grid(origin: number, extent: number, edge: number) {
    const cells = Math.max(1, Math.ceil(extent / unit))
    const size = extent / cells
    const start = Math.max(0, Math.floor(-origin / size))
    const count = Math.min(cells, Math.ceil((edge - origin) / size)) - start
    return { position: origin + start * size, extent: count * size, count }
  }
  const gx = grid((full.x - region.x) * xk, full.w * xk, ctx.canvas.width)
  const gy = grid((full.y - region.y) * yk, full.h * yk, ctx.canvas.height)
  if (gx.count < 1 || gy.count < 1) return
  const x = gx.position,
    y = gy.position,
    w = gx.extent,
    h = gy.extent
  const small = canvas(gx.count, gy.count)
  const sc = small.getContext('2d')!
  sc.imageSmoothingQuality = 'high'
  sc.drawImage(ctx.canvas, x, y, w, h, 0, 0, small.width, small.height)
  ctx.resetTransform()
  ctx.imageSmoothingEnabled = m.kind === 'blur'
  ctx.drawImage(small, x, y, w, h)
}
export function drawMark(ctx: Ctx, m: Mark, region: Rect) {
  ctx.save()
  const { a, b, size, color, kind } = m
  const r = box(m)
  ctx.lineJoin = 'round'
  ctx.lineCap = 'round'
  ctx.strokeStyle = color
  ctx.fillStyle = color
  ctx.lineWidth = size
  ctx.beginPath()
  switch (kind) {
    case 'select':
      break
    case 'cover':
      ctx.fillRect(r.x, r.y, r.w, r.h)
      break
    case 'mosaic':
    case 'blur':
      filter(ctx, m, region)
      break
    case 'rect':
      ctx.strokeRect(r.x, r.y, r.w, r.h)
      break
    case 'ellipse':
      ctx.ellipse(r.x + r.w / 2, r.y + r.h / 2, r.w / 2, r.h / 2, 0, 0, Math.PI * 2)
      ctx.stroke()
      break
    case 'line':
      ctx.moveTo(a.x, a.y)
      ctx.lineTo(b.x, b.y)
      ctx.stroke()
      break
    case 'arrow': {
      const len = Math.hypot(b.x - a.x, b.y - a.y),
        h = Math.min(len * 0.62, 7 + size * 3.5),
        w = Math.max(size * 0.72, h * 0.42)
      ctx.translate(a.x, a.y)
      ctx.rotate(Math.atan2(b.y - a.y, b.x - a.x))
      ctx.moveTo(0, -size * 0.23)
      ctx.lineTo(len - h * 0.8, -size * 0.72)
      ctx.lineTo(len - h, -w)
      ctx.lineTo(len, 0)
      ctx.lineTo(len - h, w)
      ctx.lineTo(len - h * 0.8, size * 0.72)
      ctx.lineTo(0, size * 0.23)
      ctx.closePath()
      ctx.fill()
      break
    }
    case 'pen':
    case 'highlighter': {
      if (kind === 'highlighter') {
        ctx.globalAlpha = 0.38
        ctx.lineWidth = size * 4 + 4
        ctx.lineCap = 'square'
      }
      const pts = m.points ?? []
      ctx.moveTo(a.x, a.y)
      for (let i = 1; i < pts.length; i++) {
        const p = pts[i],
          q = pts[i + 1] ?? p
        ctx.quadraticCurveTo(p.x, p.y, (p.x + q.x) / 2, (p.y + q.y) / 2)
      }
      ctx.lineTo(b.x + 0.01, b.y + 0.01)
      ctx.stroke()
      break
    }
    case 'number': {
      const rad = radius(m)
      ctx.arc(a.x, a.y, rad, 0, Math.PI * 2)
      ctx.fill()
      ctx.lineWidth = 1.3
      ctx.strokeStyle = '#ffffff'
      ctx.stroke()
      ctx.font = font(rad * (String(m.text).length > 2 ? 0.83 : 1.13))
      ctx.fillStyle = contrast(color)
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText(m.text ?? '1', a.x, a.y + 0.4, rad * 1.65)
      break
    }
    case 'text': {
      const sz = textSize(m)
      ctx.font = font(sz)
      ctx.textBaseline = 'top'
      m.text?.split('\n').forEach((s, i) => ctx.fillText(s, a.x, a.y + sz * (i * 1.32 + 0.08)))
      break
    }
  }
  ctx.restore()
}
function contrast(c: string) {
  const n = parseInt(c.slice(1), 16)
  return (n >> 16) * 0.299 + ((n >> 8) & 255) * 0.587 + (n & 255) * 0.114 > 168 ? '#15213b' : '#fff'
}
export function damage(from: Mark, to: Mark): Rect {
  const a = box(from),
    b = box(to)
  const pad = 10 + Math.max(from.size, to.size) * 4
  const x = Math.min(a.x, b.x) - pad,
    y = Math.min(a.y, b.y) - pad
  return {
    x,
    y,
    w: Math.max(a.x + a.w, b.x + b.w) - x + pad,
    h: Math.max(a.y + a.h, b.y + b.h) - y + pad,
  }
}
export function paint(
  target: HTMLCanvasElement,
  base: HTMLCanvasElement,
  region: Rect,
  items: Mark[],
  patch?: Rect,
) {
  if (target.width !== base.width) target.width = base.width
  if (target.height !== base.height) target.height = base.height
  const ctx = target.getContext('2d')!
  ctx.save()
  ctx.resetTransform()
  // Effects sample pixels outside a moving object's bounds, so redraw those frames fully.
  if (patch && !items.some((m) => m.kind === 'blur' || m.kind === 'mosaic')) {
    const kx = target.width / region.w,
      ky = target.height / region.h
    ctx.beginPath()
    ctx.rect(
      Math.floor((patch.x - region.x) * kx),
      Math.floor((patch.y - region.y) * ky),
      Math.ceil(patch.w * kx) + 2,
      Math.ceil(patch.h * ky) + 2,
    )
    ctx.clip()
  }
  ctx.clearRect(0, 0, target.width, target.height)
  ctx.drawImage(base, 0, 0)
  ctx.scale(target.width / region.w, target.height / region.h)
  ctx.translate(-region.x, -region.y)
  for (const m of items) drawMark(ctx, m, region)
  ctx.restore()
}
export function transformCanvas(
  source: HTMLCanvasElement,
  turn = 0,
  flipX = false,
  flipY = false,
) {
  const t = ((turn % 4) + 4) % 4
  if (!t && !flipX && !flipY) return source
  const { w, h } = orientedSize(source.width, source.height, t)
  const out = canvas(w, h)
  const ctx = out.getContext('2d')!
  ctx.save()
  ctx.translate(w / 2, h / 2)
  ctx.scale(flipX ? -1 : 1, flipY ? -1 : 1)
  ctx.rotate((t * Math.PI) / 2)
  ctx.drawImage(source, -source.width / 2, -source.height / 2)
  ctx.restore()
  return out
}
function roundedRect(ctx: Ctx, x: number, y: number, w: number, h: number, r: number) {
  const cr = Math.max(0, Math.min(r, w / 2, h / 2))
  ctx.beginPath()
  ctx.moveTo(x + cr, y)
  ctx.arcTo(x + w, y, x + w, y + h, cr)
  ctx.arcTo(x + w, y + h, x, y + h, cr)
  ctx.arcTo(x, y + h, x, y, cr)
  ctx.arcTo(x, y, x + w, y, cr)
  ctx.closePath()
}
export function beautifyCanvas(source: HTMLCanvasElement, b: Beautify, scale = 1) {
  if (!b.enabled) return source
  const k = Math.max(1, scale)
  const pad = Math.round(b.padding * k)
  const rad = Math.round(b.radius * k)
  const sh = Math.round(b.shadow * k)
  const w = source.width + pad * 2
  const h = source.height + pad * 2
  const out = canvas(w, h)
  const ctx = out.getContext('2d')!
  const preset = beautifyPresets.find((p) => p.id === b.bg) ?? beautifyPresets[0]
  if (preset.stops) {
    const grad = ctx.createLinearGradient(0, 0, w, h)
    grad.addColorStop(0, preset.stops[0])
    grad.addColorStop(1, preset.stops[1])
    ctx.fillStyle = grad
    ctx.fillRect(0, 0, w, h)
  }
  if (sh > 0) {
    ctx.save()
    ctx.shadowColor = 'rgba(11, 20, 44, 0.34)'
    ctx.shadowBlur = sh * 1.4
    ctx.shadowOffsetY = Math.round(sh * 0.38)
    roundedRect(ctx, pad, pad, source.width, source.height, rad)
    ctx.fillStyle = '#000'
    ctx.fill()
    ctx.restore()
  }
  ctx.save()
  roundedRect(ctx, pad, pad, source.width, source.height, rad)
  ctx.clip()
  ctx.drawImage(source, pad, pad)
  ctx.restore()
  return out
}
export function png(c: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) =>
    c.toBlob((blob) => (blob ? resolve(blob) : reject(Error('图像编码失败'))), 'image/png'),
  )
}
