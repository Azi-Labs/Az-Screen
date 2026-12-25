import { useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { RefreshCw } from 'lucide-react'
import { Recorder } from './Recorder'
import { ScrollCapture, DocumentBar } from './ScrollCapture'
import { Reader } from './Reader'
import { Translator } from './Translator'
import { CodeScanner } from './CodeScanner'
import { describe, output as sendOutput, recognize, useEvent, win } from './bridge'
import { beautifyPresets, box, clamp, handles, rasterSize, textSize, type Rect } from './model'
import { paint, pixel, font, textRect, damage, transformCanvas } from './render'
import { Session, type Props } from './session'
import { Toolbar, PinControls, viewport } from './Toolbar'
function position(r: Rect) {
  return { left: r.x, top: r.y, width: r.w, height: r.h }
}
function Lens({ s }: { s: Session }) {
  const c = useRef<HTMLCanvasElement>(null)
  const sample = pixel(s.rasters, s.point)
  useLayoutEffect(() => {
    if (!sample || !c.current) return
    const ctx = c.current.getContext('2d')!
    ctx.imageSmoothingEnabled = false
    ctx.clearRect(0, 0, 143, 99)
    ctx.drawImage(sample.canvas, sample.x - 6, sample.y - 4, 13, 9, 0, 0, 143, 99)
    ctx.fillStyle = '#5280ff55'
    ctx.fillRect(0, 44, 143, 11)
    ctx.fillRect(66, 0, 11, 99)
    ctx.strokeStyle = 'white'
    ctx.strokeRect(65.5, 43.5, 12, 12)
    ctx.strokeStyle = 'black'
    ctx.strokeRect(66.5, 44.5, 10, 10)
    ctx.fillStyle = sample.hex
    ctx.fillRect(67, 45, 9, 9)
  })
  if (!sample) return null
  const p = s.view(s.point),
    r = viewport(s)
  const left = p.x + 175 < r.x + r.w ? p.x + 20 : Math.max(r.x + 2, p.x - 165)
  const top = p.y + 201 < r.y + r.h ? p.y + 20 : Math.max(r.y + 2, p.y - 197)
  return (
    <aside className="lens" style={{ left, top }}>
      <canvas width={143} height={99} ref={c} />
      <div>
        <i style={{ background: sample.hex }} />
        {sample.hex}
        <kbd>C</kbd>
      </div>
      <div>{sample.rgb}</div>
      <div className="coords">
        {s.point.x}, {s.point.y}
      </div>
    </aside>
  )
}
function Input({ s }: { s: Session }) {
  const m = s.typing!
  const [text, set] = useState(m.text ?? '')
  const p = s.view(m.a),
    sz = textSize(m) * s.k,
    dimensions = textRect(text, sz)
  const ref = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => {
    ref.current?.focus()
    ref.current?.select()
  }, [])
  return (
    <textarea
      ref={ref}
      className="text-input"
      aria-label="输入标注文字"
      wrap="off"
      spellCheck={false}
      placeholder="输入文字"
      value={text}
      style={{
        left: p.x,
        top: p.y,
        font: font(sz),
        lineHeight: 1.32,
        color: m.color,
        width: Math.max(60, Math.min(innerWidth - p.x, Math.max(sz * 5, dimensions.w + 8))),
        height: Math.max(sz * 1.35, Math.min(innerHeight - p.y, dimensions.h + 4)),
      }}
      onChange={(e) => {
        m.text = e.target.value
        set(m.text)
      }}
      onBlur={() => s.finishText()}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.nativeEvent.isComposing || e.keyCode === 229) return
        if (e.key === 'Escape') {
          e.preventDefault()
          s.finishText(true)
        }
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
          e.preventDefault()
          s.finishText()
        }
      }}
    />
  )
}
function Selection({ s }: { s: Session }) {
  const r = s.viewRect(s.area),
    v = viewport(s),
    size = rasterSize(s.scene, s.area)
  return (
    <>
      <div className="crop" style={position(r)} />
      {s.region &&
        handles(r).map(([key, p]) => (
          <i className="knob" key={key} style={{ left: p.x, top: p.y }} />
        ))}
      <div
        className="size"
        style={{
          left: clamp(r.x, v.x + 5, v.x + v.w - 142),
          top: clamp(r.y - 31, v.y + 5, v.y + v.h - 25),
        }}
      >
        {size.w} × {size.h}
        {s.region &&
          !s.gesture &&
          !s.hideBar &&
          !s.reading &&
          !s.typing &&
          !s.scrolling &&
          !s.recording && (
            <button
              type="button"
              title="刷新截图  F5 · 按住 F5 预览桌面"
              aria-label="刷新截图"
              disabled={s.busy}
              onPointerDown={(e) => {
                e.preventDefault()
                e.stopPropagation()
              }}
              onDoubleClick={(e) => e.stopPropagation()}
              onClick={() => void s.refresh()}
            >
              <RefreshCw size={13} />
            </button>
          )}
        {!s.region && s.levels.length > 0 && (
          <span>
            　{s.level + 1}/{s.levels.length} · 滚轮切换
          </span>
        )}
      </div>
      {(!s.region || (s.gesture && ['new', 'move', 'edge'].includes(s.gesture.mode))) && (
        <Lens s={s} />
      )}
    </>
  )
}
function Focus({ s }: { s: Session }) {
  const m = s.draft ?? s.current
  if (!m || s.typing || !s.edit || s.gesture?.mode === 'draw') return null
  if (['arrow', 'line'].includes(m.kind))
    return (
      <>
        {[s.view(m.a), s.view(m.b)].map((pt, i) => (
          <i key={i} className="knob endpoint" style={{ left: pt.x, top: pt.y }} />
        ))}
      </>
    )
  return <div className="focus" style={position(s.viewRect(box(m)))} />
}
export function Editor(props: Props) {
  const [, refresh] = useReducer((v) => v + 1, 0)
  const [s] = useState(() => new Session(props, refresh))
  const background = useRef<HTMLDivElement>(null),
    output = useRef<HTMLCanvasElement>(null)
  const previous = useRef(s.draft)
  const r = s.area,
    pinTransformed = !!(s.pin && (s.turn || s.flipX || s.flipY)),
    beautifyActive = !s.pin && !s.long && !!s.region && s.beautify.enabled,
    showPaint = !!(s.history.items.length || s.draft || pinTransformed || beautifyActive)
  const [w, h] = [innerWidth, innerHeight]
  useLayoutEffect(() => {
    const parent = background.current!
    for (const { canvas, tile } of s.rasters) {
      const b = tile.bounds
      Object.assign(canvas.style, {
        left: ((b.x - s.space.x) * 100) / s.space.w + '%',
        top: ((b.y - s.space.y) * 100) / s.space.h + '%',
        width: (b.w * 100) / s.space.w + '%',
        height: (b.h * 100) / s.space.h + '%',
      })
      parent.appendChild(canvas)
    }
    return () => parent.replaceChildren()
  }, [s, s.rasters])
  useLayoutEffect(() => {
    const old = previous.current
    previous.current = s.draft
    if (!showPaint || !output.current) return
    const patch =
      !pinTransformed && old && s.draft && old.id === s.draft.id ? damage(old, s.draft) : undefined
    try {
      if (pinTransformed) {
        const scratch = document.createElement('canvas')
        paint(scratch, s.original(), s.long?.current.tile.bounds ?? r, s.items)
        const transformed = transformCanvas(scratch, s.turn, s.flipX, s.flipY)
        output.current.width = transformed.width
        output.current.height = transformed.height
        output.current.getContext('2d')!.drawImage(transformed, 0, 0)
      } else {
        paint(output.current, s.original(), s.long?.current.tile.bounds ?? r, s.items, patch)
      }
    } catch (e) {
      s.tip(e)
    }
  }, [
    s,
    s.rasters,
    s.history,
    s.draft,
    s.typing,
    showPaint,
    beautifyActive,
    pinTransformed,
    s.turn,
    s.flipX,
    s.flipY,
    r.x,
    r.y,
    r.w,
    r.h,
  ])
  useEvent('tauri://move', () => {
    if (s.pin) schedule()
  })
  const timer = useRef<number>()
  const schedule = () => {
    clearTimeout(timer.current)
    timer.current = window.setTimeout(s.checkpoint, 260)
  }
  useEffect(() => {
    if (s.pin) schedule()
    return () => clearTimeout(timer.current)
  }, [s, s.history, s.opacity, s.compact, s.zoom, s.turn, s.flipX, s.flipY])
  useEvent('close-pin', () => {
    if (!s.scrolling && !s.recording) void s.close()
  })
  useEvent<boolean>('pin-pass', (pass) => {
    s.pass = pass
    s.render()
  })
  useEvent('recover', () => {
    s.pass = false
    s.menu = undefined
    s.render()
  })
  useEffect(() => {
    const blur = () => {
      s.endRefresh?.(false)
      s.bypass = false
      s.draggingSpace = false
      s.dragStart = undefined
      s.menu = undefined
      s.render()
    }
    window.addEventListener('keydown', s.key)
    window.addEventListener('keyup', s.key)
    window.addEventListener('resize', s.frame)
    window.addEventListener('blur', blur)
    window.addEventListener('wheel', s.wheel, { passive: false })
    if (s.long) {
      const action = s.long.action
      if (action === 'ocr' || action === 'text')
        s.toggleRead(action === 'text' ? 'copy' : undefined)
      else if (action !== 'edit') void s.publish(action)
    } else
      void invoke('present', { id: s.scene.id })
        .then(() => {
          if (!s.pin) {
            if (s.scene.repeat && !s.region) s.cycleRegion(false)
            else s.probe()
            return
          }
          if (!s.scene.restored && props.prefs.history?.limit !== 0) {
            try {
              // Send one flattened frame for both the text layer and the history index.
              if (!props.prefs.manual_ocr) {
                const promise = recognize(s.scene, s.area, s.flattened(), true)
                s.initialRead = { items: s.history.items, promise }
                void promise.catch(() => {
                  /* Shown by Reader if the user opens it. */
                })
              } else {
                void sendOutput(s.scene, 'record', s.area, s.flattened()).catch((e) => {
                  if (describe(e) !== 'expired') s.tip(e)
                })
              }
            } catch (e) {
              s.tip(e)
            }
          }
          s.prepared = true
          s.render()
        })
        .catch((e) => {
          if (describe(e) !== 'expired')
            void invoke('failed', { id: s.scene.id, message: describe(e) })
          s.release()
        })
    return () => {
      window.removeEventListener('keydown', s.key)
      window.removeEventListener('keyup', s.key)
      window.removeEventListener('resize', s.frame)
      window.removeEventListener('blur', blur)
      window.removeEventListener('wheel', s.wheel)
      s.endRefresh?.(false)
      cancelAnimationFrame(s.redraw)
      s.stopProbe()
      clearTimeout(s.messageTimer)
    }
  }, [s])
  const crop = s.pin ? { x: 0, y: 0, w, h } : s.viewRect(s.long?.current.tile.bounds ?? r)
  const v = viewport(s)
  return (
    <div
      className={'editor ' + (s.pin ? 'pinned' : 'shot') + (s.busy ? ' busy' : '')}
      data-session={s.scene.id}
      data-long={!!s.long}
      data-scrolling={s.scrolling || s.recording}
    >
      <div
        className="stage"
        style={{ cursor: s.cursor }}
        onPointerEnter={() => {
          if (!s.pin && !s.region && !s.busy && !document.hasFocus()) {
            void win.setFocus().catch(() => {})
          }
        }}
        onPointerDown={(e) => s.down(e)}
        onPointerMove={(e) => s.move(e)}
        onPointerUp={(e) => s.up(e)}
        onPointerCancel={() => {
          s.dragStart = undefined
          if (s.gesture) s.cancel()
        }}
        onDoubleClick={(e) => s.double(e)}
      >
        <div className="photo" style={{ opacity: s.pass ? Math.min(s.opacity, 0.5) : s.opacity }}>
          <div
            ref={background}
            className="frozen"
            style={{
              ...(s.long ? position(crop) : {}),
              visibility: (s.pin || s.long) && showPaint ? 'hidden' : 'visible',
            }}
          />
          {!beautifyActive && showPaint && (
            <canvas className="composite" ref={output} style={position(crop)} />
          )}
        </div>
        {!s.pin && !s.long && <Selection s={s} />}
        {beautifyActive && (
          <div
            className="beautify-preview"
            style={{
              left: crop.x - s.beautify.padding * s.k,
              top: crop.y - s.beautify.padding * s.k,
              width: crop.w + s.beautify.padding * 2 * s.k,
              height: crop.h + s.beautify.padding * 2 * s.k,
              background:
                (beautifyPresets.find((p) => p.id === s.beautify.bg) ?? beautifyPresets[0]).css,
            }}
          />
        )}
        {beautifyActive && showPaint && (
          <canvas
            className="composite"
            ref={output}
            style={{
              ...position(crop),
              zIndex: 2,
              borderRadius: s.beautify.radius * s.k,
              boxShadow:
                s.beautify.shadow > 0
                  ? `0 ${Math.round(s.beautify.shadow * 0.38 * s.k)}px ${Math.round(s.beautify.shadow * 1.4 * s.k)}px rgba(11, 20, 44, 0.34)`
                  : 'none',
            }}
          />
        )}
        {!s.pass && <Focus s={s} />}
      </div>
      {s.recording && (
        <Recorder
          session={s}
          onClose={() => {
            s.recording = false
            s.render()
          }}
        />
      )}
      {s.scrolling && <ScrollCapture s={s} prefs={props.prefs} Editor={Editor} />}
      {s.long && <DocumentBar s={s} />}
      {s.typing && <Input s={s} />}
      {s.translating && <Translator s={s} />}
      {s.scanning && <CodeScanner s={s} />}
      {(s.reading ||
        (s.prepared &&
          !s.edit &&
          !s.compact &&
          !s.translating &&
          !s.scanning &&
          !props.prefs.manual_ocr)) && <Reader s={s} />}
      {!s.scrolling &&
        !s.recording &&
        !s.reading &&
        !s.translating &&
        !s.scanning &&
        s.region &&
        s.edit &&
        !s.gesture &&
        !s.typing &&
        !s.pass &&
        !s.menu &&
        !s.hideBar && <Toolbar s={s} />}
      {!s.reading && !s.translating && !s.scanning && s.pin && <PinControls s={s} />}
      {!s.menu && (s.notice || s.busy) && (
        <div
          role="status"
          className="toast"
          style={{ left: v.x + v.w / 2, top: v.y + Math.max(0, v.h - 60), bottom: 'auto' }}
        >
          {s.long?.saving || s.notice || '正在处理…'}
        </div>
      )}
    </div>
  )
}
