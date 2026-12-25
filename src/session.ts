import type { LongImage } from './longImage'
import { readTile } from './frames'
import { invoke } from '@tauri-apps/api/core'
import { packPin, scaleFor } from './model'
import {
  back,
  beautifyDefaults,
  clamp,
  commit,
  contains,
  defaultTools,
  diff,
  distance,
  empty,
  end,
  handles,
  hit,
  inverseTransformUnit,
  localize,
  offset,
  plus,
  rect,
  resize,
  target,
  textSize,
  transformUnit,
  translate,
  translateDefaults,
} from './model'
import type {
  Beautify,
  History,
  Mark,
  PinModel,
  Point,
  Rect,
  Scene,
  Settings,
  Style,
  Tool,
  TranslateSettings,
} from './model'
import { baseImage, beautifyCanvas, paint, pixel, textRect, transformCanvas, type Raster } from './render'
import {
  describe,
  managePin,
  nudgePin,
  option,
  output,
  reserveCopy,
  win,
  type Action,
  type Line,
} from './bridge'
export const colors = [
  '#ff454e',
  '#ff9f1a',
  '#ffda2c',
  '#30bf85',
  '#3568ff',
  '#9762ee',
  '#15233e',
  '#ffffff',
]
export const bindings: Partial<Record<string, Tool>> = {
  v: 'select',
  r: 'rect',
  i: 'ellipse',
  f: 'line',
  a: 'arrow',
  p: 'pen',
  h: 'highlighter',
  n: 'number',
  t: 'text',
  m: 'mosaic',
  b: 'blur',
  d: 'cover',
}
type Gesture = {
  mode: 'new' | 'move' | 'edge' | 'draw' | 'translate' | 'a' | 'b'
  start: Point
  region: Rect
  mark?: Mark
  edge?: string
}
type ToolPrefs = Partial<Record<Tool, Style>>
export type Props = {
  long?: LongImage
  scene: Scene
  rasters: Raster[]
  prefs: Settings
  release: () => void
}
export class Session {
  scene: Scene
  rasters: Raster[]
  space: Rect
  snap: boolean
  controls: boolean
  levels: Rect[] = []
  level = 0
  bypass = false
  probeTimer?: number
  pointerSeq = 0
  // One frozen scene owns the cache. A fresh capture always starts empty.
  candidates = new Map<string, Rect[]>()
  reading = false
  translating = false
  scanning = false
  scrolling = false
  recording = false
  long?: LongImage
  beautify: Beautify = { ...beautifyDefaults }
  beautifyOpen = false
  translatePrefs: TranslateSettings = { ...translateDefaults }
  turn = 0
  flipX = false
  flipY = false
  beginCaptureTool(recording = false) {
    if (
      !this.region ||
      this.pin ||
      this.busy ||
      this.gesture ||
      this.long ||
      this.scrolling ||
      this.recording
    )
      return
    this.finishText()
    this.stopProbe()
    this.reading = this.translating = this.scanning = false
    this.beautifyOpen = false
    this.menu = undefined
    this.panel = false
    if (recording) this.recording = true
    else this.scrolling = true
    this.render()
  }
  endRefresh?: (capture: boolean) => void
  async refresh(hold = false) {
    if (
      this.pin ||
      this.long ||
      this.scrolling ||
      this.recording ||
      this.busy ||
      this.closing ||
      this.gesture ||
      this.typing ||
      this.reading ||
      this.translating ||
      this.scanning
    )
      return
    const { id, regions } = this.scene
    const request = (phase: 'peek' | 'read' | 'apply' | 'cancel') =>
      invoke<Scene | null>('refresh_shot', { id, phase })
    // Listen before the first IPC round trip: a tap can end while the native
    // compositor is still removing the overlay.
    const released = hold
      ? new Promise<boolean>((done) => {
          this.endRefresh = done
        })
      : true
    const timer = hold ? window.setTimeout(() => this.endRefresh?.(false), 15000) : undefined
    this.busy = true
    this.panel = false
    this.stopProbe()
    this.draggingSpace = this.bypass = false
    this.render()
    let preview = false
    try {
      await request('peek')
      preview = true
      if (!(await released)) return
      this.endRefresh = undefined
      const scene = await request('read')
      if (!scene || !scene.tiles.length) throw Error('没有可用画面')
      const rasters: Raster[] = []
      for (let i = 0; i < scene.tiles.length; i++) rasters.push(await readTile(scene, i))
      await request('apply')
      preview = false
      this.scene = { ...scene, id, regions }
      this.rasters = rasters
      this.base = this.cache = this.initialRead = undefined
      this.candidates.clear()
      this.point = { x: scene.cursor[0], y: scene.cursor[1] }
      this.probe()
      this.tip('截图已刷新')
    } catch (e) {
      if (describe(e) !== 'expired') this.tip('刷新失败 · ' + describe(e))
    } finally {
      clearTimeout(timer)
      this.endRefresh = undefined
      if (preview) {
        try {
          await request('cancel')
        } catch (e) {
          if (describe(e) !== 'expired') {
            void invoke('failed', { id, message: describe(e) })
            this.release()
          }
        }
      }
      this.busy = false
      this.render()
    }
  }
  dismissEditor() {
    if (this.busy) return
    if (this.long) {
      this.long.back()
      return
    }
    void this.close()
  }
  async page(index: number) {
    const doc = this.long
    if (!doc || this.busy || this.gesture || index < 0 || index >= doc.parts || index === doc.page)
      return
    this.finishText()
    this.busy = true
    this.render()
    try {
      await doc.load(index)
      this.rasters = [doc.current]
      this.selected = undefined
    } catch (e) {
      this.tip(e)
    } finally {
      this.busy = false
      this.render()
    }
  }
  quickRead?: 'copy' | 'select'
  readTicket?: Promise<number>
  prepared = false
  initialRead?: { items: Mark[]; promise: Promise<Line[]> }
  cache?: { area: string; items: Mark[]; lines: Line[] }
  savedRevision = 0
  release: () => void
  render: () => void
  point: Point
  region?: Rect
  recentIndex = -1
  cycleRegion(reverse: boolean) {
    const list = this.scene.regions ?? []
    this.stopProbe()
    if (!list.length) {
      this.tip('当前屏幕布局没有可复用的选区，请拖动框选')
      return
    }
    this.recentIndex =
      this.recentIndex < 0
        ? reverse
          ? list.length - 1
          : 0
        : (this.recentIndex + (reverse ? -1 : 1) + list.length) % list.length
    this.region = { ...list[this.recentIndex] }
    this.levels = []
    this.tip(
      '最近选区 ' +
        (this.recentIndex + 1) +
        ' / ' +
        list.length +
        (list.length > 1 ? ' · R 上一个　Shift+R 下一个' : ''),
    )
  }
  history: History
  selected?: number
  gesture?: Gesture
  draft?: Mark
  typing?: Mark
  tool: Tool = 'select'
  favorites: Tool[]
  dragStart?: Point
  lastWheel?: { id: number; time: number }
  presets: ToolPrefs = {}
  panel = false
  hideBar = false
  menu?: Point
  draggingSpace = false
  busy = false
  closing = false
  pin: boolean
  edit: boolean
  zoom: number
  opacity: number
  normal: number
  compact: boolean
  pass = false
  notice = ''
  messageTimer?: number
  seq = 0
  redraw = 0
  dock?: Point
  base?: { key: string; canvas: HTMLCanvasElement }
  constructor(props: Props, render: () => void) {
    const { scene: s, rasters, prefs, release } = props
    this.scene = s
    this.rasters = rasters
    this.release = release
    this.render = render
    this.pin = s.pin
    this.long = props.long
    this.edit = !s.pin
    this.snap = prefs.snap
    this.controls = !prefs.window_only
    this.favorites = prefs.tools?.length ? prefs.tools : defaultTools
    this.space = s.pin ? s.tiles[0].bounds : s.bounds
    this.point = s.pin ? { x: 0, y: 0 } : { x: s.cursor[0], y: s.cursor[1] }
    this.region = s.pin || this.long ? this.space : undefined
    this.history = s.model?.history ?? empty()
    this.normal = s.model?.normal ?? this.space.w
    this.zoom = s.model?.zoom ?? s.bounds.w / this.normal
    this.opacity = s.model?.opacity ?? 1
    this.compact = s.model?.compact ?? false
    this.turn = ((s.model?.turn ?? 0) % 4 + 4) % 4
    this.flipX = !!s.model?.flipX
    this.flipY = !!s.model?.flipY
    this.translatePrefs = { ...translateDefaults, ...(prefs.translate ?? {}) }
    this.seq = Math.max(0, ...this.history.items.map((m) => m.id))
    try {
      this.presets = JSON.parse(localStorage.getItem('tools-v1') ?? '{}') ?? {}
    } catch {}
    try {
      const savedBeautify = JSON.parse(localStorage.getItem('beautify-v1') ?? 'null')
      if (savedBeautify && typeof savedBeautify === 'object') {
        this.beautify = { ...beautifyDefaults, ...savedBeautify, enabled: false }
      }
    } catch {}
  }
  get current() {
    return this.history.items.find((m) => m.id === this.selected)
  }
  get activeTool() {
    return this.current?.kind ?? this.tool
  }
  get style(): Style {
    const kind = this.activeTool
    return (
      this.current ??
      this.presets[kind] ?? {
        color: kind === 'highlighter' ? colors[2] : kind === 'cover' ? colors[6] : colors[0],
        size: kind === 'text' ? 5 : 3,
      }
    )
  }
  get area() {
    if (this.region) return this.region
    const candidate = this.levels[this.level]
    if (!this.bypass && candidate && contains(candidate, this.point)) return candidate
    return target(this.scene, this.point, this.snap && !this.bypass)
  }
  stopProbe() {
    ++this.pointerSeq
    clearTimeout(this.probeTimer)
  }
  probe() {
    this.stopProbe()
    this.levels = []
    this.level = 0
    if (this.pin || this.region || this.gesture || this.bypass || !this.controls || !this.snap)
      return
    const { x, y } = this.point,
      seq = this.pointerSeq
    if (!this.scene.windows.some((r) => contains(r, this.point))) return
    const key = Math.round(x) + ',' + Math.round(y)
    const cached = this.candidates.get(key)
    if (cached) {
      this.levels = cached
      return
    }
    this.probeTimer = window.setTimeout(() => {
      const started = performance.now()
      void invoke<Rect[]>('snap_controls', {
        id: this.scene.id,
        x: Math.round(x),
        y: Math.round(y),
      })
        .then((items) => {
          if (
            !items?.length ||
            this.region ||
            this.gesture ||
            seq !== this.pointerSeq ||
            performance.now() - started > 240
          )
            return
          this.levels = [...items, target(this.scene, this.point, true)]
          if (this.candidates.size >= 64)
            this.candidates.delete(this.candidates.keys().next().value!)
          this.candidates.set(key, this.levels)
          this.frame()
        })
        .catch(() => {
          /* A window remains selectable without accessibility. */
        })
    }, 58)
  }
  toggleRead(quick?: 'copy' | 'select') {
    if (this.busy || this.gesture || this.closing) return
    this.finishText()
    if (!this.region) this.region = this.area
    this.stopProbe()
    this.selected = undefined
    this.panel = false
    this.beautifyOpen = false
    this.translating = false
    this.scanning = false
    this.menu = undefined
    this.draggingSpace = false
    this.reading = !this.reading
    this.quickRead = this.reading ? quick : undefined
    this.readTicket =
      this.quickRead === 'copy' ? (this.long?.takeTicket() ?? reserveCopy()) : undefined
    if (this.compact) this.toggleCompact()
    this.render()
  }
  toggleTranslate() {
    if (this.busy || this.gesture || this.closing || this.scrolling || this.recording) return
    this.finishText()
    if (!this.region) this.region = this.area
    this.stopProbe()
    this.selected = undefined
    this.panel = false
    this.beautifyOpen = false
    this.reading = false
    this.scanning = false
    this.menu = undefined
    this.draggingSpace = false
    this.translating = !this.translating
    if (this.compact && this.translating) this.toggleCompact()
    this.render()
  }
  toggleScan() {
    if (this.busy || this.gesture || this.closing || this.scrolling || this.recording) return
    this.finishText()
    if (!this.region) this.region = this.area
    this.stopProbe()
    this.selected = undefined
    this.panel = false
    this.beautifyOpen = false
    this.reading = false
    this.translating = false
    this.menu = undefined
    this.draggingSpace = false
    this.scanning = !this.scanning
    if (this.compact && this.scanning) this.toggleCompact()
    this.render()
  }
  toggleBeautifyPanel() {
    if (this.pin || this.long) return
    this.panel = false
    this.beautifyOpen = !this.beautifyOpen
    if (this.beautifyOpen && !this.beautify.enabled) {
      this.patchBeautify({ enabled: true })
      return
    }
    this.render()
  }
  patchBeautify(patch: Partial<Beautify>) {
    this.beautify = { ...this.beautify, ...patch }
    try {
      const { enabled: _, ...persist } = this.beautify
      localStorage.setItem('beautify-v1', JSON.stringify(persist))
    } catch {}
    this.render()
  }
  rotatePin() {
    if (!this.pin || this.busy) return
    this.finishText()
    this.menu = undefined
    this.turn = (this.turn + 1) % 4
    this.cache = undefined
    const rotated = this.turn % 2 === 1
    const ratio = this.space.h / Math.max(1, this.space.w)
    const baseW = rotated ? this.normal * ratio : this.normal
    this.resize(baseW * this.zoom)
    this.tip(this.turn === 0 ? '已复原方向' : `旋转 ${this.turn * 90}°`)
    this.render()
  }
  flipPin(axis: 'x' | 'y') {
    if (!this.pin || this.busy) return
    this.finishText()
    this.menu = undefined
    if (axis === 'x') this.flipX = !this.flipX
    else this.flipY = !this.flipY
    this.cache = undefined
    this.tip(axis === 'x' ? '已水平翻转' : '已垂直翻转')
    this.render()
  }
  flattened(includeBeautify = true) {
    const base = this.original()
    let image = base
    if (this.history.items.length) {
      image = document.createElement('canvas')
      paint(image, base, this.long?.current.tile.bounds ?? this.area, this.history.items)
    }
    if (this.pin && (this.turn || this.flipX || this.flipY)) {
      image = transformCanvas(image, this.turn, this.flipX, this.flipY)
    }
    if (includeBeautify && !this.pin && !this.long && this.beautify.enabled) {
      image = beautifyCanvas(image, this.beautify, scaleFor(this.scene, this.area))
    }
    return image
  }
  checkpoint = () => {
    if (!this.pin || this.closing) return
    void invoke('checkpoint', {
      id: this.scene.id,
      model: packPin(this.model()),
      revision: ++this.savedRevision,
    }).catch((e) => {
      if (describe(e) !== 'expired') this.tip(e)
    })
  }
  get items() {
    const d = this.draft
    let list = this.history.items
    if (this.typing) list = list.filter((m) => m.id !== this.typing!.id)
    if (!d) return list
    return this.gesture?.mode === 'draw' ? [...list, d] : list.map((m) => (m.id === d.id ? d : m))
  }
  get k() {
    if (this.long) return this.long.scale
    const denom = this.pin && this.turn % 2 === 1 ? this.space.h : this.space.w
    return innerWidth / Math.max(1, denom)
  }
  view(p: Point) {
    if (this.long) {
      const o = this.long.origin
      return { x: o.x + p.x * this.k, y: o.y + p.y * this.k }
    }
    if (this.pin && (this.turn || this.flipX || this.flipY)) {
      const u = (p.x - this.space.x) / Math.max(1, this.space.w)
      const v = (p.y - this.space.y) / Math.max(1, this.space.h)
      const mapped = transformUnit(u, v, this.turn, this.flipX, this.flipY)
      return { x: mapped.u * innerWidth, y: mapped.v * innerHeight }
    }
    return {
      x: (p.x - this.space.x) * this.k,
      y: ((p.y - this.space.y) * innerHeight) / this.space.h,
    }
  }
  viewRect(r: Rect) {
    return rect(this.view(r), this.view(end(r)))
  }
  locate(e: { clientX: number; clientY: number }) {
    if (this.long) return this.long.locate({ x: e.clientX, y: e.clientY })
    if (this.pin && (this.turn || this.flipX || this.flipY)) {
      const u = clamp(e.clientX / Math.max(1, innerWidth), 0, 1)
      const v = clamp(e.clientY / Math.max(1, innerHeight), 0, 1)
      const mapped = inverseTransformUnit(u, v, this.turn, this.flipX, this.flipY)
      return {
        x: this.space.x + Math.round(mapped.u * this.space.w),
        y: this.space.y + Math.round(mapped.v * this.space.h),
      }
    }
    return {
      x: this.space.x + Math.round(clamp(e.clientX / innerWidth, 0, 1) * this.space.w),
      y: this.space.y + Math.round(clamp(e.clientY / innerHeight, 0, 1) * this.space.h),
    }
  }
  frame = () => {
    if (!this.redraw)
      this.redraw = requestAnimationFrame(() => {
        this.redraw = 0
        this.render()
      })
  }
  tip = (value: unknown) => {
    this.notice = describe(value)
    clearTimeout(this.messageTimer)
    this.render()
    this.messageTimer = window.setTimeout(() => {
      this.notice = ''
      this.render()
    }, 2100)
  }
  original() {
    const r = this.area,
      key = [r.x, r.y, r.w, r.h].join()
    if (this.pin || this.long) return this.rasters[0].canvas
    if (this.base?.key !== key) this.base = { key, canvas: baseImage(this.scene, this.rasters, r) }
    return this.base.canvas
  }
  model(): PinModel {
    return {
      history: this.history,
      opacity: this.opacity,
      zoom: this.zoom,
      normal: this.normal,
      compact: this.compact,
      ...(this.turn ? { turn: this.turn } : {}),
      ...(this.flipX ? { flipX: true } : {}),
      ...(this.flipY ? { flipY: true } : {}),
    }
  }
  async close() {
    if (this.closing || this.busy) return
    this.finishText()
    this.stopProbe()
    this.closing = true
    try {
      await invoke('dismiss', { id: this.scene.id, model: this.pin ? packPin(this.model()) : null })
      this.release()
    } catch (e) {
      if (describe(e) === 'expired') this.release()
      else {
        this.closing = false
        this.tip(e)
      }
    }
  }
  async publish(action: Action, part = false) {
    if (this.busy || this.closing || this.gesture) return
    this.finishText()
    const doc = this.long
    if (doc && doc.parts > 1 && (action === 'copy' || action === 'pin') && !part) {
      doc.confirm = action
      this.render()
      return
    }
    this.busy = true
    this.menu = undefined
    this.render()
    try {
      let msg: string
      if (doc && doc.parts > 1 && (action === 'save' || action === 'quick')) {
        msg = await doc.save(action, this.history.items, this.render)
      } else {
        const r = doc?.current.tile.bounds ?? this.area
        const beautified = !this.pin && !doc && this.beautify.enabled
        const at = doc
          ? { ...r, x: doc.monitor.x, y: doc.monitor.y }
          : beautified
            ? {
                x: r.x - this.beautify.padding,
                y: r.y - this.beautify.padding,
                w: r.w + this.beautify.padding * 2,
                h: r.h + this.beautify.padding * 2,
              }
            : r
        const model =
          action === 'pin'
            ? {
                history: part || beautified ? empty() : localize(this.history, r),
                opacity: 1,
                normal: at.w,
                compact: false,
                zoom: 1,
              }
            : undefined
        const ticket = action === 'copy' ? (doc?.takeTicket() ?? reserveCopy()) : undefined
        const image = model && !part && !beautified ? this.original() : this.flattened()
        msg = await output(this.scene, action, at, image, model, ticket)
      }
      this.busy = false
      if (part && msg) this.tip(action === 'pin' ? '本段已贴到桌面' : '已复制当前分段')
      else if (msg && !this.pin) await this.close()
      else if (msg) this.tip(action === 'copy' ? msg : '已保存')
    } catch (e) {
      if (describe(e) !== 'expired') this.tip(e)
    } finally {
      this.busy = false
      this.render()
    }
  }
  async copyColor(rgb: boolean) {
    const sample = pixel(this.rasters, this.point)
    if (!sample) return
    try {
      await invoke('copy_color', {
        id: this.scene.id,
        ticket: await reserveCopy(),
        value: rgb ? sample.rgb : sample.hex,
      })
      if (!this.region) await this.close()
      else this.tip('已复制颜色')
    } catch (e) {
      if (describe(e) !== 'expired') this.tip(e)
    }
  }
  choose(tool: Tool) {
    this.recentIndex = -1
    this.finishText()
    this.selected = undefined
    this.tool = tool
    this.panel = false
    this.menu = undefined
    this.hideBar = false
    this.render()
  }
  update(list: Mark[]) {
    this.history = commit(this.history, list)
    this.render()
  }
  replace(m: Mark) {
    this.update(this.history.items.map((item) => (item.id === m.id ? m : item)))
  }
  change(patch: Partial<Style>, wheel = false) {
    const kind = this.activeTool
    if (kind === 'select') return
    const { size, color } = { ...this.style, ...patch }
    this.presets[kind] = { size, color }
    try {
      localStorage.setItem('tools-v1', JSON.stringify(this.presets))
    } catch {}
    if (this.current) {
      const m = { ...this.current, size, color }
      if (m.kind === 'text') this.measure(m)
      if (
        wheel &&
        this.lastWheel?.id === m.id &&
        performance.now() - this.lastWheel.time < 350 &&
        !this.history.after.length
      ) {
        this.history = {
          ...this.history,
          items: this.history.items.map((item) => (item.id === m.id ? m : item)),
        }
      } else this.replace(m)
      this.lastWheel = wheel ? { id: m.id, time: performance.now() } : undefined
    }
    this.render()
  }
  undo(redo = false) {
    this.finishText()
    this.history = back(this.history, redo)
    this.selected = undefined
    this.render()
  }
  remove() {
    const id = this.selected
    if (id === undefined) return
    this.selected = undefined
    this.update(this.history.items.filter((m) => m.id !== id))
  }
  measure(m: Mark) {
    const { w, h } = textRect(m.text || '', textSize(m))
    m.b = plus(m.a, { x: w, y: h })
  }
  finishText(cancel = false) {
    const m = this.typing
    if (!m) return
    this.typing = undefined
    const existing = this.history.items.find((o) => o.id === m.id)
    if (!cancel && m.text?.trim() && m.text !== existing?.text) {
      this.measure(m)
      this.selected = m.id
      if (existing) this.replace(m)
      else this.update([...this.history.items, m])
    }
    this.render()
  }
  find(p: Point) {
    if (!this.region || !contains(this.region, p)) return
    for (let i = this.history.items.length - 1; i >= 0; i--) {
      const m = this.history.items[i]
      if (hit(m, p, 4 / this.k)) return m
    }
  }
  edge(p: Point) {
    return !this.long && !this.pin && this.region
      ? handles(this.region).find(([, v]) => distance(p, v) * this.k < 7)?.[0]
      : undefined
  }
  endpoint(p: Point) {
    const m = this.current
    if (m && ['line', 'arrow'].includes(m.kind)) {
      if (distance(m.a, p) * this.k < 8) return 'a'
      if (distance(m.b, p) * this.k < 8) return 'b'
    }
  }
  get cursor() {
    if (this.busy) return 'progress'
    if (this.long && this.dragStart) return 'grabbing'
    if (!this.edit || this.draggingSpace) return 'grab'
    if (this.endpoint(this.point)) return 'crosshair'
    const edge = this.edge(this.point)
    if (edge) return edge + '-resize'
    if (this.find(this.point)) return 'move'
    if (!this.region || !contains(this.region, this.point)) return 'crosshair'
    return this.tool === 'select' ? 'move' : this.tool === 'text' ? 'text' : 'crosshair'
  }

