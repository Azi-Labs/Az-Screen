import type { Rect } from './model'
export function joinLines(text: string) {
  // Keep paragraph boundaries. Latin words need a separator, Chinese lines usually don't.
  return text
    .replace(/\r\n?/g, '\n')
    .replace(
      /([^\n])[ \t]*\n[ \t]*(?=[^\n])/gu,
      (match, last: string, i: number, source: string) => {
        const next = source[i + match.length]
        if (/[a-z]-$/i.test(source.slice(Math.max(0, i - 1), i + 1)) && /[a-z]/i.test(next))
          return ''
        return (
          last +
          (/[\p{Script=Han}，。；：！？、]$/u.test(last) ||
          /^[\p{Script=Han}，。；：！？、,.!?:;]/u.test(next)
            ? ''
            : ' ')
        )
      },
    )
}
export function intersecting(lines: Rect[], area: Rect) {
  return lines.flatMap((l, i) =>
    l.x <= area.x + area.w && l.x + l.w >= area.x && l.y <= area.y + area.h && l.y + l.h >= area.y
      ? [i]
      : [],
  )
}
export function colorValue(text: string) {
  const value = text.trim()
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value)
  const rgb = /^rgb\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)$/i.exec(value)
  if (!hex && !rgb) return
  const parts = hex
    ? (hex[1].length === 3 ? hex[1].split('').map((c) => c + c) : hex[1].match(/../g)!).map((c) =>
        parseInt(c, 16),
      )
    : rgb!.slice(1).map(Number)
  if (parts.some((n) => n > 255)) return
  const [r, g, b] = parts.map((n) => n / 255)
  const max = Math.max(r, g, b),
    min = Math.min(r, g, b),
    d = max - min,
    l = (max + min) / 2
  const h =
    d === 0
      ? 0
      : ((max === r ? (g - b) / d : max === g ? (b - r) / d + 2 : (r - g) / d + 4) * 60 + 360) % 360
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1))
  return {
    hex:
      '#' +
      parts
        .map((n) => n.toString(16).padStart(2, '0'))
        .join('')
        .toUpperCase(),
    rgb: 'rgb(' + parts.join(', ') + ')',
    hsl:
      'hsl(' +
      (Math.round(h) % 360) +
      ', ' +
      Math.round(s * 100) +
      '%, ' +
      Math.round(l * 100) +
      '%)',
    hsv:
      'hsv(' +
      (Math.round(h) % 360) +
      ', ' +
      Math.round(max ? (d / max) * 100 : 0) +
      '%, ' +
      Math.round(max * 100) +
      '%)',
  }
}

export type Fragment = { text: string; left: number; width: number }
// System OCR reports a line rectangle. Use the rendered character widths inside
// that rectangle for partial selection. Show the resulting text as the user drags.
export function fragment(
  text: string,
  from: number,
  to: number,
  measure: (s: string) => number,
): Fragment | undefined {
  const chars = Array.from(text)
  const edges = [0]
  for (const c of chars) edges.push(edges[edges.length - 1] + measure(c))
  const total = edges[edges.length - 1]
  if (!total) return
  function nearest(t: number) {
    const i = edges.findIndex((x, i) => i > 0 && t * total < (x + edges[i - 1]) / 2)
    return i === -1 ? chars.length : i - 1
  }
  const i = nearest(Math.min(from, to)),
    j = nearest(Math.max(from, to))
  if (i === j) return
  return {
    text: chars.slice(i, j).join(''),
    left: edges[i] / total,
    width: (edges[j] - edges[i]) / total,
  }
}
