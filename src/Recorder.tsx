import { useEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { createPortal } from 'react-dom'
import {
  ChevronDown,
  Copy,
  Download,
  Film,
  GripVertical,
  Keyboard,
  PenLine,
  Webcam,
  Mic,
  MicOff,
  MousePointer2,
  Pause,
  Play,
  RotateCcw,
  Save,
  Scissors,
  Square,
  Video,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react'
import { clamp, type Rect } from './model'
import { command, describe, mac, reserveCopy, useEvent, win } from './bridge'
import type { Session } from './session'
import './record.css'
import { CameraImage, CameraPanel, useCameras } from './Camera'
import { InkControls } from './Ink'
import { Captions, HintPanel } from './Hints'
import {
  firstBrush,
  hintDefaults,
  type Brush,
  type InkAction,
  type HintStyle,
} from './presentation'

type Options = {
  fps: number
  delay: number
  quick: boolean
  cursor: boolean
  keys?: boolean
  audio: [boolean, boolean]
}
type Info = {
  token: number
  phase:
    | 'starting'
    | 'countdown'
    | 'recording'
    | 'paused'
    | 'stopping'
    | 'review'
    | 'exporting'
    | 'failed'
  options: Options
  hints_enabled?: boolean
  hint?: string
  ms: number
  remaining: number
  width: number
  height: number
  progress: number
  warning: string
}
type Mode = 'quick' | 'copy' | 'save'
type Edit = {
  format: 'mp4' | 'gif' | 'webp'
  quality: number
  start: number
  end: number
  speed: number
  volume: [number, number]
  hints?: HintStyle
}
type Ask = 'discard' | 'retake' | 'quit'
const initial: Options = { fps: 24, delay: 0, quick: false, cursor: true, audio: [false, false] }
const defaults = (info: Info): Edit => ({
  format: 'mp4',
  quality: info.options.quick ? 2 : 1,
  start: 0,
  end: info.ms,
  speed: 1,
  volume: [100, 100],
  ...(info.options.keys ? { hints: hintDefaults } : {}),
})
function time(ms: number, precise = false) {
  const pad = (n: number) => String(n).padStart(2, '0')
  const seconds = Math.floor(ms / 1000)
  const hours = Math.floor(seconds / 3600)
  return (
    (hours ? pad(hours) + ':' : '') +
    pad(Math.floor(seconds / 60) % 60) +
    ':' +
    pad(seconds % 60) +
    (precise ? '.' + Math.floor((ms % 1000) / 100) : '')
  )
}
function plan(s: Session) {
  const r = s.area,
    x = Math.round(r.x),
    y = Math.round(r.y)
  const area = { x, y, w: Math.round(r.x + r.w) - x, h: Math.round(r.y + r.h) - y }
  const d = s.scene.displays.find(
    (m) => m.x <= x && m.y <= y && x + area.w <= m.x + m.w && y + area.h <= m.y + m.h,
  )
  if (!d || area.w < 32 || area.h < 32) return undefined
  const scale = s.k
  const w = Math.min(d.w, Math.ceil(556 / scale)),
    h = Math.min(d.h, Math.ceil(56 / scale)),
    gap = Math.ceil(9 / scale)
  const bottom = y + area.h + gap,
    above = y - gap - h
  const dock = {
    w,
    h,
    x: Math.round(clamp(x + (area.w - w) / 2, d.x, d.x + d.w - w)),
    y: bottom + h <= d.y + d.h ? bottom : above >= d.y ? above : d.y + d.h - h - gap,
  }
  return { area, dock, display: d }
}
const place = (r: Rect) => ({ left: r.x, top: r.y, width: r.w, height: r.h })
const source = (token: number, name: string) =>
  (mac && !navigator.webdriver ? 'azmedia://localhost/' : 'http://azmedia.localhost/') +
  token +
  '/' +
  name

function Choice({
  label,
  value,
  set,
  labels,
}: {
  label: string
  value: number
  set: (n: number) => void
  labels: [number, string][]
}) {
  return (
    <label className="rec-choice" title={label}>
      <select
        aria-label={label}
        value={value}
        onChange={(e) => {
          set(+e.target.value)
          e.currentTarget.blur()
        }}
      >
        {labels.map(([id, text]) => (
          <option key={id} value={id}>
            {text}
          </option>
        ))}
      </select>
      <ChevronDown size={13} />
    </label>
  )
}

function Setup({
  s,
  camera,
  toggleKeys,
  options: o,
  set,
  begin,
  back,
  error,
  busy,
}: {
  s: Session
  camera: ReturnType<typeof useCameras>
  toggleKeys: () => void
  options: Options
  set: (o: Options) => void
  begin: () => void
  back: () => void
  error: string
  busy: boolean
}) {
  const p = plan(s)
  if (!p) return null
  const a = s.viewRect(p.area),
    d = s.viewRect(p.display)
  const width = Math.min(661, d.w - 16),
    height = width < 624 ? 129 : 78
  const top =
    a.y + a.h + 8 + height <= d.y + d.h
      ? a.y + a.h + 8
      : a.y - 10 - height >= d.y
        ? a.y - 10 - height
        : d.y + d.h - height - 8
  const left = clamp(a.x + (a.w - width) / 2, d.x + 8, d.x + d.w - width - 8)
  const above = top - d.y >= d.y + d.h - top - height
  const free = above ? top - d.y - 14 : d.y + d.h - top - height - 14
  const audio = (n: 0 | 1) => {
    const audio: [boolean, boolean] = [...o.audio]
    audio[n] = !audio[n]
    set({ ...o, audio })
  }
  return (
    <>
      <div className="rec-bound" style={place(a)} />
      {camera.lenses.map((lens, index) => (
        <CameraImage
          key={lens.device}
          id={s.scene.id}
          index={index}
          area={a}
          lens={lens}
          edit={camera}
          lost={camera.lost}
        />
      ))}
      {camera.panel && (
        <CameraPanel
          camera={camera}
          style={{
            left: clamp(left + width / 2 - 148, d.x + 8, d.x + d.w - 304),
            maxHeight: Math.max(92, free),
            ...(above ? { bottom: innerHeight - top + 8 } : { top: top + height + 8 }),
          }}
        />
      )}
      <div className="rec-setup" style={{ width, left, top }}>
        <div className="rec-meta">
          <Video size={15} />
          <b>录制屏幕</b>
          <span>
            {p.area.w} × {p.area.h}
          </span>
          <span role="status" data-error={!!error}>
            {error ||
              (o.keys
                ? '将显示快捷键和功能键，跳过普通文字'
                : s.history.items.length
                  ? '保留原标注，录制实时画面'
                  : o.quick
                    ? '停止后直接保存 MP4'
                    : '停止后可回放和裁剪')}
          </span>
        </div>
        <div className="rec-tools">
          <Choice
            label="帧率"
            value={o.fps}
            set={(fps) => set({ ...o, fps })}
            labels={[5, 16, 24, 30, 60].map((n) => [n, n + ' FPS'])}
          />
          <Choice
            label="录制延迟"
            value={o.delay}
            set={(delay) => set({ ...o, delay })}
            labels={[0, 1, 2, 3, 5, 10].map((n) => [n, n ? n + ' 秒延迟' : '无延迟'])}
          />
          <Choice
            label="录制模式"
            value={+o.quick}
            set={(v) => set({ ...o, quick: !!v })}
            labels={[
              [0, '普通录制'],
              [1, '快速录制'],
            ]}
          />
          <i />
          <button title="录制系统声音" aria-pressed={o.audio[0]} onClick={() => audio(0)}>
            {o.audio[0] ? <Volume2 /> : <VolumeX />}
          </button>
          <button title="录制麦克风" aria-pressed={o.audio[1]} onClick={() => audio(1)}>
            {o.audio[1] ? <Mic /> : <MicOff />}
          </button>
          <button
            title="显示鼠标指针"
            aria-pressed={o.cursor}
            onClick={() => set({ ...o, cursor: !o.cursor })}
          >
            <MousePointer2 />
          </button>
          <button
            title="显示按键 · 组合键与功能键"
            aria-pressed={!!o.keys}
            disabled={busy}
            onClick={toggleKeys}
          >
            <Keyboard />
          </button>
          <button
            title="摄像头叠加"
            aria-pressed={camera.lenses.length > 0}
            aria-expanded={camera.panel}
            onClick={() => camera.show(!camera.panel)}
          >
            <Webcam />
          </button>
          <i />
          <button title="返回选区  Esc" disabled={busy} onClick={back}>
            <X />
          </button>
          <button className="rec-red" title="开始录制  Enter" disabled={busy} onClick={begin}>
            <span />
            {busy ? '准备中' : '录制'}
          </button>
        </div>
      </div>
    </>
  )
}

function Player({
  info,
  edit,
  change,
  pause,
}: {
  info: Info
  edit: Edit
  change: (patch: Partial<Edit>) => void
  pause: boolean
}) {
  const player = useRef<HTMLVideoElement>(null),
    audio = useRef<(HTMLAudioElement | null)[]>([])
  const [ratio, aspect] = useState(info.width / Math.max(1, info.height) || 16 / 9)
  const [pos, position] = useState(0),
    [playing, toggle] = useState(false),
    [broken, warn] = useState(false)
  const total = Math.max(1, info.ms),
    minimum = Math.min(100, total)
  const pct = (n: number) => (100 * n) / total + '%'
  const sync = (seek = false) => {
    const v = player.current
    if (!v) return
    v.playbackRate = edit.speed
    for (const [i, track] of audio.current.entries()) {
      if (!track) continue
      track.volume = edit.format === 'mp4' ? edit.volume[i] / 100 : 0
      track.playbackRate = edit.speed
      if (seek || Math.abs(v.currentTime - track.currentTime) > 0.12)
        track.currentTime = v.currentTime
      if (v.paused || v.ended || v.seeking || pause) track.pause()
      else if (track.paused) void track.play().catch(() => {})
    }
  }
  function jump(ms: number) {
    const v = player.current
    if (!v) return
    const at = Math.round(clamp(ms, edit.start, edit.end))
    v.currentTime = at / 1000
    position(at)
    sync(true)
  }
  function play() {
    const v = player.current
    if (!v || pause) return
    if (!v.paused) {
      v.pause()
      return
    }
    if (pos < edit.start || pos >= edit.end - 10) jump(edit.start)
    void v.play().catch(() => warn(true))
    sync(true)
  }
  useEffect(() => {
    if (pause) player.current?.pause()
    sync()
  }, [pause, edit.speed, edit.volume, edit.format])
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || pause)
        return
      if (e.code === 'Space') play()
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight')
        jump(pos + ((e.key === 'ArrowLeft' ? -1 : 1) * 1000) / info.options.fps)
      else return
      e.preventDefault()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })
  useEffect(() => {
    let id = 0
    const tick = () => {
      const v = player.current
      if (!v || v.paused) return
      const current = Math.round(v.currentTime * 1000)
      if (current >= edit.end) {
        v.pause()
        position(edit.end)
        return
      }
      position(current)
      sync()
      id = requestAnimationFrame(tick)
    }
    if (playing) id = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(id)
  }, [playing, edit])
  function trim(start: number, end: number, first: boolean) {
    player.current?.pause()
    // A drag only changes its own endpoint, even after crossing the other thumb.
    const a = first ? clamp(Math.round(start), 0, edit.end - minimum) : edit.start,
      b = first ? edit.end : clamp(Math.round(end), edit.start + minimum, total)
    change({ start: a, end: b })
    const at = first ? a : Math.max(a, b - 40)
    if (player.current) player.current.currentTime = at / 1000
    position(at)
  }
  return (
    <>
      <div className="rec-picture">
        <video
          ref={player}
          preload="auto"
          playsInline
          muted
          src={source(info.token, 'preview.mp4')}
          onLoadedMetadata={() => {
            const v = player.current
            if (v?.videoHeight) aspect(v.videoWidth / v.videoHeight)
            warn(false)
            sync(true)
          }}
          onPlay={() => {
            toggle(true)
            sync(true)
          }}
          onPause={() => {
            toggle(false)
            sync()
          }}
          onEnded={() => {
            toggle(false)
            position(edit.end)
            sync()
          }}
          onSeeked={() => sync(true)}
          onError={() => warn(true)}
          onClick={play}
        />
        {edit.hints && <Captions style={edit.hints} token={info.token} at={pos} ratio={ratio} />}
        {info.options.audio.map(
          (active, i) =>
            active && (
              <audio
                key={i}
                ref={(el) => {
                  audio.current[i] = el
                }}
                preload="auto"
                src={source(info.token, i ? 'mic.wav' : 'system.wav')}
              />
            ),
        )}
        {broken ? (
          <span>此设备暂时不能预览，可直接导出文件</span>
        ) : (
          !playing && (
            <button title="播放回放" onClick={play}>
              <Play fill="currentColor" />
            </button>
          )
        )}
      </div>
      <div className="rec-transport">
        <button title={playing ? '暂停回放' : '播放'} onClick={play}>
          {playing ? <Pause /> : <Play />}
        </button>
        <span>
          {time(pos, true)} <small>/ {time(total, true)}</small>
        </span>
        <div className="rec-track">
          <div className="rec-strip">
            <i style={{ left: pct(edit.start), right: pct(total - edit.end) }} />
            <b style={{ left: pct(pos) }} />
          </div>
          <input
            aria-label="回放进度"
            type="range"
            min="0"
            max={total}
            value={pos}
            onChange={(e) => jump(+e.target.value)}
          />
          <input
            className="rec-trim"
            aria-label="裁剪起点"
            type="range"
            min="0"
            max={total}
            value={edit.start}
            onChange={(e) => trim(+e.target.value, edit.end, true)}
          />
          <input
            className="rec-trim"
            aria-label="裁剪终点"
            type="range"
            min="0"
            max={total}
            value={edit.end}
            onChange={(e) => trim(edit.start, +e.target.value, false)}
          />
        </div>
        <Choice
          label="播放与导出倍速"
          value={edit.speed}
          set={(speed) => change({ speed })}
          labels={[0.5, 0.75, 1, 1.25, 1.5, 2].map((n) => [n, n + '×'])}
        />
        <button title="清除裁剪" onClick={() => trim(0, total, true)}>
          <RotateCcw size={16} />
        </button>
      </div>
    </>
  )
}

