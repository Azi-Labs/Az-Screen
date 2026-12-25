import type { Rect, TranslateProvider } from './model.ts'
import type { Line } from './bridge.ts'
import { joinLines } from './recognition.ts'

export type TextBlock = Rect & {
  text: string
  lines: Line[]
}

export const TRANSLATE_PROVIDERS: { id: TranslateProvider; label: string; hint: string }[] = [
  { id: 'bing', label: 'Bing（免 Key）', hint: '内置免费线路，国内直连稳定' },
  { id: 'google', label: 'Google（免 Key）', hint: '内置免费线路，多语种覆盖广' },
  { id: 'openai', label: 'OpenAI 兼容', hint: '支持 OpenAI / DeepSeek / Gemini / 本地 Ollama' },
  { id: 'deepl', label: 'DeepL API', hint: '专业译文，自动识别免费与付费 Key' },
]

export const TRANSLATE_LANGS: { code: string; label: string }[] = [
  { code: 'zh-Hans', label: '简体中文' },
  { code: 'zh-Hant', label: '繁体中文' },
  { code: 'en', label: 'English' },
  { code: 'ja', label: '日本語' },
  { code: 'ko', label: '한국어' },
  { code: 'fr', label: 'Français' },
  { code: 'de', label: 'Deutsch' },
  { code: 'es', label: 'Español' },
  { code: 'ru', label: 'Русский' },
]

// Merge adjacent OCR lines that belong to the same visual paragraph so
// translations read naturally and fit cleanly in-place.
export function groupOcrLines(lines: Line[]): TextBlock[] {
  const clean = lines
    .filter((l) => l.text.trim().length > 0 && l.w > 0 && l.h > 0)
    .slice()
    .sort((a, b) => (Math.abs(a.y - b.y) < Math.min(a.h, b.h) * 0.45 ? a.x - b.x : a.y - b.y))

  const groups: Line[][] = []
  for (const line of clean) {
    let target: Line[] | undefined
    for (let i = groups.length - 1; i >= 0; i--) {
      const g = groups[i]
      const prev = g[g.length - 1]
      const avgH = g.reduce((sum, item) => sum + item.h, 0) / g.length
      const vGap = line.y - (prev.y + prev.h)
      const gLeft = Math.min(...g.map((x) => x.x))
      const gRight = Math.max(...g.map((x) => x.x + x.w))
      const overlap = Math.min(gRight, line.x + line.w) - Math.max(gLeft, line.x)
      const minW = Math.min(gRight - gLeft, line.w)
      const leftAligned = Math.abs(line.x - gLeft) < avgH * 1.8
      const similarHeight = Math.max(line.h, prev.h) / Math.max(0.0001, Math.min(line.h, prev.h)) <= 1.45
      if (
        vGap >= -avgH * 0.35 &&
        vGap <= avgH * 0.72 &&
        similarHeight &&
        (overlap > minW * 0.35 || leftAligned)
      ) {
        target = g
        break
      }
    }
    if (target) target.push(line)
    else groups.push([line])
  }

  return groups.map((g) => {
    const x = Math.min(...g.map((l) => l.x))
    const y = Math.min(...g.map((l) => l.y))
    const right = Math.max(...g.map((l) => l.x + l.w))
    const bottom = Math.max(...g.map((l) => l.y + l.h))
    const raw = g.map((l) => l.text.trim()).join('\n')
    return {
      x,
      y,
      w: right - x,
      h: bottom - y,
      text: joinLines(raw),
      lines: g,
    }
  })
}

