import { useEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import {
  ArrowUpRight,
  Circle,
  Eraser,
  Highlighter,
  MousePointer2,
  PenLine,
  Redo2,
  Square,
  Trash2,
  Undo2,
  Hash,
} from 'lucide-react'
import { useEvent, win, command } from './bridge'
import { type Brush, type InkAction, type Lens, Ink } from './presentation'
import { CameraImage } from './Camera'
import { drawMark } from './render'
import './presentation.css'

const tools = [
  ['pen', '画笔', PenLine],
  ['highlighter', '荧光笔', Highlighter],
  ['arrow', '箭头', ArrowUpRight],
  ['rect', '矩形', Square],
  ['ellipse', '椭圆', Circle],
  ['number', '序号', Hash],
  ['eraser', '橡皮擦', Eraser],
] as const
const colors = ['#ff415c', '#ffcd39', '#3dd699', '#4d92ff', '#b07afe', '#ffffff', '#14233e']
export function InkControls({
  brush,
  send,
}: {
  brush: Brush
  send: (brush: Brush | null, action?: InkAction) => void
}) {
  const change = (patch: Partial<Brush>) => send({ ...brush, ...patch })
  return (
    <div className="rec-ink-tools" role="toolbar" aria-label="演示标注">
      <button title="操作桌面  Esc" onClick={() => send(null)}>
        <MousePointer2 />
      </button>
      {tools.map(([tool, title, Icon]) => (
        <button
          title={title}
          key={tool}
          aria-pressed={brush.tool === tool}
          onClick={() => change({ tool })}
        >
          <Icon size={16} />
        </button>
      ))}
      <button
        title="切换颜色"
        disabled={brush.tool === 'eraser'}
        onClick={() => change({ color: colors[(colors.indexOf(brush.color) + 1) % colors.length] })}
      >
        <b style={{ background: brush.color }} />
      </button>
      <button
        title="切换粗细"
        disabled={brush.tool === 'eraser'}
        onClick={() =>
          change({ size: brush.size === 2 ? 4 : brush.size === 4 ? 7 : brush.size === 7 ? 11 : 2 })
        }
      >
        <b style={{ width: brush.size, height: brush.size, background: 'currentColor' }} />
      </button>
      <button title={'撤销  ' + command + '+Z'} onClick={() => send(brush, 'undo')}>
        <Undo2 />
      </button>
      <button title={'重做  ' + command + '+Shift+Z'} onClick={() => send(brush, 'redo')}>
        <Redo2 />
      </button>
      <button title="清空标注" onClick={() => send(brush, 'clear')}>
        <Trash2 size={16} />
      </button>
    </div>
  )
}

type StageData = { lenses: Lens[]; brush: Brush | null }
type InkCommand = { brush: Brush | null; action: InkAction }
export function InkStage() {
  const token = Number(win.label.slice(4))
  const pending = useRef(new Set<Promise<unknown>>()).current
  const stopping = useRef(false)
  async function send<T>(command: string, args: Record<string, unknown>) {
    if (stopping.current) throw Error('expired')
    const job = invoke<T>(command, args)
    pending.add(job)
    try {
      return await job
    } finally {
      pending.delete(job)
    }
  }
  const call = (kind: string) => send<StageData>('recording_stage', { token, kind })
  const [config, configure] = useState<StageData>()
  const [area, resize] = useState({ x: 0, y: 0, w: innerWidth, h: innerHeight })
  const canvas = useRef<HTMLCanvasElement>(null)
  const ink = useRef(new Ink()).current
  const ready = useRef(new Set<number>()).current
  const animation = useRef(0)
  const down = useRef<number>()
  const brush = config?.brush
  // An IPC tool change can be followed by pointerdown before React commits.
  const activeBrush = useRef<Brush | null>()
  function paint() {
    if (animation.current) return
    animation.current = requestAnimationFrame(() => {
      animation.current = 0
      const c = canvas.current
      if (!c) return
      const ctx = c.getContext('2d')!
      ctx.clearRect(0, 0, c.width, c.height)
      ctx.save()
      ctx.scale(c.width / innerWidth, c.height / innerHeight)
      for (const mark of ink.marks)
        drawMark(ctx, mark, { x: 0, y: 0, w: innerWidth, h: innerHeight })
      ctx.restore()
    })
  }
  const lost = () => {
    void call('lost').catch(() => {})
  }
  const leave = () => {
    ink.cancel()
    down.current = undefined
    paint()
    activeBrush.current = null
    configure((o) => o && { ...o, brush: null })
    void call('leave').catch(lost)
  }
  useEvent<number>('ink-stop', (owner) => {
    if (token !== owner || stopping.current) return
    stopping.current = true
    activeBrush.current = null
    configure(undefined)
    cancelAnimationFrame(animation.current)
    void Promise.allSettled([...pending])
      .then(() => win.emit('ink-idle-' + token))
      .catch(() => {})
  })
  useEvent('close-pin', leave)
  useEvent<InkCommand>('ink-command', ({ action, brush }) => {
    activeBrush.current = brush
    configure((o) => o && { ...o, brush })
    down.current = undefined
    ink.action(action)
    paint()
  })
  useEffect(() => {
    const layout = () => {
      const w = innerWidth,
        h = innerHeight
      resize({ x: 0, y: 0, w, h })
      const c = canvas.current!
      c.width = Math.round(w * devicePixelRatio)
      c.height = Math.round(h * devicePixelRatio)
      paint()
    }
    window.addEventListener('resize', layout)
    layout()
    void call('load')
      .then((v) => {
        if (stopping.current) return
        if (activeBrush.current === undefined) activeBrush.current = v.brush
        configure({ ...v, brush: activeBrush.current })
      })
      .catch(lost)
    return () => {
      window.removeEventListener('resize', layout)
      cancelAnimationFrame(animation.current)
    }
  }, [])
  useEffect(() => {
    if (!config || config.lenses.length > 0) return
    void call('ready').catch(() => {})
  }, [!!config])
  useEffect(() => {
    if (!brush) return
    const key = (e: KeyboardEvent) => {
      const k = e.key.toLowerCase()
      if (k === 'escape') leave()
      else if ((e.ctrlKey || e.metaKey) && (k === 'z' || k === 'y')) {
        ink.action(k === 'y' || e.shiftKey ? 'redo' : 'undo')
        paint()
      } else if (k === ' ' || k === 'enter' || k === 'g')
        void call(k === ' ' ? 'pause' : 'stop').catch(() => {})
      else return
      e.preventDefault()
      e.stopImmediatePropagation()
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [brush])
  return (
    <div className="rec-stage" data-writing={!!brush}>
      {config?.lenses.map((lens, index) => (
        <CameraImage
          key={lens.device}
          id={token}
          lens={lens}
          index={index}
          area={area}
          read={(index) => send<ArrayBuffer>('recording_lens', { id: token, index })}
          lost={lost}
          ready={(i) => {
            ready.add(i)
            if (ready.size === config.lenses.length)
              requestAnimationFrame(() =>
                requestAnimationFrame(() => void call('ready').catch(() => {})),
              )
          }}
        />
      ))}
      <canvas
        ref={canvas}
        aria-label="录屏标注画布"
        onPointerDown={(e) => {
          const selected = activeBrush.current
          if (!selected) return
          if (e.button === 2) {
            leave()
            return
          }
          if (e.button !== 0 || down.current !== undefined) return
          e.currentTarget.setPointerCapture(e.pointerId)
          down.current = e.pointerId
          ink.start(selected, { x: e.clientX, y: e.clientY })
          paint()
        }}
        onPointerMove={(e) => {
          if (down.current !== e.pointerId) return
          ink.move({ x: e.clientX, y: e.clientY }, e.shiftKey)
          paint()
        }}
        onPointerUp={(e) => {
          if (down.current !== e.pointerId) return
          down.current = undefined
          ink.move({ x: e.clientX, y: e.clientY }, e.shiftKey)
          ink.end()
          paint()
        }}
        onLostPointerCapture={(e) => {
          if (down.current !== e.pointerId) return
          down.current = undefined
          ink.cancel()
          paint()
        }}
      />
    </div>
  )
}
