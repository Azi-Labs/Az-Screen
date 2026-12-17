import { useEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { Check, Copy, EyeOff, GripHorizontal, PencilLine, X } from 'lucide-react'
import { clamp, type Scene } from './model'
import { colorValue } from './recognition'
import { describe, mac, managePin, nudgePin, option, useEvent, win, writeText } from './bridge'

export function Card({ scene }: { scene: Scene }) {
  const { id } = scene
  const [value, set] = useState(scene.card!),
    [opacity, fade] = useState(scene.cardOpacity ?? 1)
  const [draft, edit] = useState<string>(),
    [message, show] = useState('')
  const revision = useRef(0),
    timer = useRef<number>(),
    saving = useRef<number>(),
    closing = useRef(false)
  const color = colorValue(value)
  function tip(e: unknown) {
    show(describe(e))
    clearTimeout(timer.current)
    timer.current = window.setTimeout(() => show(''), 1500)
  }
  function save() {
    clearTimeout(saving.current)
    saving.current = window.setTimeout(() => {
      if (!closing.current)
        void invoke('checkpoint', {
          id,
          card: value,
          model: { opacity },
          revision: ++revision.current,
        }).catch(tip)
    }, 200)
  }
  function hide() {
    void managePin(id, 'hide').catch(tip)
  }
  function resetSize() {
    void option('resize', 360).catch(tip)
  }
  function close() {
    if (closing.current) return
    closing.current = true
    void invoke('dismiss', { id, card: draft?.trim() ? draft : value, model: { opacity } }).catch(
      (e) => {
        closing.current = false
        tip(e)
      },
    )
  }
  function done() {
    if (!draft?.trim()) return tip('请输入文字或颜色')
    if (new TextEncoder().encode(draft).length > 256 * 1024) return tip('文字过长，请分段保存')
    set(draft)
    edit(undefined)
  }
  async function copy(content: string) {
    try {
      await writeText(id, content)
      tip('已复制')
    } catch (e) {
      if (describe(e) !== 'expired') tip(e)
    }
  }
  useEvent('close-pin', close)
  useEvent('tauri://move', save)
  useEffect(() => {
    void invoke('present', { id })
      .then(() => {
        if (!scene.restored) void invoke('record_card', { id, color: !!color }).catch(tip)
      })
      .catch((e) => void invoke('failed', { id, message: describe(e) }))
    return () => {
      clearTimeout(timer.current)
      clearTimeout(saving.current)
    }
  }, [id])
  useEffect(save, [value, opacity])
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (e.isComposing || e.keyCode === 229) return
      const mod = e.ctrlKey || e.metaKey,
        k = e.key.toLowerCase()
      if (k === 'escape') {
        if (draft !== undefined) edit(undefined)
        else close()
      } else if (draft !== undefined) {
        if (mod && k === 'enter') done()
        else return
      } else if (mod && k === 'c')
        void copy(window.getSelection()?.toString() || color?.hex || value)
      else if (!mod && k === 'e') edit(value)
      else if (!mod && !e.altKey && !e.shiftKey && k === 'b') {
        if (!e.repeat) hide()
      } else if (!mod && !e.altKey && k.startsWith('arrow')) nudgePin(e, tip)
      else if (k === '0') resetSize()
      else return
      e.preventDefault()
    }
    const wheel = (e: WheelEvent) => {
      const el = e.target instanceof Element ? e.target.closest('.note,textarea') : null
      if (el && el.scrollHeight > el.clientHeight && !e.ctrlKey && !e.metaKey && !e.shiftKey) return
      e.preventDefault()
      const d = e.deltaY < 0 ? 1 : -1
      if (e.ctrlKey || e.metaKey) fade(clamp(Math.round(opacity * 20 + d) / 20, 0.15, 1))
      else
        void option(
          'resize',
          clamp(innerWidth * (mac ? 1 : devicePixelRatio) * (d > 0 ? 1.1 : 1 / 1.1), 210, 1800),
          e.clientX / innerWidth,
          e.clientY / innerHeight,
        ).catch(tip)
    }
    window.addEventListener('wheel', wheel, { passive: false })
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('wheel', wheel)
      window.removeEventListener('keydown', key)
    }
  })
  const drag = (e: React.PointerEvent) => {
    if (e.button === 0) void win.startDragging().catch(tip)
  }
  return (
    <div
      className="editor pinned card"
      style={{ opacity }}
      onPointerDown={(e) => {
        if (draft === undefined && e.button === 1 && !(e.target as Element).closest('button')) {
          e.preventDefault()
          resetSize()
        }
      }}
    >
      <div className="cardbar">
        <div onPointerDown={drag}>
          <GripHorizontal />
          {draft !== undefined ? '编辑贴图' : color ? '颜色' : '文字'}
        </div>
        {draft === undefined ? (
          <>
            <button title="编辑  E" onClick={() => edit(value)}>
              <PencilLine />
            </button>
            <button title="复制" onClick={() => copy(color?.hex ?? value)}>
              <Copy />
            </button>
            <button title="隐藏贴图  B" onClick={hide}>
              <EyeOff />
            </button>
          </>
        ) : (
          <button title="保存修改" onClick={done}>
            <Check />
          </button>
        )}
        <button
          title={draft === undefined ? '关闭贴图' : '取消修改'}
          onClick={() => (draft === undefined ? close() : edit(undefined))}
        >
          <X />
        </button>
      </div>
      {draft !== undefined ? (
        <textarea
          aria-label="编辑贴图"
          autoFocus
          spellCheck={false}
          value={draft}
          onChange={(e) => edit(e.target.value)}
        />
      ) : color ? (
        <div className="colorpin">
          <i onPointerDown={drag} style={{ background: color.hex }} />
          {Object.entries(color).map(([k, v]) => (
            <button key={k} title={'复制 ' + k.toUpperCase()} onClick={() => copy(v)}>
              {v}
              <Copy size={13} />
            </button>
          ))}
        </div>
      ) : (
        <div
          className="note"
          onDoubleClick={() => edit(value)}
          onPointerDown={(e) => {
            if (e.altKey || e.target === e.currentTarget) {
              e.preventDefault()
              drag(e)
            }
          }}
        >
          <span>{value}</span>
        </div>
      )}
      {message && (
        <div role="status" className="toast">
          {message}
        </div>
      )}
    </div>
  )
}
