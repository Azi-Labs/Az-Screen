import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  Columns2,
  Copy,
  Download,
  Eye,
  EyeOff,
  GripVertical,
  Image as ImageIcon,
  Languages,
  Pin,
  RefreshCw,
  X,
} from 'lucide-react'
import {
  command,
  describe,
  output,
  recognize,
  reserveCopy,
  translateImage,
  translateTexts,
  writeText,
  type TranslateResult,
} from './bridge'
import { clamp, placement, translateDefaults, type Point, type TranslateProvider } from './model'
import {
  groupOcrLines,
  renderTranslatedCanvas,
  sampleBlockColors,
  TRANSLATE_LANGS,
  TRANSLATE_PROVIDERS,
  type TextBlock,
} from './translate'
import type { Session } from './session'
import { viewport } from './Toolbar'

export function Translator({ s }: { s: Session }) {
  const cfg = s.translatePrefs ?? translateDefaults
  const [provider, setProvider] = useState<TranslateProvider>(cfg.provider)
  const [target, setTarget] = useState<string>(cfg.target)
  const [explicitTarget, setExplicitTarget] = useState(false)
  const [blocks, setBlocks] = useState<TextBlock[]>([])
  const [result, setResult] = useState<TranslateResult>()
  const [showOriginal, setShowOriginal] = useState(false)
  const [showPanel, setShowPanel] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [nonce, setNonce] = useState(0)
  const [copiedIdx, setCopiedIdx] = useState(-1)

  const bar = useRef<HTMLDivElement>(null)
  const dock = useRef<Point>()
  const grip = useRef<Point>()
  const baseRef = useRef<HTMLCanvasElement>()

  const region = s.area
  const r = s.viewRect(region)
  const v = viewport(s)
  const areaKey = JSON.stringify(region)
  const items = s.history.items

  useEffect(() => {
    let live = true
    setLoading(true)
    setError('')
    setResult(undefined)
    const canvas = s.flattened(false)
    baseRef.current = canvas
    const useVision = provider === 'openai' && !!cfg.openai_vision

    async function run() {
      if (useVision) {
        setBlocks([])
        const res = await translateImage(
          s.scene,
          region,
          canvas,
          explicitTarget ? target : undefined,
        )
        if (!live) return
        setResult(res)
        setTarget(res.target)
        setShowPanel(true)
        return
      }
      let lines =
        s.cache?.area === areaKey && s.cache.items === items ? s.cache.lines : undefined
      if (!lines) {
        lines = await recognize(s.scene, region, canvas)
        if (!live) return
        s.cache = { area: areaKey, items, lines }
      }
      const grouped = groupOcrLines(lines)
      if (!live) return
      setBlocks(grouped)
      if (!grouped.length) {
        setResult({
          items: [],
          detected: '',
          target,
          provider,
          mode: 'blocks',
        })
        return
      }
      const res = await translateTexts(
        s.scene.id,
        grouped.map((b) => b.text),
        provider,
        explicitTarget ? target : undefined,
      )
      if (!live) return
      setResult(res)
      setTarget(res.target)
      if (res.mode === 'vision') setShowPanel(true)
    }

    void run()
      .catch((e) => {
        if (live && describe(e) !== 'expired') setError(describe(e))
      })
      .finally(() => {
        if (live) setLoading(false)
      })
    return () => {
      live = false
    }
  }, [s, areaKey, items, provider, target, explicitTarget, nonce])

  const blockStyles = useMemo(() => {
    const canvas = baseRef.current
    if (!canvas || !blocks.length) return []
    return blocks.map((b) => sampleBlockColors(canvas, b))
  }, [blocks])

  const translatedAll = useMemo(() => {
    if (!result?.items.length) return ''
    return result.items.filter(Boolean).join('\n\n')
  }, [result])

  useLayoutEffect(() => {
    if (!bar.current) return
    const el = bar.current
    const w = el.offsetWidth
    const h = el.offsetHeight
    const p = placement({ ...r, x: r.x - v.x, y: r.y - v.y }, w, h, v.w, v.h)
    const pos = dock.current ?? { x: p.left + v.x, y: p.top + v.y }
    el.style.left = clamp(pos.x, v.x + 4, Math.max(v.x + 4, v.x + v.w - w - 4)) + 'px'
    el.style.top = clamp(pos.y, v.y + 4, Math.max(v.y + 4, v.y + v.h - h - 4)) + 'px'
  })

  async function copyText(text: string, idx = -1) {
    if (!text.trim()) return
    try {
      await writeText(s.scene.id, text, reserveCopy(), s.pin || s.long ? undefined : region)
      if (idx >= 0) {
        setCopiedIdx(idx)
        window.setTimeout(() => setCopiedIdx(-1), 1100)
      }
      s.tip('已复制译文')
    } catch (e) {
      if (describe(e) !== 'expired') s.tip(e)
    }
  }

  async function exportImage(action: 'copy' | 'save' | 'pin') {
    const base = baseRef.current
    if (!base || !result || result.mode !== 'blocks' || !blocks.length) return
    try {
      const composed = renderTranslatedCanvas(base, blocks, result.items)
      const ticket = action === 'copy' ? reserveCopy() : undefined
      const msg = await output(s.scene, action, region, composed, undefined, ticket)
      if (msg && !s.pin) await s.close()
      else if (msg) s.tip(action === 'copy' ? '已复制译图' : action === 'pin' ? '译图已贴到桌面' : '译图已保存')
    } catch (e) {
      if (describe(e) !== 'expired') s.tip(e)
    }
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return
      if (e.target instanceof HTMLSelectElement || e.target instanceof HTMLInputElement) return
      const mod = e.ctrlKey || e.metaKey
      const k = e.key.toLowerCase()
      if (k === 'escape' || (!mod && k === 'q' && !e.repeat)) {
        s.toggleTranslate()
      } else if (k === ' ') {
        setShowOriginal((prev) => !prev)
      } else if (mod && k === 'c') {
        const sel = window.getSelection()?.toString()
        void copyText(sel || translatedAll)
      } else if (mod && k === 't' && result?.mode === 'blocks' && blocks.length) {
        void exportImage('pin')
      } else if (mod && k === 's' && result?.mode === 'blocks' && blocks.length) {
        void exportImage('save')
      } else return
      e.preventDefault()
      e.stopImmediatePropagation()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  })

  const canOverlay = result?.mode === 'blocks' && blocks.length > 0 && result.items.length > 0

  return (
    <>
      <div
        className="translate-layer"
        onPointerDown={(e) => {
          if (e.button === 2) s.toggleTranslate()
        }}
      >
        <div
          className="translate-area"
          style={{ left: r.x, top: r.y, width: r.w, height: r.h }}
        >
          {canOverlay &&
            !showOriginal &&
            blocks.map((b, i) => {
              const text = result.items[i]
              if (!text) return null
              const style = blockStyles[i] ?? { bg: 'rgba(255,255,255,0.94)', fg: '#111c33' }
              const boxH = Math.max(14, b.h * r.h)
              const estFont = clamp(Math.round((boxH / Math.max(1, b.lines.length)) * 0.72), 11, 28)
              return (
                <div
                  key={i}
                  className="translate-box"
                  title={'原文：' + b.text}
                  style={{
                    left: b.x * 100 + '%',
                    top: b.y * 100 + '%',
                    width: b.w * 100 + '%',
                    minHeight: b.h * 100 + '%',
                    background: style.bg,
                    color: style.fg,
                    fontSize: estFont + 'px',
                  }}
                  onClick={(e) => {
                    e.stopPropagation()
                    void copyText(text, i)
                  }}
                >
                  {text}
                </div>
              )
            })}
        </div>
      </div>

      <div
        className="toolbar translate-bar"
        ref={bar}
        style={{ maxWidth: v.w - 8, maxHeight: v.h - 8 }}
        onPointerDown={(e) => e.stopPropagation()}
      >
        <div className="tools">
          <button
            className="handle"
            title="移动翻译栏"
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
          <Languages size={15} style={{ margin: '0 4px', color: 'var(--accent)' }} />
          <select
            aria-label="翻译引擎"
            value={provider}
            onChange={(e) => setProvider(e.target.value as TranslateProvider)}
          >
            {TRANSLATE_PROVIDERS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
          <select
            aria-label="目标语言"
            value={target}
            onChange={(e) => {
              setExplicitTarget(true)
              setTarget(e.target.value)
            }}
          >
            {TRANSLATE_LANGS.map((l) => (
              <option key={l.code} value={l.code}>
                {l.label}
              </option>
            ))}
          </select>
          {canOverlay && (
            <button
              title="切换原图 / 译文（空格）"
              aria-pressed={showOriginal}
              onClick={() => setShowOriginal((v) => !v)}
            >
              {showOriginal ? <EyeOff /> : <Eye />}
            </button>
          )}
          <button
            title="双语对照面板"
            aria-pressed={showPanel}
            onClick={() => setShowPanel((v) => !v)}
          >
            <Columns2 />
          </button>
          <button
            title="重新翻译"
            disabled={loading}
            onClick={() => setNonce((n) => n + 1)}
          >
            <RefreshCw />
          </button>
          <em />
          {canOverlay && (
            <>
              <button
                title="复制原位译图"
                onClick={() => void exportImage('copy')}
              >
                <ImageIcon />
              </button>
              {!s.pin && (
                <button
                  title={'贴出译图  ' + command + '+T'}
                  onClick={() => void exportImage('pin')}
                >
                  <Pin />
                </button>
              )}
              <button
                title={'保存译图  ' + command + '+S'}
                onClick={() => void exportImage('save')}
              >
                <Download />
              </button>
            </>
          )}
          <button
            className="done"
            style={{ width: 'auto', padding: '0 10px' }}
            disabled={!translatedAll}
            title={'复制全部译文  ' + command + '+C'}
            onClick={() => void copyText(translatedAll)}
          >
            <Copy size={15} />
            复制译文
          </button>
          <button title="退出翻译  Esc" onClick={() => s.toggleTranslate()}>
            <X />
          </button>
        </div>

        {(loading || error || (!loading && !translatedAll)) && (
          <div className="tools translate-status" role="status">
            <span>
              {loading
                ? '正在识别并翻译…'
                : error
                  ? error
                  : '未识别到可翻译的文字'}
            </span>
          </div>
        )}

        {showPanel && result && translatedAll && (
          <div className="translate-panel" aria-label="双语对照">
            {result.mode === 'vision' ? (
              <div className="translate-pair">
                <p className="tr-dst">{result.items[0]}</p>
              </div>
            ) : (
              blocks.map((b, i) => (
                <div className="translate-pair" key={i}>
                  <p className="tr-src">{b.text}</p>
                  <p className="tr-dst">
                    <span>{result.items[i]}</span>
                    <button
                      title="复制此段译文"
                      onClick={() => void copyText(result.items[i] ?? '', i)}
                    >
                      {copiedIdx === i ? '已复制' : <Copy size={13} />}
                    </button>
                  </p>
                </div>
              ))
            )}
          </div>
        )}
      </div>
    </>
  )
}
