import { useEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import {
  Copy,
  History,
  ImageOff,
  Pin,
  RefreshCw,
  Search,
  Trash2,
  X,
  MousePointerClick,
} from 'lucide-react'
import { describe, mac, reserveCopy, useEvent } from './bridge'
import { colorValue } from './recognition'
import type { Settings } from './model'
const sources = { copy: '复制', save: '保存', pin: '图片贴图', text: '文字贴图', color: '颜色贴图' }
type Entry = {
  id: number
  kind: keyof typeof sources
  w: number
  h: number
  time: number
  text: string
  status: number
}
const operation = async (kind: string, id = 0) =>
  invoke('history_do', { id, kind, ...(kind === 'copy' ? { ticket: await reserveCopy() } : {}) })
type Notify = { tip: (message: unknown) => void }
function Thumbnail({ item }: { item: Entry }) {
  const el = useRef<HTMLDivElement>(null)
  const [src, show] = useState<string>(),
    [bad, fail] = useState(false)
  useEffect(() => {
    if (!item.w) return
    let url = '',
      alive = true
    const io = new IntersectionObserver((entries) => {
      if (!entries.some((v) => v.isIntersecting)) return
      io.disconnect()
      void invoke<ArrayBuffer>('history_thumb', { id: item.id })
        .then((bytes) => {
          if (!alive) return
          url = URL.createObjectURL(new Blob([bytes], { type: 'image/png' }))
          show(url)
        })
        .catch(() => fail(true))
    })
    io.observe(el.current!)
    return () => {
      alive = false
      io.disconnect()
      if (url) URL.revokeObjectURL(url)
    }
  }, [item.id, item.w])
  const color = item.kind === 'color' ? colorValue(item.text) : undefined
  return (
    <div className="preview" ref={el}>
      {color ? (
        <>
          <i style={{ background: color.hex }} />
          {color.hex}
        </>
      ) : !item.w ? (
        <p>{item.text}</p>
      ) : bad ? (
        <ImageOff />
      ) : (
        src && <img src={src} alt="" onError={() => fail(true)} />
      )}
    </div>
  )
}
export function Confirm({
  label,
  onConfirm,
  disabled = false,
}: {
  label: string
  onConfirm: () => void
  disabled?: boolean
}) {
  const [ask, set] = useState(false)
  return ask ? (
    <span className="confirm">
      <button
        className="link danger"
        onClick={() => {
          set(false)
          onConfirm()
        }}
      >
        确认{label}
      </button>
      <button className="lite" onClick={() => set(false)}>
        取消
      </button>
    </span>
  ) : (
    <button className="link" disabled={disabled} onClick={() => set(true)}>
      <Trash2 />
      {label}
    </button>
  )
}
export function Library({ tip, off, settings }: Notify & { off: boolean; settings: () => void }) {
  const [q, search] = useState(''),
    [date, day] = useState(''),
    [kind, filter] = useState('')
  const [entries, set] = useState<Entry[]>([]),
    [page, more] = useState<number[]>([]),
    [tick, bump] = useState(0)
  const [loading, wait] = useState(true),
    [error, fail] = useState('')
  const [deleting, remove] = useState(0)
  useEvent('history-changed', () => bump((n) => n + 1))
  const before = page.at(-1) ?? 0
  useEffect(() => {
    let live = true
    const timer = window.setTimeout(() => {
      void invoke<Entry[]>('history_list', { q, date, kind, before })
        .then((rows) => {
          if (!live) return
          if (!rows.length && before) {
            more((p) => p.slice(0, -1))
            return
          }
          set(rows)
          fail('')
          wait(false)
        })
        .catch((e) => {
          if (live) {
            fail(describe(e))
            wait(false)
          }
        })
    }, 90)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [q, date, kind, before, tick])
  function reset() {
    more([])
    remove(0)
    wait(true)
  }
  async function act(action: string, id = 0) {
    try {
      await operation(action, id)
      if (action === 'copy') tip('已复制')
      if (action === 'clear') reset()
      if (action !== 'pin' && action !== 'copy') {
        remove(0)
        bump((t) => t + 1)
      }
    } catch (e) {
      if (describe(e) !== 'expired') tip(e)
    }
  }
  return (
    <>
      <div className="sub top">
        <h1>历史记录</h1>
        <button className="link push" onClick={settings}>
          {off ? '历史记录已暂停' : '保留设置'}
        </button>
        <Confirm label="清空历史" onConfirm={() => void act('clear')} />
      </div>
      <div className="filters">
        <label>
          <Search />
          <input
            type="search"
            value={q}
            placeholder="搜索图片中的文字或便签"
            onChange={(e) => {
              search(e.target.value)
              reset()
            }}
          />
        </label>
        <input
          type="date"
          value={date}
          aria-label="筛选日期"
          onChange={(e) => {
            day(e.target.value)
            reset()
          }}
        />
        <select
          aria-label="筛选来源"
          value={kind}
          onChange={(e) => {
            filter(e.target.value)
            reset()
          }}
        >
          <option value="">全部来源</option>
          {Object.entries(sources).map(([id, name]) => (
            <option value={id} key={id}>
              {name}
            </option>
          ))}
        </select>
        {(kind || q || date) && (
          <button
            className="lite"
            title="重置筛选"
            onClick={() => {
              filter('')
              search('')
              day('')
              reset()
            }}
          >
            <X />
          </button>
        )}
      </div>
      {error ? (
        <p className="warning">{error}</p>
      ) : !entries.length && !loading ? (
        <div className="empty">
          <History size={38} />
          <h2>{q || date || kind ? '没有匹配的记录' : '还没有历史记录'}</h2>
          <p>
            {q || date || kind
              ? '换个关键词或调整筛选条件。'
              : off
                ? '可在设置中开启历史记录。'
                : '复制、保存或贴到桌面后，可以在这里找回。'}
          </p>
        </div>
      ) : (
        <section className="library" aria-busy={loading}>
          {entries.map((item) => (
            <article key={item.id}>
              <button className="thumb" title="贴到桌面" onClick={() => act('pin', item.id)}>
                <Thumbnail item={item} />
              </button>
              <div className="metadata">
                <b>{sources[item.kind]}</b>
                <time>
                  {new Date(item.time).toLocaleString('zh-CN', {
                    month: '2-digit',
                    day: '2-digit',
                    hour: '2-digit',
                    minute: '2-digit',
                    hour12: false,
                  })}
                </time>
              </div>
              <div className="excerpt">
                {item.status === 0 ? (
                  off ? (
                    '识别已暂停'
                  ) : (
                    '正在识别…'
                  )
                ) : item.status === 2 ? (
                  <button className="link" onClick={() => act('retry', item.id)}>
                    <RefreshCw />
                    重试识字
                  </button>
                ) : item.w ? (
                  item.text || item.w + ' × ' + item.h + ' px'
                ) : item.kind === 'color' ? (
                  colorValue(item.text)?.rgb
                ) : item.text.length >= 140 ? (
                  '长文本'
                ) : (
                  item.text.length + ' 个字符'
                )}
              </div>
              <div className="library-actions">
                {deleting === item.id ? (
                  <>
                    <button className="danger" onClick={() => act('delete', item.id)}>
                      确认删除
                    </button>
                    <button onClick={() => remove(0)}>取消</button>
                  </>
                ) : (
                  <>
                    <button onClick={() => act('copy', item.id)}>
                      <Copy />
                      复制
                    </button>
                    <button onClick={() => act('pin', item.id)}>
                      <Pin />
                      贴图
                    </button>
                    <button title="删除记录" onClick={() => remove(item.id)}>
                      <Trash2 />
                    </button>
                  </>
                )}
              </div>
            </article>
          ))}
        </section>
      )}
      <div className="pagination">
        {!!before && (
          <button className="link" onClick={() => more(page.slice(0, -1))}>
            上一页
          </button>
        )}
        {entries.length === 36 && (
          <button className="link" onClick={() => more([...page, entries[entries.length - 1].id])}>
            下一页
          </button>
        )}
      </div>
    </>
  )
}
export function StorageSettings({
  prefs,
  change,
  tip,
}: Notify & { prefs: Settings; change: (k: string, v: string) => void }) {
  const [allowed, set] = useState(false)
  const policy = prefs.history ?? { limit: 100, mb: 512 }
  function check(prompt = false) {
    void invoke<boolean>('accessibility', { prompt }).then(set).catch(tip)
  }
  useEffect(() => {
    if (!mac) return
    const refresh = () => check()
    refresh()
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [])
  return (
    <>
      <div className="sub">
        <h2>
          <MousePointerClick />
          控件吸附
        </h2>
        <span>滚轮切换层级，按住 Alt 临时关闭吸附</span>
      </div>
      <section className="panel">
        <div className="row">
          <b>优先选中按钮、列表等控件</b>
          {!prefs.snap && <span>需先开启窗口吸附</span>}
          <button
            role="switch"
            aria-label="优先选中控件"
            disabled={!prefs.snap}
            aria-checked={prefs.snap && !prefs.window_only}
            className="switch push"
            onClick={() => change('controls', String(!!prefs.window_only))}
          />
        </div>
        {mac && (
          <div className="row">
            <b>辅助功能</b>
            <span>
              {allowed ? '已允许' : '未允许，仅吸附窗口。可在系统设置的隐私与安全性中开启。'}
            </span>
            <button className="link push" onClick={() => check(!allowed)}>
              {allowed ? '重新检查' : '请求授权'}
            </button>
          </div>
        )}
      </section>
      <div className="sub">
        <h2>图片贴图</h2>
        <span>按住 Alt 或 Option 从文字上拖动贴图</span>
      </div>
      <section className="panel">
        <div className="row">
          <b>直接拖选文字</b>
          <span>关闭后仍可按 O 识别</span>
          <button
            role="switch"
            aria-label="直接拖选文字"
            aria-checked={!prefs.manual_ocr}
            className="switch push"
            onClick={() => change('pin_text', String(!!prefs.manual_ocr))}
          />
        </div>
      </section>
      <div className="sub">
        <h2>
          <History />
          本机历史
        </h2>
        <span>只收录复制、保存和贴图结果</span>
      </div>
      <section className="panel">
        <div className="row">
          <b>保留记录</b>
          <span>停用后不再新增，已有历史可手动清空</span>
          <select
            className="push"
            aria-label="保留记录"
            value={policy.limit}
            onChange={(e) =>
              change('history', JSON.stringify({ ...policy, limit: Number(e.target.value) }))
            }
          >
            {[0, 25, 50, 100, 200, 500, 1000].map((n) => (
              <option key={n} value={n}>
                {n ? n + ' 条' : '停用'}
              </option>
            ))}
          </select>
        </div>
        <div className="row">
          <b>容量上限</b>
          <span>超出数量或容量时，先移除最早记录</span>
          <select
            className="push"
            aria-label="容量上限"
            value={policy.mb}
            disabled={!policy.limit}
            onChange={(e) =>
              change('history', JSON.stringify({ ...policy, mb: Number(e.target.value) }))
            }
          >
            {[64, 128, 256, 512, 1024, 2048, 4096].map((n) => (
              <option key={n} value={n}>
                {n} MiB
              </option>
            ))}
          </select>
        </div>
      </section>
    </>
  )
}