function Review({
  info,
  edit,
  change,
  save,
  stop,
  retake,
  back,
  error,
  blocked,
  saved,
  recovered,
}: {
  info: Info
  edit: Edit
  change: (patch: Partial<Edit>) => void
  save: (mode: Mode) => void
  stop: () => void
  retake: () => void
  back: () => void
  error: string
  blocked: boolean
  saved: string
  recovered: boolean
}) {
  const exporting = info.phase === 'exporting'
  return (
    <section className="rec-review" aria-label="录制回放">
      <div className="rec-top">
        <Film />
        <strong>{recovered ? '恢复的录制' : '录制回放'}</strong>
        <small>
          {info.width > 0 && info.width + ' × ' + info.height + ' · '}
          {info.options.fps} FPS
        </small>
        <span />
        {edit.hints && <HintPanel style={edit.hints} change={(hints) => change({ hints })} />}
        {!recovered && (
          <button disabled={blocked} onClick={retake}>
            <RotateCcw size={15} />
            重新录制
          </button>
        )}
        <button disabled={blocked} title="关闭回放  Esc" onClick={back}>
          <X />
        </button>
      </div>
      <Player info={info} edit={edit} change={change} pause={blocked} />
      <div className="rec-bottom">
        <div className="rec-info">
          <Scissors size={15} />
          <span>
            {time(edit.start, true)} – {time(edit.end, true)} · 导出{' '}
            {time((edit.end - edit.start) / edit.speed, true)}
          </span>
          {edit.format === 'mp4' ? (
            info.options.audio.map(
              (active, i) =>
                active && (
                  <label key={i}>
                    {i ? <Mic size={15} /> : <Volume2 size={15} />}
                    <input
                      type="range"
                      min="0"
                      max="100"
                      aria-label={i ? '麦克风音量' : '系统音量'}
                      value={edit.volume[i]}
                      onChange={(e) => {
                        const volume: [number, number] = [...edit.volume]
                        volume[i] = +e.target.value
                        change({ volume })
                      }}
                    />
                    {edit.volume[i]}%
                  </label>
                ),
            )
          ) : (
            <span>动图不含声音</span>
          )}
        </div>
        <div className="rec-outputs">
          <div className="rec-formats">
            {(['mp4', 'gif', 'webp'] as const).map((f) => (
              <button
                key={f}
                aria-pressed={edit.format === f}
                onClick={() => change({ format: f })}
              >
                {f === 'webp' ? 'WebP' : f.toUpperCase()}
              </button>
            ))}
          </div>
          <Choice
            label="导出画质"
            value={edit.quality}
            set={(quality) => change({ quality })}
            labels={[
              [0, '轻量画质'],
              [1, '标准画质'],
              [2, '高清画质'],
            ]}
          />
          <span />
          {exporting ? (
            <>
              <progress max={100} value={info.progress} />
              <button onClick={stop}>取消导出</button>
            </>
          ) : (
            <>
              <button
                disabled={blocked}
                onClick={() => save('copy')}
                title={'保存并复制文件  ' + command + '+C'}
              >
                <Copy size={16} />
                复制
              </button>
              <button
                disabled={blocked}
                onClick={() => save('quick')}
                title={'快速保存  ' + command + '+Shift+S'}
              >
                <Download size={16} />
                快速保存
              </button>
              <button
                disabled={blocked}
                className="rec-primary"
                onClick={() => save('save')}
                title={'另存为  ' + command + '+S'}
              >
                <Save size={16} />
                保存
              </button>
            </>
          )}
        </div>
        {(error || info.warning || saved) && (
          <div
            role="status"
            className="rec-note"
            data-error={!!(error || (!saved && info.warning))}
            title={error || saved || info.warning}
          >
            {error || saved || info.warning}
          </div>
        )}
      </div>
    </section>
  )
}

