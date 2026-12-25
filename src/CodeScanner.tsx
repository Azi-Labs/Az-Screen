import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Copy, ExternalLink, QrCode, RefreshCw, X } from 'lucide-react'
import { describe, openLink, reserveCopy, scanCodes, writeText, type Code } from './bridge'
import { clamp, placement } from './model'
import type { Session } from './session'
import { viewport } from './Toolbar'

export function CodeScanner({ s }: { s: Session }) {
  const [codes, setCodes] = useState<Code[]>()
  const [error, setError] = useState('')
  const [nonce, setNonce] = useState(0)
  const bar = useRef<HTMLDivElement>(null)

  const region = s.area
  const r = s.viewRect(region)
  const v = viewport(s)
  const areaKey = JSON.stringify(region)
  const items = s.history.items

  useEffect(() => {
    let live = true
    setCodes(undefined)
    setError('')
    void scanCodes(s.scene, region, s.flattened(false))
      .then((list) => {
        if (live) setCodes(list)
      })
      .catch((e) => {
        if (live && describe(e) !== 'expired') setError(describe(e))
      })
    return () => {
      live = false
    }
  }, [s, areaKey, items, nonce])

  useLayoutEffect(() => {
    if (!bar.current) return
    const el = bar.current
    const w = el.offsetWidth
    const h = el.offsetHeight
    const p = placement({ ...r, x: r.x - v.x, y: r.y - v.y }, w, h, v.w, v.h)
    el.style.left = clamp(p.left + v.x, v.x + 4, Math.max(v.x + 4, v.x + v.w - w - 4)) + 'px'
    el.style.top = clamp(p.top + v.y, v.y + 4, Math.max(v.y + 4, v.y + v.h - h - 4)) + 'px'
  })

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        s.toggleScan()
        e.preventDefault()
        e.stopImmediatePropagation()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  })

  async function copy(text: string) {
    try {
      await writeText(s.scene.id, text, reserveCopy(), s.pin || s.long ? undefined : region)
      if (s.pin) s.tip('已复制二维码内容')
      else await s.close()
    } catch (e) {
      if (describe(e) !== 'expired') s.tip(e)
    }
  }

  async function launch(url: string) {
    try {
      await openLink(url)
      if (!s.pin) await s.close()
    } catch (e) {
      s.tip(e)
    }
  }

  return (
    <>
      <div
        className="scan-layer"
        onPointerDown={(e) => {
          if (e.button === 2) s.toggleScan()
        }}
      >
        <div className="readarea" style={{ left: r.x, top: r.y, width: r.w, height: r.h }}>
          {codes?.map((c, i) => (
            <div
              key={i}
              className="scan-box"
              title={c.text}
              style={{
                left: c.x * 100 + '%',
                top: c.y * 100 + '%',
                width: c.w * 100 + '%',
                height: c.h * 100 + '%',
              }}
              onClick={() => void copy(c.text)}
            />
          ))}
        </div>
      </div>

      <div
        className="toolbar scan-bar"
        ref={bar}
        style={{ maxWidth: Math.min(460, v.w - 8), maxHeight: v.h - 8 }}
        onPointerDown={(e) => e.stopPropagation()}
      >
        <div className="tools">
          <QrCode size={15} style={{ margin: '0 6px', color: 'var(--accent)' }} />
          <span role="status">
            {error
              ? error
              : !codes
                ? '正在识别二维码与条形码…'
                : codes.length
                  ? `识别到 ${codes.length} 个码`
                  : '未检测到二维码或条形码'}
          </span>
          <button title="重新扫描" onClick={() => setNonce((n) => n + 1)}>
            <RefreshCw />
          </button>
          <button title="返回  Esc" onClick={() => s.toggleScan()}>
            <X />
          </button>
        </div>
        {codes && codes.length > 0 && (
          <div className="scan-results">
            {codes.map((c, i) => (
              <div className="scan-item" key={i}>
                <small>{c.format}</small>
                <span title={c.text}>{c.text}</span>
                {c.url && (
                  <button title="在浏览器打开链接" onClick={() => void launch(c.text)}>
                    <ExternalLink size={14} />
                    打开
                  </button>
                )}
                <button className="done" title="复制内容" onClick={() => void copy(c.text)}>
                  <Copy size={14} />
                  复制
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </>
  )
}