  down(e: React.PointerEvent<HTMLElement>) {
    if (this.busy || this.closing || this.gesture) return
    if (!this.pin && !document.hasFocus()) void win.setFocus().catch(() => {})
    if (e.button === 1 && this.pin && !this.edit && !this.reading) {
      e.preventDefault()
      this.menu = undefined
      this.scale(1)
      return
    }
    if (e.button === 2) {
      if (this.pin) {
        if (e.shiftKey) {
          this.toggleRead('copy')
          return
        }
        this.menu = { x: e.clientX, y: e.clientY }
        this.render()
      } else this.cancel()
      return
    }
    if (e.button !== 0) return
    this.recentIndex = -1
    if (!this.region) this.bypass = e.altKey
    e.preventDefault()
    if (this.menu) {
      this.menu = undefined
      this.render()
      return
    }
    if (this.typing) {
      this.finishText()
      return
    }
    this.panel = false
    this.stopProbe()
    const p = (this.point = this.locate(e)),
      r = this.area
    if (
      this.long &&
      !contains(this.viewRect(this.long.current.tile.bounds), { x: e.clientX, y: e.clientY })
    )
      return
    if (this.pin && (!this.edit || this.draggingSpace)) {
      this.dragStart = { x: e.clientX, y: e.clientY }
      e.currentTarget.setPointerCapture(e.pointerId)
      return
    }
    e.currentTarget.setPointerCapture(e.pointerId)
    const edge = this.edge(p),
      endpoint = this.endpoint(p)
    const found = this.find(p)
    const initial = { start: p, region: r }
    if (endpoint && !this.draggingSpace)
      this.gesture = { ...initial, mode: endpoint, mark: this.current }
    else if (edge && !this.draggingSpace) {
      this.gesture = { ...initial, mode: 'edge', edge }
      this.selected = undefined
    } else if (!this.region || !contains(r, p)) {
      if (this.pin) return
      this.gesture = {
        ...initial,
        mode: 'new',
        region: this.region ? target(this.scene, p, this.snap && !e.altKey) : r,
      }
      this.selected = undefined
      this.dock = undefined
    } else if (found && !this.draggingSpace && !e.altKey) {
      this.selected = found.id
      this.gesture = { ...initial, mode: 'translate', mark: found }
    } else if (this.tool === 'select' || this.draggingSpace) {
      this.selected = undefined
      if (this.long) this.dragStart = { x: e.clientX, y: e.clientY }
      else if (!this.pin) this.gesture = { ...initial, mode: 'move' }
    } else {
      this.selected = undefined
      const mark: Mark = { ...this.style, id: ++this.seq, a: p, b: p, kind: this.tool }
      if (this.tool === 'number') {
        mark.text = String(
          1 +
            Math.max(
              0,
              ...this.history.items.filter((m) => m.kind === 'number').map((m) => Number(m.text)),
            ),
        )
        this.selected = mark.id
        this.update([...this.history.items, mark])
      } else if (this.tool === 'text') {
        mark.text = ''
        this.typing = mark
      } else {
        if (this.tool === 'pen' || this.tool === 'highlighter') mark.points = [p]
        this.gesture = { ...initial, mode: 'draw', mark }
        this.draft = mark
      }
    }
    this.render()
  }
  move(e: { clientX: number; clientY: number; shiftKey: boolean }) {
    if (this.busy || this.closing) return
    if (this.dragStart) {
      if (this.long) {
        this.long.move(this.dragStart.x - e.clientX, this.dragStart.y - e.clientY)
        this.dragStart = { x: e.clientX, y: e.clientY }
        this.frame()
        return
      }
      if (distance(this.dragStart, { x: e.clientX, y: e.clientY }) >= 3) {
        this.dragStart = undefined
        void win.startDragging().catch(this.tip)
      }
      return
    }
    const previous = this.point
    const p = (this.point = this.locate(e)),
      g = this.gesture
    if (!g) {
      if (
        !this.region &&
        (p.x !== previous.x || p.y !== previous.y) &&
        !(this.levels.length && contains(this.levels[0], p) && this.level > 0)
      )
        this.probe()
      if (this.edit) this.frame()
      return
    }
    const d = diff(p, g.start)
    switch (g.mode) {
      case 'new': {
        const box = rect(g.start, p)
        this.region = box.w && box.h && distance(p, g.start) * this.k > 3 ? box : g.region
        break
      }
      case 'move':
        this.region = offset(g.region, d, this.space)
        break
      case 'edge':
        this.region = resize(
          g.region,
          g.edge!,
          {
            x: p.x + g.region.x - Math.floor(g.region.x),
            y: p.y + g.region.y - Math.floor(g.region.y),
          },
          this.space,
        )
        break
      case 'translate':
        this.draft = translate(g.mark!, d)
        break
      case 'a':
      case 'b':
        this.draft = { ...g.mark!, [g.mode]: p }
        break
      case 'draw': {
        let b = p
        if (e.shiftKey) {
          const m = g.mark!
          if (['line', 'arrow'].includes(m.kind)) {
            const angle = (Math.round((Math.atan2(d.y, d.x) * 4) / Math.PI) * Math.PI) / 4,
              len = Math.hypot(d.x, d.y)
            b = plus(g.start, {
              x: Math.round(Math.cos(angle) * len),
              y: Math.round(Math.sin(angle) * len),
            })
          } else if (['rect', 'ellipse'].includes(m.kind)) {
            const size = Math.max(Math.abs(d.x), Math.abs(d.y))
            b = plus(g.start, { x: (Math.sign(d.x) || 1) * size, y: (Math.sign(d.y) || 1) * size })
          }
        }
        const points = g.mark!.points
        if (points && distance(points[points.length - 1], b) > 0.5) points.push(b)
        this.draft = { ...g.mark!, b }
        break
      }
    }
    this.frame()
  }
  up(e: React.PointerEvent<HTMLElement>) {
    this.dragStart = undefined
    const g = this.gesture
    if (!g) return
    this.move(e)
    const draft = this.draft
    this.draft = undefined
    this.gesture = undefined
    if (draft) {
      if (g.mode === 'draw') {
        if (draft.points || distance(draft.a, draft.b) > 1) {
          this.selected = draft.id
          this.update([...this.history.items, draft])
        }
      } else if (distance(g.start, this.point) > 0) this.replace(draft)
    }
    this.render()
  }
  double(e: React.MouseEvent) {
    if (this.busy || this.typing) return
    if (this.pin && !this.edit && e.shiftKey) return this.toggleCompact()
    const m = this.find(this.locate(e))
    if (m?.kind === 'text') {
      this.edit = true
      this.selected = m.id
      this.typing = { ...m }
      this.render()
    } else if (this.pin && !this.edit) this.scale(1)
    else if (this.region && !m) void this.publish('copy')
  }
  cancel() {
    if (this.busy) return
    if (this.typing) {
      this.finishText(true)
      return
    }
    if (this.menu) this.menu = undefined
    else if (this.beautifyOpen) this.beautifyOpen = false
    else if (this.panel) this.panel = false
    else if (this.gesture) {
      this.region = this.gesture.mode === 'new' ? undefined : this.gesture.region
      this.gesture = undefined
      this.draft = undefined
    } else if (this.pin && this.edit) {
      this.edit = false
      this.selected = undefined
      this.tool = 'select'
    } else if (this.tool !== 'select' || this.selected !== undefined) {
      this.choose('select')
    } else if (this.long) this.dismissEditor()
    else if (!this.pin && this.region && !this.history.items.length) this.region = undefined
    else void this.close()
    this.render()
  }
  resize(width: number, at?: Point) {
    const rotated = this.pin && this.turn % 2 === 1
    void option(
      'resize',
      width,
      at ? at.x / innerWidth : 0.5,
      at ? at.y / innerHeight : 0.5,
      rotated ? true : undefined,
    ).catch(this.tip)
  }
  scale(value: number, at?: Point) {
    this.compact = false
    const ratio = this.pin && this.turn % 2 === 1 ? this.space.h / Math.max(1, this.space.w) : 1
    const baseW = this.normal * ratio
    this.zoom = clamp(
      value,
      Math.min(1, Math.max(24 / baseW, 0.04)),
      Math.min(12, 16384 / baseW),
    )
    this.resize(baseW * this.zoom, at)
    this.tip(Math.round(this.zoom * 100) + '%')
  }
  toggleCompact() {
    this.compact = !this.compact
    this.menu = undefined
    const ratio = this.pin && this.turn % 2 === 1 ? this.space.h / Math.max(1, this.space.w) : 1
    const baseW = this.normal * ratio
    this.resize(
      this.compact ? Math.min(160, Math.max(56, Math.round(baseW * 0.35))) : baseW * this.zoom,
    )
    this.render()
  }
  toggleEdit() {
    this.finishText()
    this.edit = !this.edit
    this.menu = undefined
    this.panel = false
    this.dock = undefined
    if (!this.edit) {
      this.selected = undefined
      this.tool = 'select'
    } else if (this.compact) this.toggleCompact()
    this.render()
  }
  hide() {
    this.menu = undefined
    this.render()
    void managePin(this.scene.id, 'hide').catch(this.tip)
  }
  async through() {
    try {
      await option('pass', 1)
      this.menu = undefined
      this.tip('已穿透 · 从托盘找回贴图')
    } catch (e) {
      this.tip(e)
    }
  }
  wheel = (e: WheelEvent) => {
    if (this.scrolling || this.recording || this.translating || this.scanning) return
    if (e.target instanceof Element && e.target.closest('.readbar, .pin-menu, .beautify-panel')) return
    e.preventDefault()
    if (this.busy || this.gesture || this.typing || this.long?.confirm) return
    if (this.long) {
      const doc = this.long
      const step = (e.deltaY || e.deltaX) * (e.deltaMode ? 32 : 1)
      if (e.ctrlKey || e.metaKey) doc.zoom({ x: e.clientX, y: e.clientY }, step)
      else if (e.shiftKey) doc.move(doc.horizontal ? 0 : step, doc.horizontal ? step : 0)
      else doc.pan(step)
      this.frame()
      return
    }
    if (!e.deltaY) return
    const d = e.deltaY < 0 ? 1 : -1
    if (!this.region && this.levels.length && !this.bypass) {
      this.level = clamp(this.level + d, 0, this.levels.length - 1)
      this.render()
      return
    }
    if (this.pin && (e.ctrlKey || e.metaKey)) {
      this.opacity = clamp(Math.round(this.opacity * 20 + d) / 20, 0.1, 1)
      this.tip('不透明度 ' + Math.round(this.opacity * 100) + '%')
    } else if (this.edit && !this.reading && this.activeTool !== 'select')
      this.change({ size: clamp(this.style.size + d, 1, 28) }, true)
    else if (this.pin)
      this.scale(Math.round(this.zoom * 100 + d * (e.altKey ? 1 : 10)) / 100, {
        x: e.clientX,
        y: e.clientY,
      })
  }
  key = (e: KeyboardEvent) => {
    if (this.scrolling || this.recording || this.translating || this.scanning) return
    if (this.long?.confirm) {
      if (e.key === 'Escape') {
        this.long.confirm = undefined
        this.render()
      }
      return
    }
    if (
      e.isComposing ||
      e.keyCode === 229 ||
      e.target instanceof HTMLTextAreaElement ||
      e.target instanceof HTMLInputElement
    )
      return
    const k = e.key.toLowerCase(),
      mod = e.ctrlKey || e.metaKey
    if (this.reading) return
    if (this.endRefresh) {
      if (k === 'f5' && e.type === 'keyup') this.endRefresh(true)
      else if (k === 'escape') this.endRefresh(false)
      e.preventDefault()
      return
    }
    if (k === 'f5' && !mod && !e.altKey && !e.shiftKey && !this.pin && !this.long) {
      if (e.type === 'keydown' && !e.repeat) void this.refresh(true)
      e.preventDefault()
      return
    }
    if (k === 'alt' && !this.pin) {
      this.bypass = e.type === 'keydown'
      if (!this.region) this.probe()
      this.render()
      e.preventDefault()
      return
    }
    if (e.type === 'keyup') {
      if (k === ' ') {
        this.draggingSpace = false
        this.render()
      }
      return
    }
    if (this.busy) return
    if (k === 'escape') {
      if (this.gesture || this.menu || this.panel || this.beautifyOpen || (this.pin && this.edit))
        this.cancel()
      else this.dismissEditor()
      return
    }
    if (this.gesture) return
    if (this.pin && !this.edit && !mod && !e.altKey) {
      if (k.startsWith('arrow')) {
        e.preventDefault()
        return nudgePin(e, this.tip)
      }
      if ((k === 'b' && !e.shiftKey) || k === 'r') {
        e.preventDefault()
        if (!e.repeat) k === 'b' ? this.hide() : this.toggleCompact()
        return
      }
    }
    if (this.long && (k === 'pageup' || k === 'pagedown')) {
      const d = k === 'pageup' ? -1 : 1
      if (this.long.parts > 1) void this.page(this.long.page + d)
      else {
        this.long.pan(d * (this.long.horizontal ? innerWidth : innerHeight) * 0.7)
        this.render()
      }
      e.preventDefault()
      return
    }
    if (
      k === 'r' &&
      !mod &&
      !e.altKey &&
      !this.pin &&
      !this.long &&
      (!this.region || this.recentIndex >= 0) &&
      !this.history.items.length
    ) {
      if (!e.repeat) this.cycleRegion(e.shiftKey)
      e.preventDefault()
      return
    }
    if (k === ' ') {
      this.draggingSpace = true
      this.render()
      e.preventDefault()
      return
    }
    if ((k === 'l' || k === 'g') && !mod && !e.repeat && !this.pin && !this.long)
      this.beginCaptureTool(k === 'g')
    else if ((k === 'q' || (e.altKey && e.code === 'KeyQ')) && (!mod || e.altKey) && !e.repeat)
      this.toggleTranslate()
    else if (k === 'o' && !mod && !e.repeat) this.toggleRead()
    else if (this.pin && mod && k === 'r' && !e.repeat) this.rotatePin()
    else if (this.pin && mod && k === 'a') this.toggleRead('select')
    else if (this.pin && !mod && e.shiftKey && k === 'c') this.toggleRead('copy')
    else if (k === 'tab' && this.edit && this.region) {
      this.hideBar = !this.hideBar
      this.panel = false
      this.render()
    } else if (k === 'enter' || (mod && k === 'c')) void this.publish('copy')
    else if (mod && k === 's') void this.publish(e.shiftKey ? 'quick' : 'save')
    else if (mod && k === 't' && !this.pin) void this.publish('pin')
    else if (mod && k === 'a' && !this.pin && !this.long) {
      this.recentIndex = -1
      const monitor = target(this.scene, this.point, false)
      this.region =
        this.region && JSON.stringify(this.region) === JSON.stringify(monitor)
          ? this.space
          : monitor
      this.render()
    } else if (mod && ['z', 'y'].includes(k)) this.undo(k === 'y' || e.shiftKey)
    else if (!mod && k === 'c' && !this.pin) void this.copyColor(e.shiftKey)
    else if (k === 'delete' || k === 'backspace') this.remove()
    else if (k.startsWith('arrow')) {
      this.recentIndex = -1
      const step =
        (e.shiftKey ? 10 : 1) / scaleFor(this.scene, this.region ?? { ...this.point, w: 1, h: 1 })
      const d = {
        x: k === 'arrowleft' ? -step : k === 'arrowright' ? step : 0,
        y: k === 'arrowup' ? -step : k === 'arrowdown' ? step : 0,
      }
      if (this.current) this.replace(translate(this.current, d))
      else if (this.region && !this.pin) this.region = offset(this.region, d, this.space)
      else if (!this.pin) this.point = offset({ ...this.point, w: 1, h: 1 }, d, this.space)
      if (!this.region) this.probe()
      this.render()
    } else if (this.pin && (k === 'e' || (mod && k === 't'))) this.toggleEdit()
    else if (this.pin && k === '0') this.scale(1)
    else if (this.region && !mod && bindings[k]) {
      this.edit = true
      this.choose(bindings[k]!)
    } else return
    e.preventDefault()
  }
}