export function Recorder({
  session: s,
  recovered,
  onClose,
}: {
  session?: Session
  recovered?: Info
  onClose: () => void
}) {
  const [options, choose] = useState<Options>(recovered?.options ?? initial)
  const [info, update] = useState<Info | undefined>(recovered)
  const [edit, setEdit] = useState<Edit | undefined>(recovered && defaults(recovered))
  const [busy, wait] = useState(false),
    [saving, exporting] = useState(false)
  const [error, fail] = useState(''),
    [saved, success] = useState('')
  const [ask, question] = useState<Ask>()
  const [stalled, stall] = useState('')
  const resumeOnCancel = useRef(false)
  const camera = useCameras(s?.scene.id, fail)
  const [brush, paint] = useState<Brush | null>(null)
  const lastBrush = useRef(firstBrush)
  // At retake the webview can still have the small floating dock's dimensions.
  const selection = useRef<ReturnType<typeof plan>>()
  const brushPending = useRef(false)
  async function toggleKeys() {
    if (options.keys) {
      choose({ ...options, keys: false })
      return
    }
    wait(true)
    fail('')
    try {
      if (!(await invoke<boolean>('recording_key_access')))
        throw Error('请在系统设置中允许输入监控，再次点击启用')
      choose((o) => ({ ...o, keys: true }))
    } catch (e) {
      fail(describe(e))
    } finally {
      wait(false)
    }
  }
  async function setBrush(next: Brush | null, action: InkAction = 'set') {
    if (!info || !live || brushPending.current) return
    brushPending.current = true
    try {
      await invoke('recording_brush', { token: info.token, brush: next, action })
      if (next) lastBrush.current = next
      paint(next)
    } catch (e) {
      fail(describe(e))
    } finally {
      brushPending.current = false
    }
  }
  useEvent<number>('ink-leave', (token) => {
    if (token === info?.token) paint(null)
  })
  const sequence = useRef(0),
    quick = useRef(false)
  const phase = info?.phase
  const live = phase === 'recording' || phase === 'paused'
  const reviewing = phase === 'review' || phase === 'exporting'
  const incoming = phase === 'starting' || phase === 'countdown'
  const request = (kind: string) => invoke<Info>('recording_op', { kind, token: info?.token })
  useEffect(() => {
    if (s && !plan(s)) {
      onClose()
      s.tip('请在同一显示器内框选至少 32 × 32 的区域')
    }
  }, [])
  function accept(v: Info) {
    update(v)
    if (v.phase === 'review') setEdit((prev) => prev ?? defaults(v))
  }
  useEffect(() => {
    if (!info || busy || stalled || phase === 'failed' || (phase === 'review' && !saving)) return
    let active = true,
      timeout = 0
    const epoch = sequence.current
    let misses = 0,
      deadline = 0
    async function poll() {
      try {
        const result = await Promise.race([
          request('status'),
          new Promise<never>((_, reject) => {
            deadline = window.setTimeout(() => reject(Error('状态查询超时')), 2500)
          }),
        ])
        if (!active || sequence.current !== epoch) return
        misses = 0
        accept(result)
        timeout = window.setTimeout(poll, 150)
      } catch (e) {
        if (!active || sequence.current !== epoch) return
        if (describe(e) === 'expired') {
          onClose()
          return
        }
        if (++misses < 4) timeout = window.setTimeout(poll, 150 * 2 ** (misses - 1))
        else if (!saving) stall(describe(e) || '状态查询失败')
        else timeout = window.setTimeout(poll, 1200)
      } finally {
        clearTimeout(deadline)
      }
    }
    timeout = window.setTimeout(poll, 120)
    return () => {
      active = false
      clearTimeout(timeout)
      clearTimeout(deadline)
    }
  }, [phase, info?.token, busy, saving, stalled, sequence.current])
  async function begin(retake = false) {
    if (!s || busy || camera.busy) return
    paint(null)
    camera.show(false)
    const p = retake ? selection.current : plan(s)
    if (!p) return
    selection.current = p
    quick.current = false
    wait(true)
    fail('')
    success('')
    setEdit(undefined)
    try {
      if (retake) await camera.reopen()
      const v = await invoke<Info>('recording_begin', {
        lenses: camera.lenses,
        id: s.scene.id,
        options,
        area: p.area,
        dock: p.dock,
      })
      accept(v)
    } catch (e) {
      fail(describe(e))
    } finally {
      wait(false)
    }
  }
  async function control(kind: string) {
    if (!info || busy) return
    ++sequence.current
    wait(true)
    fail('')
    const epoch = sequence.current
    try {
      const response = await request(kind)
      if (kind !== 'cancel' && sequence.current === epoch) accept(response)
    } catch (e) {
      fail(describe(e))
    } finally {
      wait(false)
    }
  }
  async function close(retake = false, keep = false, savedTake = false, quit = false) {
    if (!info) {
      onClose()
      return
    }
    ++sequence.current
    wait(true)
    fail('')
    try {
      await request((keep ? 'keep' : 'close') + (quit ? '-quit' : ''))
      stall('')
      question(undefined)
      update(undefined)
      setEdit(undefined)
      success('')
      if (retake) {
        await begin(true)
        return
      }
      onClose()
      if (s && savedTake) await s.close()
    } catch (e) {
      if (describe(e) === 'expired') {
        onClose()
        return
      }
      if (stalled) stall(describe(e) + ' · Esc 可选择放弃')
      question(undefined)
      fail(describe(e))
    } finally {
      wait(false)
    }
  }
  function dismissPrompt() {
    question(undefined)
    if (resumeOnCancel.current && phase === 'paused') void control('resume')
    resumeOnCancel.current = false
  }
  function confirm(what: Ask) {
    if (busy || saving) return
    if (!info) {
      onClose()
      return
    }
    const quit = what === 'quit'
    if (stalled) {
      if (quit) question('quit')
      return
    }
    if (phase === 'countdown' || phase === 'starting') {
      void close(false, false, false, quit)
      return
    }
    if (phase === 'failed' && quit) {
      question(what)
      return
    }
    if (phase === 'failed' || phase === 'stopping') {
      if (quit || phase === 'failed') void close(false, true, false, quit)
      return
    }
    resumeOnCancel.current = phase === 'recording'
    if (resumeOnCancel.current) void control('pause')
    if (saved && what !== 'retake') {
      void close(false, false, true, quit)
      return
    }
    question(what)
  }
  async function save(mode: Mode, fast = false) {
    if (!info || !edit || saving || busy || phase !== 'review') return
    fail('')
    exporting(true)
    try {
      const ticket = mode === 'copy' ? await reserveCopy() : undefined
      const receipt = await invoke<{ path: string; message: string } | null>('recording_export', {
        token: info.token,
        mode,
        edit,
        ticket,
      })
      if (receipt) {
        success(receipt.message + ' · ' + receipt.path)
        if (fast) {
          await close(false, false, true)
          return
        }
      }
    } catch (e) {
      fail(describe(e))
    } finally {
      ++sequence.current
      exporting(false)
      update((v) => v && { ...v, phase: 'review', progress: 0 })
    }
  }
  useEffect(() => {
    if (
      phase === 'review' &&
      edit &&
      info?.options.quick &&
      !quick.current &&
      !busy &&
      !info.warning
    ) {
      quick.current = true
      void save('quick', true)
    }
  }, [phase, info?.options.quick, edit, busy])
  useEvent<string>('record-control', (kind) => {
    if (ask || busy) return
    if (saving) {
      if (kind === 'quit') fail('正在导出，完成或取消导出后即可退出')
      return
    }
    if (kind === 'quit') confirm('quit')
    else if (stalled) return
    else if (kind === 'record-pause') {
      if (live) void control(phase === 'paused' ? 'resume' : 'pause')
    } else if (live) void control('stop')
    else if (incoming) void close()
  })
  useEvent('close-pin', () => confirm('discard'))
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.repeat || e.isComposing || busy) return
      const k = e.key.toLowerCase(),
        mod = e.ctrlKey || e.metaKey
      if (stalled && !ask) {
        if (k === 'escape') {
          question('discard')
          e.preventDefault()
          e.stopImmediatePropagation()
        }
        return
      }
      if (k === 'escape') {
        if (ask) dismissPrompt()
        else if (live && brush) void setBrush(null)
        else if (!info && camera.panel) camera.show(false)
        else if (saving) void control('cancel')
        else confirm('discard')
      } else if (ask || saving || e.target instanceof HTMLSelectElement) return
      else if (live && brush && mod && (k === 'z' || k === 'y'))
        void setBrush(brush, k === 'y' || e.shiftKey ? 'redo' : 'undo')
      else if (live && !mod && k === 'p') void setBrush(brush ? null : lastBrush.current)
      else if (reviewing && mod && (k === 's' || k === 'c'))
        void save(k === 'c' ? 'copy' : e.shiftKey ? 'quick' : 'save')
      else if (!info && (k === 'enter' || k === 'g')) void begin()
      else if (live && k === ' ') void control(phase === 'paused' ? 'resume' : 'pause')
      else if (live && (k === 'enter' || k === 'g')) void control('stop')
      else return
      e.preventDefault()
      e.stopImmediatePropagation()
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  })
  if (!s && !info) return null
  if (s && !info)
    return (
      <Setup
        s={s}
        options={options}
        set={choose}
        camera={camera}
        toggleKeys={toggleKeys}
        begin={() => void begin()}
        busy={busy || camera.busy}
        error={error}
        back={onClose}
      />
    )
  if (!info) return null
  const d = s && plan(s)?.display
  const v = s && d ? s.viewRect(d) : { x: 0, y: 0, w: innerWidth, h: innerHeight }
  const fullscreen = reviewing || phase === 'failed'
  const fast =
    reviewing && info.options.quick && !info.warning && !error && (!quick.current || saving)
  const failed = phase === 'failed'
  return (
    <div className="rec-root" data-full={fullscreen}>
      <div className="rec-shell" style={fullscreen ? place(v) : undefined}>
        {stalled && !ask ? (
          <div className="rec-confirm rec-retry" role="alert">
            <div>
              <b title={stalled}>{error || '录制状态同步失败'}</b>
              <button
                className="rec-primary"
                disabled={busy}
                onClick={() => {
                  fail('')
                  stall('')
                }}
              >
                重试
              </button>
              <button disabled={busy} onClick={() => close(false, true)}>
                保留草稿并返回
              </button>
            </div>
          </div>
        ) : fast ? (
          <div className="rec-fast">
            <Film />
            <strong>正在保存 MP4</strong>
            <progress value={info.progress} max={100} />
            <button disabled={phase !== 'exporting' || busy} onClick={() => control('cancel')}>
              取消导出
            </button>
          </div>
        ) : reviewing && edit ? (
          <Review
            info={info}
            edit={edit}
            change={(p) => {
              if (!saving) {
                success('')
                setEdit({ ...edit, ...p })
              }
            }}
            save={(mode) => void save(mode)}
            stop={() => void control('cancel')}
            retake={() => confirm('retake')}
            back={() => confirm('discard')}
            saved={saved}
            recovered={!!recovered}
            blocked={busy || saving || !!ask}
            error={error}
          />
        ) : failed ? (
          <div className="rec-failure">
            <Video />
            <strong>录制未完成</strong>
            <p>{error || info.warning}</p>
            <button onClick={() => close()}>放弃并返回</button>
            <button className="rec-primary" onClick={() => close(false, true)}>
              保留草稿并返回
            </button>
          </div>
        ) : !ask ? (
          <div className="rec-live" data-paused={phase === 'paused'}>
            <button
              title="移动工具栏"
              onPointerDown={(e) => {
                if (e.button === 0) void win.startDragging().catch((e) => fail(describe(e)))
              }}
            >
              <GripVertical />
            </button>
            {brush && live ? (
              <InkControls brush={brush} send={setBrush} />
            ) : (
              <>
                <i />
                <strong>
                  {incoming
                    ? phase === 'countdown'
                      ? info.remaining + ' 秒后开始'
                      : '正在准备…'
                    : phase === 'stopping'
                      ? '整理录制…'
                      : time(info.ms)}
                </strong>
                {!incoming && live && (
                  <small className="rec-current-key">
                    {phase === 'paused' ? '已暂停' : info.hint || info.options.fps + ' FPS'}
                  </small>
                )}
                <span />
                {live && (
                  <>
                    {camera.lenses.length > 0 && (
                      <span className="rec-camera-count" title="正在叠加摄像头">
                        <Webcam size={15} />
                        {camera.lenses.length}
                      </span>
                    )}
                    {info.options.keys && (
                      <button
                        title="按键显示"
                        aria-pressed={!!info.hints_enabled}
                        disabled={busy}
                        onClick={() => control('toggle-keys')}
                      >
                        <Keyboard />
                      </button>
                    )}
                    <button
                      title="实时标注  P"
                      disabled={busy}
                      onClick={() => setBrush(lastBrush.current)}
                    >
                      <PenLine />
                    </button>
                  </>
                )}
              </>
            )}
            {live && (
              <>
                <button
                  title={phase === 'paused' ? '继续录制  空格' : '暂停录制  空格'}
                  disabled={busy}
                  onClick={() => control(phase === 'paused' ? 'resume' : 'pause')}
                >
                  {phase === 'paused' ? <Play /> : <Pause />}
                </button>
                <button
                  className="rec-red"
                  title="停止录制  Enter"
                  disabled={busy}
                  onClick={() => control('stop')}
                >
                  <Square size={13} fill="currentColor" />
                  {!brush && '停止'}
                </button>
                {!brush && (
                  <button title="重新录制" disabled={busy} onClick={() => confirm('retake')}>
                    <RotateCcw />
                  </button>
                )}
              </>
            )}
            {!brush && phase !== 'stopping' && (
              <button title={incoming ? '取消录制' : '放弃录制'} onClick={() => confirm('discard')}>
                <X />
              </button>
            )}
            {error && (
              <button className="rec-error" title={error} onClick={() => fail('')}>
                !
              </button>
            )}
          </div>
        ) : null}
        {ask && (
          <div className="rec-confirm" role="dialog" aria-modal="true">
            <div>
              <b>
                {ask === 'retake'
                  ? '丢弃当前内容并重新录制？'
                  : ask === 'quit'
                    ? '退出 Az-Screen？'
                    : '放弃这段录制？'}
              </b>
              <button disabled={busy} onClick={dismissPrompt}>
                取消
              </button>
              {live && !stalled && ask === 'quit' && (
                <button
                  disabled={busy}
                  onClick={() => {
                    question(undefined)
                    void control('stop')
                  }}
                >
                  停止并回放
                </button>
              )}
              {(reviewing || ((live || failed || stalled) && ask === 'quit')) && (
                <button
                  disabled={busy}
                  className="rec-primary"
                  onClick={() => close(false, true, false, ask === 'quit')}
                >
                  {ask === 'quit' ? '保留草稿退出' : '保留草稿'}
                </button>
              )}
              <button
                disabled={busy}
                className="rec-red"
                onClick={() => close(ask === 'retake', false, false, ask === 'quit')}
              >
                {ask === 'retake' ? '重新录制' : ask === 'quit' ? '放弃退出' : '放弃'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
type Draft = { id: string; created: number; ms: number | null; bytes: number; usable: boolean }
function draftDetails(d: Draft) {
  const when = new Date(d.created).toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  })
  const size = d.bytes / 1024 ** 2
  return [
    when,
    !d.usable ? '没有视频分片' : d.ms ? time(d.ms, true) : '待整理',
    size >= 1024 ? (size / 1024).toFixed(2) + ' GB' : size.toFixed(1) + ' MB',
  ].join(' · ')
}
export function Recovery({ host }: { host: HTMLDivElement | null }) {
  const [drafts, list] = useState<Draft[]>([])
  const [confirm, ask] = useState<string>()
  const [expanded, expand] = useState(false)
  const [info, set] = useState<Info>()
  const [error, fail] = useState('')
  const [busy, wait] = useState(false)
  const revision = useRef(0)
  useEffect(() => {
    if (info || busy) return
    const refresh = () => {
      const epoch = ++revision.current
      void invoke<Draft[]>('recording_drafts')
        .then((rows) => {
          if (epoch !== revision.current) return
          list(rows)
          ask(undefined)
          if (rows.length < 2) expand(false)
        })
        .catch((e) => {
          if (epoch === revision.current) fail(describe(e))
        })
    }
    refresh()
    window.addEventListener('focus', refresh)
    return () => {
      ++revision.current
      window.removeEventListener('focus', refresh)
    }
  }, [info, busy])
  async function act(kind: 'discard' | 'open', draft: Draft) {
    if (busy || (kind === 'discard' && confirm !== draft.id)) return
    ++revision.current
    wait(true)
    fail('')
    ask(undefined)
    try {
      const v = await invoke<Info | null>('recording_recover', { kind, id: draft.id })
      if (v) set(v)
    } catch (e) {
      fail(describe(e))
    } finally {
      wait(false)
    }
  }
  if (info) return <Recorder recovered={info} onClose={() => set(undefined)} />
  const many = drafts.length > 1
  if (!host || (!drafts.length && !error)) return null
  return createPortal(
    <div
      className="rec-recover"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          if (confirm) ask(undefined)
          else expand(false)
        }
      }}
    >
      {many && (
        <div className="rec-draft-heading">
          <Film size={16} />
          <strong>{drafts.length} 份录屏草稿</strong>
          <button
            onClick={() => {
              expand(!expanded)
              ask(undefined)
            }}
            aria-expanded={expanded}
          >
            {expanded ? '收起' : '查看草稿'}
            <ChevronDown size={15} />
          </button>
        </div>
      )}
      {error && (
        <div className="rec-draft-error" role="alert">
          {error}
          <button aria-label="关闭提示" onClick={() => fail('')}>
            <X size={14} />
          </button>
        </div>
      )}
      {(!many || expanded) && drafts.length > 0 && (
        <div className="rec-draft-list">
          {drafts.map((d) => {
            const deleting = confirm === d.id
            return (
              <div key={d.id} className="rec-draft-row">
                <Film size={18} />
                <div>
                  {(deleting || !many) && (
                    <strong>{deleting ? '删除这份录屏草稿？' : '有一份未保存的录屏'}</strong>
                  )}
                  <small>{draftDetails(d)}</small>
                </div>
                <button disabled={busy} onClick={() => ask(deleting ? undefined : d.id)}>
                  {deleting ? '取消' : '丢弃'}
                </button>
                <button
                  disabled={busy || (!deleting && !d.usable)}
                  className={deleting ? 'rec-delete' : 'rec-primary'}
                  onClick={() => void act(deleting ? 'discard' : 'open', d)}
                >
                  {deleting ? '确认删除' : '恢复录制'}
                </button>
              </div>
            )
          })}
        </div>
      )}
    </div>,
    host,
  )
}