export function sampleBlockColors(canvas: HTMLCanvasElement, box: Rect): { bg: string; fg: string } {
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx || canvas.width < 2 || canvas.height < 2) {
    return { bg: 'rgba(255, 255, 255, 0.94)', fg: '#15213b' }
  }
  const x0 = Math.max(0, Math.floor(box.x * canvas.width) - 2)
  const y0 = Math.max(0, Math.floor(box.y * canvas.height) - 2)
  const x1 = Math.min(canvas.width - 1, Math.ceil((box.x + box.w) * canvas.width) + 2)
  const y1 = Math.min(canvas.height - 1, Math.ceil((box.y + box.h) * canvas.height) + 2)
  const w = Math.max(1, x1 - x0 + 1)
  const h = Math.max(1, y1 - y0 + 1)
  const data = ctx.getImageData(x0, y0, w, h).data
  const samples: [number, number, number][] = []
  const push = (px: number, py: number) => {
    const i = (py * w + px) * 4
    if (data[i + 3] > 180) samples.push([data[i], data[i + 1], data[i + 2]])
  }
  const stepX = Math.max(1, Math.floor(w / 14))
  const stepY = Math.max(1, Math.floor(h / 10))
  for (let px = 0; px < w; px += stepX) {
    push(px, 0)
    push(px, h - 1)
  }
  for (let py = 0; py < h; py += stepY) {
    push(0, py)
    push(w - 1, py)
  }
  if (!samples.length) return { bg: 'rgba(255, 255, 255, 0.94)', fg: '#15213b' }
  // Median channel value resists stray glyphs touching the border.
  const median = (idx: number) => {
    const vals = samples.map((s) => s[idx]).sort((a, b) => a - b)
    return vals[Math.floor(vals.length / 2)]
  }
  const r = median(0),
    g = median(1),
    b = median(2)
  const luma = 0.299 * r + 0.587 * g + 0.114 * b
  return {
    bg: `rgba(${r}, ${g}, ${b}, 0.95)`,
    fg: luma > 148 ? '#111c33' : '#f7f9ff',
  }
}

export function wrapCanvasText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const out: string[] = []
  for (const para of text.split('\n')) {
    if (!para) {
      out.push('')
      continue
    }
    let line = ''
    // Split keeping spaces attached for Latin while allowing per-char wrap for CJK.
    const tokens = para.match(/\S+\s*|./gu) ?? [para]
    for (const token of tokens) {
      if (ctx.measureText(line + token).width <= maxWidth) {
        line += token
      } else if (!line) {
        for (const ch of Array.from(token)) {
          if (line && ctx.measureText(line + ch).width > maxWidth) {
            out.push(line.trimEnd())
            line = ch
          } else line += ch
        }
      } else {
        out.push(line.trimEnd())
        line = token.trimStart()
      }
    }
    if (line) out.push(line.trimEnd())
  }
  return out.length ? out : ['']
}

export function renderTranslatedCanvas(
  base: HTMLCanvasElement,
  blocks: TextBlock[],
  translations: string[],
) {
  const out = document.createElement('canvas')
  out.width = base.width
  out.height = base.height
  const ctx = out.getContext('2d')!
  ctx.drawImage(base, 0, 0)
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i]
    const text = (translations[i] ?? '').trim()
    if (!text) continue
    const padX = Math.max(3, Math.round(out.width * 0.004))
    const padY = Math.max(2, Math.round(out.height * 0.003))
    const x = Math.max(0, Math.round(b.x * out.width) - padX)
    const y = Math.max(0, Math.round(b.y * out.height) - padY)
    const w = Math.min(out.width - x, Math.max(18, Math.round(b.w * out.width) + padX * 2))
    const h = Math.min(out.height - y, Math.max(14, Math.round(b.h * out.height) + padY * 2))
    const { bg, fg } = sampleBlockColors(base, b)
    ctx.save()
    ctx.fillStyle = bg
    const r = Math.min(6, h / 4)
    ctx.beginPath()
    ctx.roundRect(x, y, w, h, r)
    ctx.fill()
    ctx.clip()

    const lineCount = Math.max(1, b.lines.length)
    let fontSize = Math.max(11, Math.min(64, Math.round((h / lineCount) * 0.78)))
    const innerW = Math.max(10, w - padX * 2)
    let wrapped: string[] = [text]
    while (fontSize > 10) {
      ctx.font = `500 ${fontSize}px "PingFang SC", "Segoe UI", "Microsoft YaHei UI", sans-serif`
      wrapped = wrapCanvasText(ctx, text, innerW)
      if (wrapped.length * fontSize * 1.24 <= h - padY) break
      fontSize -= 1
    }
    ctx.font = `500 ${fontSize}px "PingFang SC", "Segoe UI", "Microsoft YaHei UI", sans-serif`
    ctx.fillStyle = fg
    ctx.textBaseline = 'top'
    const lineH = fontSize * 1.22
    const totalH = wrapped.length * lineH
    const startY = y + Math.max(padY * 0.5, (h - totalH) / 2)
    for (let li = 0; li < wrapped.length; li++) {
      ctx.fillText(wrapped[li], x + padX, startY + li * lineH)
    }
    ctx.restore()
  }
  return out
}
