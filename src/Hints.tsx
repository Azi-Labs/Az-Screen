import { Keyboard, X } from 'lucide-react'
import { useState, useEffect } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { caption, type Hint, type HintStyle } from './presentation'

export function HintPanel({ style, change }: { style: HintStyle; change: (s: HintStyle) => void }) {
  const [open, show] = useState(false)
  const set = (patch: Partial<HintStyle>) => change({ ...style, ...patch })
  return (
    <div className="rec-hints">
      <button aria-expanded={open} onClick={() => show(!open)}>
        <Keyboard size={17} />
        按键样式
      </button>
      {open && (
        <section className="rec-hint-panel" aria-label="按键样式">
          <header>
            <b>显示按键</b>
            <button title="收起按键设置" onClick={() => show(false)}>
              <X size={15} />
            </button>
          </header>
          <div>
            <label>
              <input
                type="checkbox"
                checked={style.shortcuts}
                onChange={() => set({ shortcuts: !style.shortcuts })}
              />
              组合键
            </label>
            <label>
              <input
                type="checkbox"
                checked={style.navigation}
                onChange={() => set({ navigation: !style.navigation })}
              />
              功能与导航键
            </label>
          </div>
          <div>
            <button aria-pressed={!style.top} onClick={() => set({ top: false })}>
              底部
            </button>
            <button aria-pressed={style.top} onClick={() => set({ top: true })}>
              顶部
            </button>
            <span />
            <button aria-pressed={!style.light} onClick={() => set({ light: false })}>
              深色
            </button>
            <button aria-pressed={style.light} onClick={() => set({ light: true })}>
              浅色
            </button>
          </div>
          <label>
            大小
            <input
              aria-label="按键大小"
              type="range"
              min={24}
              max={80}
              step={2}
              value={style.size}
              onChange={(e) => set({ size: +e.target.value })}
            />
            <output>{style.size}</output>
          </label>
          <label>
            停留
            <input
              aria-label="按键停留"
              type="range"
              min={500}
              max={3000}
              step={100}
              value={style.hold}
              onChange={(e) => set({ hold: +e.target.value })}
            />
            <output>{(style.hold / 1000).toFixed(1)} 秒</output>
          </label>
          <p>
            {!style.navigation && !style.shortcuts
              ? '已隐藏全部按键，导出时也不会显示。'
              : '只在本次回放和导出中显示，草稿不保存按键。'}
          </p>
        </section>
      )}
    </div>
  )
}

export function Captions({
  style,
  token,
  at,
  ratio,
}: {
  style: HintStyle
  token: number
  at: number
  ratio: number
}) {
  const [events, list] = useState<Hint[]>([])
  const [failed, fail] = useState(false)
  useEffect(() => {
    let disposed = false
    invoke<Hint[]>('recording_hints', { token })
      .then((items) => {
        if (!disposed) list(items)
      })
      .catch(() => {
        if (!disposed) fail(true)
      })
    return () => {
      disposed = true
    }
  }, [token])
  const label = caption(events, style, at)
  if (failed) return <span>按键预览暂不可用</span>
  return label ? (
    <div
      className="rec-caption"
      style={{ aspectRatio: String(ratio), width: `min(100cqw, ${ratio * 100}cqh)` }}
    >
      <kbd
        style={{
          [style.top ? 'top' : 'bottom']: '4.7%',
          fontSize: `${Math.min(style.size / 10.8, (ratio * 100) / 15)}cqh`,
        }}
        data-light={style.light}
      >
        {label}
      </kbd>
    </div>
  ) : null
}
