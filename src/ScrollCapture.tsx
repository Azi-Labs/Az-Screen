import { useEffect, useRef, useState, type ComponentType } from 'react'
import { invoke } from '@tauri-apps/api/core'
import {
  ArrowDownUp,
  ArrowLeftRight,
  Check,
  ChevronsDown,
  Copy,
  Crop,
  Download,
  Pause,
  PenLine,
  Pin,
  Play,
  RotateCcw,
  ScanText,
  Undo2,
  X,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react'
import { command, describe, reserveCopy } from './bridge'
import { type Rect, type Settings } from './model'
import { LongImage, dimensions, type Progress, type Finish } from './longImage'
import type { Session, Props } from './session'
import './scroll.css'

function layout(s: Session) {
  const r = s.area,
    x = Math.round(r.x),
    y = Math.round(r.y)
  const area = { x, y, w: Math.round(r.x + r.w) - x, h: Math.round(r.y + r.h) - y }
  const d = s.scene.displays.find(
    (m) => m.x <= x && m.y <= y && x + area.w <= m.x + m.w && y + area.h <= m.y + m.h,
  )
  if (!d) throw Error('长截图需要在同一块显示器内，请调整选区')
  if (Math.min(area.w, area.h) < 48) throw Error('请扩大滚动区域，至少选择 48 × 48')
  const px = (n: number) => Math.ceil(n / s.k)
  const right = d.x + d.w - x - area.w,
    left = x - d.x,
    top = y - d.y,
    bottom = d.y + d.h - y - area.h
  const width = Math.min(px(208), Math.max(left, right) - px(12))
  const height = Math.min(px(142), Math.max(top, bottom) - px(12))
  let dock: Rect
  if (width >= px(158) || (height < px(74) && width >= px(82))) {
    const h = Math.min(d.h - px(20), px(624))
    dock = {
      x: right >= left ? x + area.w + px(6) : x - width - px(6),
      y: Math.max(d.y + px(6), Math.min(y, d.y + d.h - h - px(6))),
      w: width,
      h,
    }
  } else if (height >= px(64)) {
    const w = Math.min(px(900), d.w - px(20))
    dock = {
      x: d.x + Math.floor((d.w - w) / 2),
      y: bottom >= top ? y + area.h + px(6) : y - height - px(6),
      w,
      h: height,
    }
  } else throw Error('请缩小选区，在旁边或上下留出工具栏位置')
  return { area, dock, monitor: d }
}
const position = (r: Rect) => ({ left: r.x, top: r.y, width: r.w, height: r.h })
type Edges = [number, number]
function Preview({ p, id, edges }: { p: Progress; id: number; edges: Edges }) {
  const [src, show] = useState('')
  useEffect(() => {
    let live = true,
      url = ''
    void invoke<ArrayBuffer>('scroll_preview', { id, token: p.token })
      .then((data) => {
        if (!live) return
        url = URL.createObjectURL(new Blob([data], { type: 'image/png' }))
        show(url)
      })
      .catch(() => {})
    return () => {
      live = false
      if (url) URL.revokeObjectURL(url)
    }
  }, [id, p.token, p.revision])
  const [, length] = dimensions(p)
  const pos = (100 * p.pos) / length + '%',
    fraction = (100 * p.viewport) / length + '%'
  return (
    <div className="strip-preview">
      <div className="strip-image" style={{ aspectRatio: p.w + '/' + p.h }}>
        {src && <img src={src} alt="长截图预览" />}
        {edges.map(
          (n, i) =>
            n > 0 && (
              <em
                key={i}
                style={
                  p.horizontal
                    ? {
                        top: 0,
                        [i ? 'right' : 'left']: 0,
                        width: (100 * n) / length + '%',
                        height: '100%',
                      }
                    : {
                        left: 0,
                        [i ? 'bottom' : 'top']: 0,
                        height: (100 * n) / length + '%',
                        width: '100%',
                      }
                }
              />
            ),
        )}
        {p.matched && (
          <i
            style={p.horizontal ? { left: pos, width: fraction } : { top: pos, height: fraction }}
          />
        )}
      </div>
    </div>
  )
}
type Prompt = 'vertical' | 'horizontal' | 'draft'
export function ScrollCapture({
  s,
  prefs,
  Editor,
}: {
  s: Session
  prefs: Settings
  Editor: ComponentType<Props>
}) {
  const [plan] = useState(() => {
    try {
      return layout(s)
    } catch (e) {
      return describe(e)
    }
  })
  const [status, update] = useState<Progress>()
  const [ask, confirm] = useState<Prompt | undefined>(s.history.items.length ? 'draft' : undefined)
  const [crop, toggle] = useState(false)
  const [edges, trim] = useState<Edges>([0, 0])
  const [doc, edit] = useState<LongImage>()
  const [error, fail] = useState('')
  const [busy, wait] = useState(false)
  const [finished, finish] = useState(false)
  const entered = useRef(false),
    cancelled = useRef(false),
    sequence = useRef(0),
    mounted = useRef(true)
  const id = s.scene.id
  const run = (kind: string, token = status?.token) =>
    invoke<Progress>('scroll_op', { id, token, kind, edges: kind === 'finish' ? edges : undefined })
  function leave() {
    s.scrolling = false
    s.render()
  }
  function back() {
    cancelled.current = true
    ++sequence.current
    if (status)
      void run('cancel')
        .then(leave)
        .catch((e) => {
          if (describe(e) !== 'expired') fail(describe(e))
        })
    else leave()
  }
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  useEffect(() => {
    if (typeof plan === 'string') {
      leave()
      s.tip(plan)
      return
    }
    if (entered.current || ask === 'draft') return
    entered.current = true
    void invoke<Progress>('scroll_start', {
      id,
      area: plan.area,
      dock: plan.dock,
      horizontal: false,
    })
      .then((p) => {
        if (cancelled.current || !mounted.current) {
          void run('cancel', p.token).catch(() => {})
          return
        }
        update(p)
      })
      .catch((e) => {
        if (mounted.current && describe(e) !== 'expired') {
          leave()
          s.tip(e)
        }
      })
  }, [ask])
  // Schedule the next sample only after the previous one has been matched.
  useEffect(() => {
    if (!status || doc || finished || busy || ask || status.paused || cancelled.current) return
    let live = true,
      timeout = 0
    const n = sequence.current
    const tick = async () => {
      try {
        const p = await run('sample')
        if (!live || n !== sequence.current || cancelled.current) return
        update(p)
        if (!p.paused) timeout = window.setTimeout(tick, 76)
      } catch (e) {
        if (live && describe(e) !== 'expired') fail(describe(e))
      }
    }
    timeout = window.setTimeout(tick, 76)
    return () => {
      live = false
      clearTimeout(timeout)
    }
  }, [status?.token, status?.paused, doc, finished, busy, ask, sequence.current])
  async function op(kind: string) {
    if (!status || busy || finished) return
    ++sequence.current
    wait(true)
    fail('')
    toggle(false)
    try {
      const p = await run(kind)
      if (mounted.current && !cancelled.current) {
        if (kind === 'vertical' || kind === 'horizontal') trim([0, 0])
        update(p)
      }
    } catch (e) {
      if (describe(e) !== 'expired') fail(describe(e))
    } finally {
      wait(false)
    }
  }
  function restart(horizontal: boolean) {
    if (!status || busy) return
    const kind = horizontal ? 'horizontal' : 'vertical'
    if (status.viewport < dimensions(status)[1]) {
      if (status.auto) void op('auto')
      confirm(kind)
    } else void op(kind)
  }
  async function done(action: Finish) {
    if (!status || busy || typeof plan === 'string') return
    ++sequence.current
    wait(true)
    fail('')
    toggle(false)
    try {
      const ticket = action === 'copy' || action === 'text' ? reserveCopy() : undefined
      const result = finished ? status : await run('finish')
      update(result)
      if (!result.finished) return
      trim([0, 0])
      finish(true)
      const next = new LongImage(s.scene, result, plan.monitor, action, back, ticket)
      if (next.parts > 1 && action === 'copy') next.takeTicket()
      await next.load(0)
      if (mounted.current && !cancelled.current) edit(next)
    } catch (e) {
      if (describe(e) !== 'expired') fail(describe(e))
    } finally {
      wait(false)
    }
  }
  useEffect(() => {
    if (doc) return
    const key = (e: KeyboardEvent) => {
      if (e.isComposing || e.repeat) return
      const k = e.key.toLowerCase(),
        mod = e.metaKey || e.ctrlKey
      if (e.target instanceof HTMLInputElement && k !== 'escape') {
        if (k === 'enter') {
          e.preventDefault()
          e.target.blur()
          toggle(false)
        }
        return
      }
      if (k === 'escape') {
        if (crop) toggle(false)
        else if (ask && ask !== 'draft') confirm(undefined)
        else back()
      } else if (ask || busy || !status) return
      else if (mod && k === 'z') void op('undo')
      else if (mod && k === 't') void done('pin')
      else if (mod && k === 's') void done(e.shiftKey ? 'quick' : 'save')
      else if (mod && k === 'c') void done('copy')
      else if (e.shiftKey && k === 'c') void done('text')
      else if (!mod && k === 'a') void op('auto')
      else if (!mod && k === 'l') void op('pause')
      else if (!mod && k === 'j') void op('start')
      else if (!mod && k === 'k') void op('end')
      else if (!mod && k === 'o') void done('ocr')
      else if (k === 'enter' || (!mod && k === 'e')) void done('edit')
      else return
      e.preventDefault()
      e.stopImmediatePropagation()
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  })
  if (typeof plan === 'string') return null
  if (doc) {
    const scene = {
      ...s.scene,
      long: true,
      model: undefined,
      bounds: doc.whole,
      tiles: [doc.current.tile],
      windows: [],
      displays: [doc.whole],
    }
    return (
      <Editor long={doc} scene={scene} rasters={[doc.current]} prefs={prefs} release={s.release} />
    )
  }
  const p = status
  const dock =
    p?.docked && !finished ? { x: 0, y: 0, w: innerWidth, h: innerHeight } : s.viewRect(plan.dock)
  const wide = dock.w > dock.h
  const anchor = s.viewRect(plan.area)
  const monitor = s.viewRect(plan.monitor)
  const cut = edges[0] + edges[1]
  if (ask === 'draft')
    return (
      <div
        className="long-dialog"
        style={{ left: monitor.x + monitor.w / 2, top: monitor.y + monitor.h / 2 }}
      >
        <strong>保留当前标注，另开长截图？</strong>
        <p>原标注会留在这张截图上。退出长截图即可返回。</p>
        <div>
          <button onClick={back}>返回</button>
          <button className="commit" onClick={() => confirm(undefined)}>
            开始长截图
          </button>
        </div>
      </div>
    )
  return (
    <>
      {!p?.docked && <div className="scroll-mask" style={position(anchor)} />}
      <section data-wide={wide} className="scroll-panel" style={position(dock)} aria-label="长截图">
        {!p ? (
          <div className="scroll-hint">正在锁定画面…</div>
        ) : (
          <>
            <header>
              <b>长截图</b>
              <span>
                {p.w - (p.horizontal ? cut : 0)} × {p.h - (p.horizontal ? 0 : cut)}
              </span>
            </header>
            <Preview p={p} id={id} edges={edges} />
            {ask ? (
              <div className="scroll-question">
                <span>清空当前拼接，从这里重新开始？</span>
                <button onClick={() => confirm(undefined)}>取消</button>
                <button
                  className="commit"
                  onClick={() => {
                    confirm(undefined)
                    void op(ask)
                  }}
                >
                  重新截取
                </button>
              </div>
            ) : (
              <>
                {!finished && (
                  <div className="scroll-tools">
                    <button
                      title={p.horizontal ? '切换为纵向' : '切换为横向'}
                      onClick={() => restart(!p.horizontal)}
                    >
                      {p.horizontal ? <ArrowLeftRight /> : <ArrowDownUp />}
                      {p.horizontal ? '横向' : '纵向'}
                    </button>
                    <button title={p.paused ? '继续  L' : '暂停  L'} onClick={() => op('pause')}>
                      {p.paused ? <Play /> : <Pause />}
                      {p.paused ? '继续' : '暂停'}
                    </button>
                    <button title="自动滚动  A" aria-pressed={p.auto} onClick={() => op('auto')}>
                      <ChevronsDown />
                      {p.auto ? '停止' : '自动'}
                    </button>
                    <button title="撤销上一段" disabled={!p.undo} onClick={() => op('undo')}>
                      <Undo2 />
                    </button>
                    <button
                      title="裁剪"
                      aria-pressed={crop || cut > 0}
                      onClick={() => {
                        if (p.auto) void op('auto')
                        toggle(!crop)
                      }}
                    >
                      <Crop />
                    </button>
                    <button title="从当前位置重截" onClick={() => restart(p.horizontal)}>
                      <RotateCcw />
                    </button>
                    {crop && (
                      <>
                        <button
                          title="裁剪开头  J"
                          disabled={!p.matched}
                          onClick={() => op('start')}
                        >
                          {p.horizontal ? '裁左' : '裁顶'} J
                        </button>
                        <button title="裁剪结尾  K" disabled={!p.matched} onClick={() => op('end')}>
                          {p.horizontal ? '裁右' : '裁底'} K
                        </button>
                        <div className="strip-edges">
                          {(p.horizontal ? ['左', '右'] : ['顶', '底']).map((name, i) => {
                            const max = p.viewport - 32 - edges[1 - i]
                            return (
                              <label key={name}>
                                {name}
                                <input
                                  type="number"
                                  aria-label={'裁去' + name + '部像素'}
                                  min={0}
                                  max={max}
                                  value={edges[i]}
                                  onFocus={(e) => e.target.select()}
                                  onChange={(e) => {
                                    const n = Math.max(
                                      0,
                                      Math.min(max, Math.trunc(e.target.valueAsNumber || 0)),
                                    )
                                    trim(i ? [edges[0], n] : [n, edges[1]])
                                  }}
                                />
                              </label>
                            )
                          })}
                          <span>px</span>
                        </div>
                      </>
                    )}
                  </div>
                )}
                <div className="scroll-hint" role="status" data-warning={!!error || !p.matched}>
                  {error ||
                    p.hint ||
                    (busy
                      ? '正在处理…'
                      : p.auto
                        ? '自动滚动中 · A 停止'
                        : p.horizontal
                          ? '在选区内左右滚动'
                          : '在选区内滚动 · A 自动')}
                </div>
                <div className="scroll-tools outputs">
                  <button title="识别文字  O" onClick={() => done('ocr')}>
                    <ScanText />
                  </button>
                  <button title={'贴图  ' + command + '+T'} onClick={() => done('pin')}>
                    <Pin />
                  </button>
                  <button
                    title={'保存  ' + command + '+S'}
                    onClick={(e) => done(e.shiftKey ? 'quick' : 'save')}
                  >
                    <Download />
                  </button>
                  <button title={'复制  ' + command + '+C'} onClick={() => done('copy')}>
                    <Copy />
                  </button>
                  <button title="返回原选区  Esc" onClick={back}>
                    <X />
                  </button>
                  <button className="commit" title="完成并编辑  E" onClick={() => done('edit')}>
                    <Check />
                    完成
                  </button>
                </div>
              </>
            )}
          </>
        )}
      </section>
    </>
  )
}
export function DocumentBar({ s }: { s: Session }) {
  const d = s.long!,
    v = d.viewport,
    action = d.confirm
  return (
    <>
      <div className="document-bar" style={{ left: v.x + v.w / 2, top: v.y + 8 }}>
        <button title="返回原选区" onClick={() => s.dismissEditor()}>
          <ChevronLeft />
          返回
        </button>
        <PenLine size={15} />
        <b>
          {d.whole.w} × {d.whole.h}
        </b>
        {d.parts > 1 && (
          <>
            <button title="上一段" disabled={s.busy || !d.page} onClick={() => s.page(d.page - 1)}>
              <ChevronLeft />
            </button>
            <span>
              第 {d.page + 1} / {d.parts} 段
            </span>
            <button
              title="下一段"
              disabled={s.busy || d.page === d.parts - 1}
              onClick={() => s.page(d.page + 1)}
            >
              <ChevronRight />
            </button>
          </>
        )}
        <span>{Math.round(d.scale * 100)}% · 滚轮浏览</span>
      </div>
      {action && (
        <div className="long-modal">
          <div
            role="dialog"
            aria-modal="true"
            className="long-dialog"
            style={{ left: v.x + v.w / 2, top: v.y + v.h / 2 }}
          >
            <strong>图片超过整图{action === 'copy' ? '复制' : '贴图'}上限</strong>
            <p>
              长图共 {d.parts} 段。可以保存整张原分辨率 PNG，或仅使用第 {d.page + 1} 段的合成图。
            </p>
            <div>
              <button
                onClick={() => {
                  d.confirm = undefined
                  s.render()
                }}
              >
                取消
              </button>
              <button
                onClick={() => {
                  d.confirm = undefined
                  void s.publish(action, true)
                }}
              >
                {action === 'copy' ? '复制' : '贴出'}本段
              </button>
              <button
                className="commit"
                onClick={() => {
                  d.confirm = undefined
                  void s.publish('save')
                }}
              >
                保存整图
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
