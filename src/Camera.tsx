import { useEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import {
  Circle,
  FlipHorizontal2,
  Plus,
  RectangleHorizontal,
  RotateCw,
  VideoOff,
  X,
} from 'lucide-react'
import { describe } from './bridge'
import { dragLens, lensBox, lensDefaults, type Lens } from './presentation'
import type { Point, Rect } from './model'

export function useCameras(id: number | undefined, fail: (reason: string) => void) {
  const [lenses, set] = useState<Lens[]>([])
  const [names, list] = useState<string[]>([])
  const [busy, wait] = useState(false)
  const [selected, select] = useState(0)
  const [problem, warn] = useState('')
  const [panel, show] = useState(false)
  const switchDevice = (index: number, device: number | null) =>
    invoke('recording_camera', { id, index, device })
  const live = useRef(true)
  const used = useRef(false)
  const serial = useRef(false)
  useEffect(
    () => () => {
      live.current = false
      if (used.current) for (const i of [0, 1]) void switchDevice(i, null).catch(() => {})
    },
    [],
  )
  const patch = (index: number, props: Partial<Lens>) => {
    set((items) => items.map((v, i) => (i === index ? { ...v, ...props } : v)))
  }
  async function connect(index: number, device?: number) {
    if (serial.current) return
    serial.current = true
    wait(true)
    warn('')
    fail('')
    try {
      let devices = names
      if (!lenses.length) {
        devices = await invoke<string[]>('recording_devices', { id })
        if (!live.current) return
        list(devices)
      }
      const target = device ?? devices.findIndex((_, i) => !lenses.some((l) => l.device === i))
      if (target < 0) throw Error('未检测到其他可用摄像头')
      used.current = true
      await switchDevice(index, target)
      if (!live.current) {
        await switchDevice(index, null)
        return
      }
      if (lenses[index]) patch(index, { device: target })
      else set([...lenses, lensDefaults(target, index)])
      select(index)
    } catch (e) {
      if (lenses[index]) await disconnect(index)
      warn(describe(e))
    } finally {
      wait(false)
      serial.current = false
    }
  }
  async function disable(index = 0) {
    if (serial.current) return
    serial.current = true
    wait(true)
    try {
      await disconnect(index)
    } finally {
      serial.current = false
      wait(false)
    }
  }
  async function disconnect(index: number) {
    try {
      for (let i = lenses.length - 1; i >= index; --i) await switchDevice(i, null)
    } catch (e) {
      fail(describe(e))
    }
    set((items) => items.slice(0, index))
    select(0)
    warn('')
  }
  async function reopen() {
    try {
      for (const [i, l] of lenses.entries()) await switchDevice(i, l.device)
    } catch (e) {
      await disconnect(0)
      show(true)
      throw e
    }
  }
  function lost(index: number, reason: string) {
    if (!live.current || serial.current || reason === 'expired') return
    void disable(index)
    fail(reason)
    show(true)
  }
  return {
    lenses,
    names,
    selected,
    select,
    busy,
    problem,
    panel,
    show,
    connect,
    disable,
    reopen,
    patch,
    lost,
  }
}

type Cameras = ReturnType<typeof useCameras>

export function CameraPanel({ camera: c, style }: { camera: Cameras; style: React.CSSProperties }) {
  const index = c.selected,
    lens = c.lenses[index]
  const patch = (partial: Partial<Lens>) => c.patch(index, partial)
  return (
    <section className="rec-camera-panel" style={style} aria-label="画中画设置">
      <header>
        <b>摄像头叠加</b>
        {lens && (
          <button title="关闭全部摄像头" disabled={c.busy} onClick={() => c.disable()}>
            <VideoOff size={15} />
          </button>
        )}
        <button title="收起摄像头设置" onClick={() => c.show(false)}>
          <X size={15} />
        </button>
      </header>
      {lens ? (
        <>
          <div className="rec-cam-tabs">
            {c.lenses.map((l, i) => (
              <button key={l.device} aria-pressed={i === index} onClick={() => c.select(i)}>
                镜头 {i + 1}
              </button>
            ))}
            {c.lenses.length < 2 && c.names.length > 1 && (
              <button onClick={() => c.connect(1)} disabled={c.busy}>
                <Plus size={14} />
                添加镜头
              </button>
            )}
            {index === 1 && (
              <button onClick={() => c.disable(1)} disabled={c.busy}>
                移除镜头
              </button>
            )}
          </div>
          <select
            disabled={c.busy}
            aria-label="摄像头设备"
            value={lens.device}
            onChange={(e) => {
              void c.connect(index, +e.target.value)
              e.currentTarget.blur()
            }}
          >
            {c.names.map((name, i) => (
              <option
                key={i}
                value={i}
                disabled={c.lenses.some((l, j) => j !== index && l.device === i)}
              >
                {c.names.indexOf(name) !== c.names.lastIndexOf(name)
                  ? name + ' · ' + (i + 1)
                  : name}
              </option>
            ))}
          </select>
          <div>
            <button aria-pressed={lens.round} onClick={() => patch({ round: true })}>
              <Circle size={15} />
              圆形
            </button>
            <button aria-pressed={!lens.round} onClick={() => patch({ round: false })}>
              <RectangleHorizontal size={16} />
              矩形
            </button>
            <span />
            <button title="顺时针旋转 90 度" onClick={() => patch({ turn: (lens.turn + 1) % 4 })}>
              <RotateCw size={16} />
            </button>
            <button
              title="镜像"
              aria-pressed={lens.mirror}
              onClick={() => patch({ mirror: !lens.mirror })}
            >
              <FlipHorizontal2 size={16} />
            </button>
          </div>
          <label>
            大小
            <input
              aria-label="镜头大小"
              type="range"
              min={10}
              max={50}
              value={lens.size}
              onChange={(e) => patch({ size: +e.target.value })}
            />
            <output>{lens.size}%</output>
          </label>
          <label>
            边框
            <input
              aria-label="镜头边框"
              type="range"
              min={0}
              max={8}
              value={lens.border}
              onChange={(e) => patch({ border: +e.target.value })}
            />
            <output>{lens.border} px</output>
            <input
              aria-label="边框颜色"
              type="color"
              value={lens.color}
              onChange={(e) => patch({ color: e.target.value })}
            />
          </label>
          <p>拖动画面调整位置，最多可用两个镜头。</p>
        </>
      ) : (
        <>
          <p>仅使用摄像头画面。录制讲解时，可另开麦克风。</p>
          <button className="rec-enable-camera" disabled={c.busy} onClick={() => c.connect(0)}>
            {c.busy ? '正在打开…' : '启用摄像头'}
          </button>
        </>
      )}
      {c.problem && <p role="alert">{c.problem}</p>}
    </section>
  )
}

type CameraProps = {
  lens: Lens
  index: number
  area: Rect
  id: number
  edit?: Cameras
  ready?: (index: number) => void
  read?: (index: number) => Promise<ArrayBuffer>
  lost: (index: number, reason: string) => void
}
export function CameraImage({ lens, index, area, id, edit, ready, read, lost }: CameraProps) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const offset = useRef<Point>()
  const handlers = useRef({ ready, read, lost })
  handlers.current = { ready, read, lost }
  const box = lensBox(area, lens)
  useEffect(() => {
    const ctx = canvas.current!.getContext('2d', { alpha: false })!
    let disposed = false,
      timer = 0,
      first = true
    async function frame() {
      const started = performance.now()
      try {
        const pixels = await (handlers.current.read?.(index) ??
          invoke<ArrayBuffer>('recording_lens', { id, index }))
        if (disposed) return
        const image = new ImageData(new Uint8ClampedArray(pixels), 640, 360)
        ctx.putImageData(image, 0, 0)
        if (first) handlers.current.ready?.(index)
        first = false
        timer = window.setTimeout(frame, Math.max(0, 1000 / 24 - (performance.now() - started)))
      } catch (e) {
        if (!disposed) handlers.current.lost(index, describe(e))
      }
    }
    void frame()
    return () => {
      disposed = true
      clearTimeout(timer)
    }
  }, [id, index, lens.device])
  const delta = lens.turn % 2 === 1
  const edge = Math.min(box.w, box.h)
  const border = Math.min(lens.border, edge * 0.12)
  // Rotate inside a clipped frame, then flip in screen coordinates.
  const w = (lens.round || delta ? box.h : box.w) - 2 * border
  const h = (lens.round || delta ? box.w : box.h) - 2 * border
  return (
    <div
      className="rec-lens"
      data-drag={!!edit}
      style={{
        top: box.y,
        left: box.x,
        width: box.w,
        height: box.h,
        borderRadius: lens.round ? '50%' : Math.min(12, edge / 8),
        border: `${border}px solid ${lens.color}`,
      }}
      onPointerDown={(e) => {
        if (!edit || e.button !== 0) return
        edit.select(index)
        e.currentTarget.setPointerCapture(e.pointerId)
        offset.current = { x: e.clientX - box.x, y: e.clientY - box.y }
      }}
      onPointerMove={(e) => {
        if (!edit || !offset.current || !e.currentTarget.hasPointerCapture(e.pointerId)) return
        edit.patch(
          index,
          dragLens(area, box, { x: e.clientX - offset.current.x, y: e.clientY - offset.current.y }),
        )
      }}
      onLostPointerCapture={() => {
        offset.current = undefined
      }}
    >
      <canvas
        ref={canvas}
        width="640"
        height="360"
        style={{
          width: w,
          height: h,
          objectFit: 'cover',
          transform: `translate(-50%, -50%) scaleX(${lens.mirror ? -1 : 1}) rotate(${lens.turn * 90}deg)`,
        }}
      />
    </div>
  )
}
