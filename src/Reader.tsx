import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Copy, GripVertical, ListChecks, PencilLine, RefreshCw, WrapText, X } from 'lucide-react'
import { recognize, writeText, describe, command, win, type Line } from './bridge'
import { clamp, placement, rect, type Point, type Rect } from './model'
import { intersecting, joinLines, fragment, type Fragment } from './recognition'
import type { Session } from './session'
import { viewport } from './Toolbar'

function relative(r: Rect) {
  return {
    left: 100 * r.x + '%',
    top: 100 * r.y + '%',
    width: 100 * r.w + '%',
    height: 100 * r.h + '%',
  }
}
export function Reader({ s }: { s: Session }) {
  const [lines, setLines] = useState<Line[]>(),
    [error, fail] = useState(''),
    [retry, again] = useState(0)
  const [part, highlight] = useState<Fragment>()
  const [picked, setPicked] = useState<number[]>([]),
    [box, setBox] = useState<Rect>(),
    start = useRef<Point>()
  function select(ids: number[], span?: Fragment) {
    setPicked(ids)
    highlight(span)
  }
  const [edit, setEdit] = useState<string>(),
    [merge, toggle] = useState(false)
  const bar = useRef<HTMLDivElement>(null),
    input = useRef<HTMLTextAreaElement>(null)
  const measure = useRef<CanvasRenderingContext2D>()
  const dock = useRef<Point>(),
    grip = useRef<Point>()
  const region = s.area,
    area = JSON.stringify(region),
    items = s.history.items,
    r = s.viewRect(region),
    v = viewport(s)
  useEffect(() => {
    let live = true
    fail('')
    select([])
    setLines(undefined)
    setEdit(undefined)
    const cached = s.cache
    if (cached?.area === area && cached.items === items) {
      setLines(cached.lines)
      return
    }
    const current = () =>
      live &&
      !s.closing &&
      (s.reading || s.pin) &&
      s.history.items === items &&
      JSON.stringify(s.area) === area
    const initial = s.initialRead
    s.initialRead = undefined
    void Promise.resolve()
      .then(() =>
        s.long
          ? s.long.read(s.scene, items, current)
          : initial?.items === items
            ? initial.promise
            : recognize(s.scene, region, s.flattened()),
      )
      .then((data) => {
        if (!current()) return
        s.cache = { items, area, lines: data }
        setLines(data)
      })
      .catch((e) => {
        if (current()) fail(describe(e))
      })
    return () => {
      live = false
    }
  }, [s, area, items, retry])
  useLayoutEffect(() => {
    if (!bar.current) return
    const el = bar.current,
      w = el.offsetWidth,
      h = el.offsetHeight
    const p = placement({ ...r, x: r.x - v.x, y: r.y - v.y }, w, h, v.w, v.h)
    const pos =
      dock.current ??
      (s.long
        ? { x: v.x + (v.w - w) / 2, y: v.y + v.h - h - 10 }
        : { x: p.left + v.x, y: p.top + v.y })
    el.style.left = clamp(pos.x, v.x + 2, Math.max(v.x + 2, v.x + v.w - w - 2)) + 'px'
    el.style.top = clamp(pos.y, v.y + 2, Math.max(v.y + 2, v.y + v.h - h - 2)) + 'px'
  })
  const raw =
    edit ??
    part?.text ??
    (lines ?? [])
      .filter((_, i) => !picked.length || picked.includes(i))
      .map((l) => l.text)
      .join('\n')
  const text = merge ? joinLines(raw) : raw
  async function copy(all = false, pending?: Promise<number>) {
    const el = input.current
    const part =
      el && el.selectionEnd !== el.selectionStart
        ? el.value.slice(el.selectionStart, el.selectionEnd)
        : ''
    const content = all
      ? (lines?.map((l) => l.text).join('\n') ?? '')
      : (merge && part ? joinLines(part) : part) || text
    if (!content.trim()) return
    try {
      await writeText(
        s.scene.id,
        content,
        pending,
        s.pin || s.long
          ? undefined
          : {
              x: Math.round(region.x),
              y: Math.round(region.y),
              w: Math.round(region.w),
              h: Math.round(region.h),
            },
      )
      if (s.pin) s.tip('已复制文字')
      else await s.close()
    } catch (e) {
      if (describe(e) !== 'expired') s.tip(e)
    }
  }
  useEffect(() => {
    if (!s.reading) {
      select([])
      setEdit(undefined)
      setBox(undefined)
      start.current = undefined
    }
  }, [s.reading])
  useEffect(() => {
    if (!s.reading || !s.quickRead || !lines?.length) return
    const quick = s.quickRead
    s.quickRead = undefined
    if (quick === 'select') select(lines.map((_, i) => i))
    else {
      void copy(true, s.readTicket)
      s.toggleRead()
    }
  }, [s.reading, s.quickRead, lines])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!s.reading) return
      if (e.isComposing || e.keyCode === 229) return
      const mod = e.ctrlKey || e.metaKey,
        k = e.key.toLowerCase(),
        editing = e.target === input.current
      if (k === 'escape' || (!editing && !mod && k === 'o' && !e.repeat)) {
        if (editing && k === 'escape') setEdit(undefined)
        else s.toggleRead()
      } else if (s.pin && !mod && !editing && e.shiftKey && k === 'c') void copy(true)
      else if ((mod && k === 'c') || (k === 'enter' && (!editing || mod))) void copy()
      else if (!editing && mod && k === 'a') select(lines?.map((_, i) => i) ?? [])
      else return
      e.preventDefault()
      e.stopImmediatePropagation()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  })
  const tile = s.long?.current.tile.bounds
  const visible = (l: Line) =>
    !tile ||
    ((l.x + l.w / 2) * region.w >= tile.x &&
      (l.x + l.w / 2) * region.w < tile.x + tile.w &&
      (l.y + l.h / 2) * region.h >= tile.y &&
      (l.y + l.h / 2) * region.h < tile.y + tile.h)
  function point(e: React.PointerEvent) {
    return { x: clamp((e.clientX - r.x) / r.w, 0, 1), y: clamp((e.clientY - r.y) / r.h, 0, 1) }
  }
  function move(e: React.PointerEvent) {
    if (!start.current || !lines) return
    const b = rect(start.current, point(e))
    const hits = intersecting(lines, b).filter((i) => visible(lines[i]))
    if (hits.length === 1 && b.w * r.w > 3) {
      const line = lines[hits[0]]
      if (
        start.current.x >= line.x &&
        start.current.x <= line.x + line.w &&
        b.y >= line.y &&
        b.y + b.h <= line.y + line.h
      ) {
        const ctx = (measure.current ??= document.createElement('canvas').getContext('2d')!)
        ctx.font = '32px "Segoe UI","PingFang SC","Microsoft YaHei UI",sans-serif'
        const span = fragment(
          line.text,
          (b.x - line.x) / line.w,
          (b.x + b.w - line.x) / line.w,
          (c) => ctx.measureText(c).width,
        )
        select(hits, span)
        setBox(undefined)
        return
      }
    }
    setBox(b)
    select(hits)
  }
  const ready = !!lines?.length
  return (
    <>
      <div
        className={s.reading ? 'reading' : 'reading passive'}
        onDoubleClick={(e) => {
          if (!s.reading && s.pin && e.shiftKey) s.double(e)
        }}
        onPointerDown={(e) => {
          if (s.pin && !s.reading && (e.button === 1 || (e.button === 0 && e.shiftKey))) {
            s.down(e)
            return
          }
          if (s.pin && e.altKey && e.button === 0) {
            void win.startDragging().catch(s.tip)
            return
          }
          if (e.button === 2) {
            if (!s.reading) s.down(e)
            else if (e.shiftKey && s.pin) void copy(true)
            else s.toggleRead()
            return
          }
          if (e.button !== 0 || !ready || s.busy) return
          if (!s.reading) {
            if (s.menu) {
              s.menu = undefined
              s.render()
              return
            }
            s.toggleRead()
          }
          setEdit(undefined)
          const p = point(e)
          const hits = intersecting(lines!, { ...p, w: 0, h: 0 }).filter((i) => visible(lines![i]))
          if ((e.ctrlKey || e.metaKey) && hits.length) {
            const i = hits[0]
            select(picked.includes(i) ? picked.filter((n) => n !== i) : [...picked, i])
            return
          }
          start.current = p
          e.currentTarget.setPointerCapture(e.pointerId)
          select(hits)
        }}
        onPointerMove={move}
        onPointerUp={(e) => {
          move(e)
          start.current = undefined
          setBox(undefined)
        }}
        onPointerCancel={() => {
          start.current = undefined
          setBox(undefined)
        }}
      >
        <div className="readarea" style={{ left: r.x, top: r.y, width: r.w, height: r.h }}>
          {lines?.map(
            (line, i) =>
              visible(line) && (
                <span
                  key={i}
                  className="readline"
                  title={line.text}
                  data-on={!part && picked.includes(i)}
                  style={relative(line)}
                >
                  {part && picked[0] === i && (
                    <i style={{ left: part.left * 100 + '%', width: part.width * 100 + '%' }} />
                  )}
                </span>
              ),
          )}
          {box && <i className="readbox" style={relative(box)} />}
        </div>
      </div>
      {s.reading && (
        <div
          className="toolbar readbar"
          ref={bar}
          style={{ maxWidth: v.w - 5, maxHeight: v.h - 5 }}
        >
          <div className="tools">
            <button
              className="handle"
              title="移动识字工具栏"
              onPointerDown={(e) => {
                const b = bar.current!.getBoundingClientRect()
                grip.current = { x: e.clientX - b.x, y: e.clientY - b.y }
                e.currentTarget.setPointerCapture(e.pointerId)
              }}
              onPointerMove={(e) => {
                if (grip.current) {
                  dock.current = { x: e.clientX - grip.current.x, y: e.clientY - grip.current.y }
                  s.frame()
                }
              }}
              onPointerUp={() => (grip.current = undefined)}
            >
              <GripVertical />
            </button>
            {ready ? (
              <>
                <span
                  className="read-label"
                  title={
                    part?.text ??
                    '单击选行，行内拖动选字，跨行拖动框选，按住 ' + command + ' 可多选'
                  }
                >
                  {part?.text ?? (picked.length ? '已选 ' + picked.length + ' 行' : '框选文字')}
                </span>
                <button
                  title={'全选  ' + command + '+A'}
                  onClick={() => {
                    setEdit(undefined)
                    select(lines!.map((_, i) => i))
                  }}
                >
                  <ListChecks />
                </button>
                <button title="合并断行" aria-pressed={merge} onClick={() => toggle(!merge)}>
                  <WrapText />
                </button>
                <button
                  title="编辑识别文字"
                  aria-pressed={edit !== undefined}
                  onClick={() => setEdit(edit === undefined ? raw : undefined)}
                >
                  <PencilLine />
                </button>
                <button
                  title={'复制文字  ' + command + '+C'}
                  className="done"
                  disabled={!text.trim()}
                  onClick={() => void copy()}
                >
                  <Copy />
                  {picked.length || edit !== undefined ? '复制' : '复制全部'}
                </button>
              </>
            ) : (
              <span role="status">{error || (lines ? '没有识别到文字' : '正在本机识别…')}</span>
            )}
            {(lines || error) && (
              <button
                title="重新识别"
                onClick={() => {
                  s.cache = undefined
                  again(retry + 1)
                }}
              >
                <RefreshCw />
              </button>
            )}
            <button title="返回图片  Esc" onClick={() => s.toggleRead()}>
              <X />
            </button>
          </div>
          {edit !== undefined && (
            <textarea
              ref={input}
              aria-label="识别文字"
              spellCheck={false}
              autoFocus
              value={edit}
              onChange={(e) => setEdit(e.target.value)}
            />
          )}
        </div>
      )}
    </>
  )
}
