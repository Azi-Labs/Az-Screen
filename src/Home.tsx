import { useEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import {
  PanelsTopLeft,
  History,
  Pin,
  Settings2,
  X,
  Scan,
  Timer,
  ClipboardPaste,
  RotateCcw,
  ChevronRight,
  FolderOpen,
  Minus,
  Maximize2,
  Sun,
  Moon,
  Monitor,
  Keyboard,
  LifeBuoy,
  ArrowUpRight,
  Images,
  Eye,
  EyeOff,
  StickyNote,
  MousePointer2,
  Power,
  AlertCircle,
  Check,
  FileImage,
  Languages,
  Rocket,
} from 'lucide-react'
import { command, describe, mac, managePin, useEvent, win } from './bridge'
import {
  toolNames,
  defaultTools,
  translateDefaults,
  type Tool,
  type Settings,
  type TranslateSettings,
  type TranslateProvider,
} from './model'
import { TRANSLATE_LANGS, TRANSLATE_PROVIDERS } from './translate'
import brand from '../src-tauri/icons/64x64.png'
import art from './assets/viewfinder.svg'
import { Recovery } from './Recorder'
import { Library, StorageSettings, Confirm } from './Library'
import './home.css'
type DesktopPin = {
  id: number
  width: number
  height: number
  hidden: boolean
  group: boolean
  pass: boolean
}
type PinList = { items: DesktopPin[]; closed: number }
const pages = ['工作台', '贴图', '历史', '设置']
const titles = ['截图', '剪贴板贴图', '恢复贴图', '隐藏或显示贴图']
const hints = [
  ['拖动', '框选区域，单击选中控件或窗口'],
  ['G / L / O / Q', '录屏 / 长截图 / 识字 / 截屏翻译'],
  [command + ' + T', '将当前选区贴到桌面'],
  ['滚轮', '缩放贴图，按住 ' + command + ' 调透明度'],
]
function keyLabel(k: string) {
  if (!mac) return k === 'Super' ? 'Win' : k
  if (k === 'Super') return '⌘'
  if (k === 'Ctrl') return '⌃'
  if (k === 'Alt') return '⌥'
  if (k === 'Shift') return '⇧'
  return k
}
function Keys({ value }: { value: string }) {
  return (
    <span className="keys">
      {value
        ? value.split('+').map((k) => <kbd key={k}>{keyLabel(k)}</kbd>)
        : '未设置'}
    </span>
  )
}
function TranslateConfig({
  value,
  save,
}: {
  value: TranslateSettings
  save: (next: TranslateSettings) => void
}) {
  const [draft, setDraft] = useState<TranslateSettings>(value)
  useEffect(() => setDraft(value), [value])
  const update = (patch: Partial<TranslateSettings>, commitNow = false) => {
    const next = { ...draft, ...patch }
    setDraft(next)
    if (commitNow) save(next)
  }
  return (
    <>
      <div className="sub">
        <h2>
          <Languages />
          截屏翻译
        </h2>
        <span>截图或贴图时按 Q 触发原位替换与双语对照</span>
      </div>
      <section className="panel">
        <div className="row">
          <b>默认引擎</b>
          <span>{TRANSLATE_PROVIDERS.find((p) => p.id === draft.provider)?.hint}</span>
          <select
            className="push"
            aria-label="默认翻译引擎"
            value={draft.provider}
            onChange={(e) => update({ provider: e.target.value as TranslateProvider }, true)}
          >
            {TRANSLATE_PROVIDERS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </div>
        <div className="row">
          <b>目标语言</b>
          <span>原文已是目标语言时，自动切换为备用语言</span>
          <div className="tr-langs push">
            <select
              aria-label="首选目标语言"
              value={draft.target}
              onChange={(e) => update({ target: e.target.value }, true)}
            >
              {TRANSLATE_LANGS.map((l) => (
                <option key={l.code} value={l.code}>
                  {l.label}
                </option>
              ))}
            </select>
            <span>备用</span>
            <select
              aria-label="备用目标语言"
              value={draft.fallback}
              onChange={(e) => update({ fallback: e.target.value }, true)}
            >
              {TRANSLATE_LANGS.map((l) => (
                <option key={l.code} value={l.code}>
                  {l.label}
                </option>
              ))}
            </select>
          </div>
        </div>
        {draft.provider === 'openai' && (
          <>
            <div className="row">
              <b>接口地址</b>
              <input
                className="tr-input push"
                aria-label="OpenAI 兼容接口地址"
                placeholder="https://api.openai.com/v1 或 http://localhost:11434/v1"
                value={draft.openai_url}
                onChange={(e) => update({ openai_url: e.target.value })}
                onBlur={() => save(draft)}
              />
            </div>
            <div className="row">
              <b>API Key</b>
              <input
                className="tr-input push"
                type="password"
                aria-label="OpenAI API Key"
                placeholder="本地 Ollama 可留空"
                value={draft.openai_key}
                onChange={(e) => update({ openai_key: e.target.value })}
                onBlur={() => save(draft)}
              />
            </div>
            <div className="row">
              <b>模型名称</b>
              <input
                className="tr-input push"
                aria-label="OpenAI 模型名称"
                placeholder="gpt-4o-mini / deepseek-chat / gemini-2.5-flash"
                value={draft.openai_model}
                onChange={(e) => update({ openai_model: e.target.value })}
                onBlur={() => save(draft)}
              />
            </div>
            <div className="row">
              <b>多模态视觉直译</b>
              <span>直接发送截图给视觉模型（适合复杂排版/公式；关闭时走 OCR 原位替换）</span>
              <button
                role="switch"
                aria-label="多模态视觉直译"
                aria-checked={draft.openai_vision}
                className="switch push"
                onClick={() => update({ openai_vision: !draft.openai_vision }, true)}
              />
            </div>
          </>
        )}
        {draft.provider === 'deepl' && (
          <>
            <div className="row">
              <b>DeepL API Key</b>
              <input
                className="tr-input push"
                type="password"
                aria-label="DeepL API Key"
                placeholder="自动识别 :fx 免费版与付费版"
                value={draft.deepl_key}
                onChange={(e) => update({ deepl_key: e.target.value })}
                onBlur={() => save(draft)}
              />
            </div>
            <div className="row">
              <b>自定义接口（可选）</b>
              <input
                className="tr-input push"
                aria-label="DeepL 自定义接口"
                placeholder="留空则使用官方地址"
                value={draft.deepl_url}
                onChange={(e) => update({ deepl_url: e.target.value })}
                onBlur={() => save(draft)}
              />
            </div>
          </>
        )}
      </section>
    </>
  )
}
export function Home() {
  const [draftHost, mountDrafts] = useState<HTMLDivElement | null>(null)
  const [page, go] = useState(0),
    [prefs, set] = useState<Settings>(),
    [pins, list] = useState<PinList>({ items: [], closed: 0 }),
    [message, say] = useState(''),
    [recording, listen] = useState(-1)
  const timer = useRef<number>()
  function tip(e: unknown) {
    say(describe(e))
    clearTimeout(timer.current)
    timer.current = window.setTimeout(() => say(''), 4200)
  }
  const request = useRef(0)
  function refresh() {
    const current = ++request.current
    void invoke<PinList>('pins')
      .then((data) => {
        if (current === request.current) list(data)
      })
      .catch(tip)
  }
  useEvent('pins', refresh)
  useEvent<string>('notice', tip)
  useEffect(() => {
    void invoke<Settings>('settings').then(set).catch(tip)
    refresh()
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [])
  const action = (kind: string) => void invoke('action', { kind }).catch(tip)
  function change(change: string, value = '', index = 0) {
    void invoke<Settings>('configure', { change, value, index }).then(set).catch(tip)
  }
  useEffect(() => {
    if (recording < 0) return
    const key = (e: KeyboardEvent) => {
      e.preventDefault()
      if (e.key === 'Escape') {
        listen(-1)
        return
      }
      if (e.repeat || e.isComposing || /^(Control|Shift|Alt|Meta)/.test(e.code)) return
      if (
        !/^(Key[A-Z]|Digit\d|F\d{1,2}|Space|PrintScreen|Arrow(Up|Down|Left|Right))$/.test(e.code)
      ) {
        tip('请使用字母、数字、方向键、空格或功能键')
        return
      }
      const parts = [
        e.ctrlKey && 'Ctrl',
        e.altKey && 'Alt',
        e.shiftKey && 'Shift',
        e.metaKey && 'Super',
      ].filter(Boolean)
      if (!parts.length) {
        tip('请同时按住一个修饰键')
        return
      }
      change('key', [...parts, e.code.replace(/^(Key|Digit)/, '')].join('+'), recording)
      listen(-1)
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [recording])
  const count = pins.items.length
  const hidden = pins.items.filter((p) => p.hidden).length
  const toggleLabel =
    hidden < count
      ? '隐藏所有贴图'
      : pins.items.some((p) => p.group)
        ? '恢复刚隐藏的贴图'
        : '显示所有贴图'
  const tools = prefs?.tools?.length ? prefs.tools : defaultTools
  function toggleTool(t: Tool) {
    if (tools.includes(t)) {
      if (tools.length === 1) return tip('请至少保留一个常用工具')
      change('tools', JSON.stringify(tools.filter((n) => n !== t)))
    } else {
      if (tools.length === 6) return tip('最多显示 6 项，请先取消一项')
      change('tools', JSON.stringify([...tools, t]))
    }
  }
  return (
    <div className="home" data-theme={prefs?.theme || 'system'}>
      <header data-tauri-drag-region>
        <img src={brand} alt="" />
        <strong>Az-Screen</strong>
        <div className="window-controls">
          <button title="最小化" onClick={() => win.minimize()}>
            <Minus />
          </button>
          <button title="最大化或还原" onClick={() => win.toggleMaximize()}>
            <Maximize2 size={14} />
          </button>
          <button title="隐藏到托盘" onClick={() => win.hide()}>
            <X />
          </button>
        </div>
      </header>
      <nav>
        {[PanelsTopLeft, Pin, History, Settings2].map((Icon, i) => (
          <button
            key={i}
            aria-current={page === i}
            onClick={() => {
              listen(-1)
              go(i)
            }}
          >
            <Icon size={21} />
            {pages[i]}
          </button>
        ))}
        <button title="退出 Az-Screen" className="power" onClick={() => action('quit')}>
          <Power size={18} />
        </button>
      </nav>
      <main key={page}>
        {page === 0 && (
          <>
            <section className="hero">
              <div>
                <h1>截图与贴图</h1>
                <p>进入截图后按 R，重选上次区域。</p>
                <div className="primary-row">
                  <button className="primary" onClick={() => action('capture')}>
                    <Scan />
                    开始截图
                    <Keys value={prefs?.keys[0] || ''} />
                  </button>
                  <button className="delay" title="3 秒后截图" onClick={() => action('delay')}>
                    <Timer />3 秒
                  </button>
                </div>
              </div>
              <img src={art} draggable={false} />
            </section>
            <section className="twins">
              <button onClick={() => action('paste')}>
                <i>
                  <ClipboardPaste />
                </i>
                <span>
                  剪贴板贴图
                  <Keys value={prefs?.keys[1] || ''} />
                </span>
                <ChevronRight />
              </button>
              <button
                onClick={() => action('restore')}
                disabled={!pins.closed}
                title={pins.closed ? '恢复上一张贴图' : '还没有可恢复的贴图'}
              >
                <i>
                  <RotateCcw />
                </i>
                <span>
                  恢复贴图
                  <Keys value={prefs?.keys[2] || ''} />
                </span>
                <ChevronRight />
              </button>
            </section>
            <div ref={mountDrafts} />
            <div className="sub">
              <h2>常用操作</h2>
              <button className="link" onClick={() => go(3)}>
                快捷键设置
                <ChevronRight />
              </button>
            </div>
            <section className="guide">
              {hints.map(([k, t]) => (
                <div key={k}>
                  <kbd>{k}</kbd>
                  {t}
                </div>
              ))}
            </section>
          </>
        )}
        {page === 1 && (
          <>
            <div className="sub top">
              <h1>桌面贴图</h1>
              <button className="primary" onClick={() => action('paste')}>
                <ClipboardPaste />
                从剪贴板贴图
              </button>
            </div>
            <div className="sub">
              <span>
                {count} 张贴图{hidden > 0 && ' · 已隐藏 ' + hidden + ' 张'}
              </span>
              {count > 0 && (
                <button className="link push" onClick={() => action('toggle-pins')}>
                  {hidden < count ? <EyeOff /> : <Eye />}
                  {toggleLabel}
                </button>
              )}
              <button className="link" onClick={() => action('rescue')} disabled={!count}>
                <LifeBuoy />
                找回全部并解除穿透
              </button>
            </div>
            <section className="panel">
              {!count ? (
                <div className="empty">
                  <Images size={38} />
                  <h2>还没有贴图</h2>
                  <p>截图后按 {command} + T，或贴出剪贴板里的图片、文字和颜色。</p>
                </div>
              ) : (
                pins.items.map(({ id, width, height, hidden, pass }, i) => (
                  <div className="row pin-row" key={id} data-hidden={hidden}>
                    {width ? <Images /> : <StickyNote />}
                    <b>
                      {width ? '图片' : '便签'} {i + 1}
                    </b>
                    <span>{width ? width + ' × ' + height + ' px' : '文字或颜色'}</span>
                    {(hidden || pass) && (
                      <small>
                        {[hidden && '已隐藏', pass && '穿透'].filter(Boolean).join(' · ')}
                      </small>
                    )}
                    <button
                      className="link push"
                      onClick={() => void managePin(id, hidden ? 'show' : 'hide').catch(tip)}
                    >
                      {hidden ? <Eye /> : <EyeOff />}
                      {hidden ? '显示' : '隐藏'}
                    </button>
                    <button
                      className="link"
                      title={pass ? '定位到这张贴图并解除穿透' : '定位到这张贴图'}
                      onClick={() => void managePin(id, 'locate').catch(tip)}
                    >
                      {pass ? '解除穿透' : '定位'}
                      <ArrowUpRight />
                    </button>
                    <button
                      className="lite"
                      title="关闭这张贴图"
                      onClick={() => void managePin(id, 'close').catch(tip)}
                    >
                      <X />
                    </button>
                  </div>
                ))
              )}
            </section>
            <div className="sub">
              <span>可恢复 {pins.closed} 张，重启后仍可用</span>
              <Confirm
                label="清除恢复记录"
                disabled={!pins.closed}
                onConfirm={() =>
                  void invoke('history_do', { kind: 'forget', id: 0 }).then(refresh).catch(tip)
                }
              />
              <button className="link" disabled={!pins.closed} onClick={() => action('restore')}>
                <RotateCcw />
                恢复上一张
              </button>
            </div>
          </>
        )}

        {page === 2 && (
          <Library tip={tip} off={prefs?.history?.limit === 0} settings={() => go(3)} />
        )}
        {page === 3 && prefs && (
          <>
            <h1>设置</h1>
            <div className="sub">
              <h2>
                <Keyboard /> 全局快捷键
              </h2>
              <span>点击后按新组合键，Esc 取消</span>
            </div>
            <section className="panel">
              {titles.map((t, i) => (
                <div className="row" key={t}>
                  <b>{t}</b>
                  <button
                    className="bind push"
                    aria-pressed={recording === i}
                    onBlur={() => listen(-1)}
                    onClick={() => listen(i)}
                  >
                    {recording === i ? (
                      '按下新组合键…'
                    ) : (
                      <Keys value={i === 3 ? prefs.toggle_pins || '' : prefs.keys[i]} />
                    )}
                  </button>
                  {i === 3 && (prefs.toggle_pins || prefs.notices.some((n) => n.startsWith(t))) && (
                    <button
                      className="lite"
                      title="清除隐藏或显示贴图快捷键"
                      onClick={() => change('key', '', i)}
                    >
                      <X />
                    </button>
                  )}
                </div>
              ))}
            </section>
            {prefs.notices.map((s) => (
              <p className="warning" key={s}>
                <AlertCircle />
                {s}
              </p>
            ))}
            <div className="sub">
              <h2>截图与外观</h2>
            </div>
            <section className="panel">
              <div className="row">
                <MousePointer2 />
                <b>自动吸附窗口</b>
                <button
                  role="switch"
                  aria-label="自动吸附窗口"
                  aria-checked={prefs.snap}
                  className="switch push"
                  onClick={() => change('snap', String(!prefs.snap))}
                />
              </div>
              <div className="row">
                <FolderOpen />
                <b>快速保存</b>
                <span title={prefs.folder} className="folder">
                  {prefs.folder}
                </span>
                <button className="link push" onClick={() => change('directory')}>
                  更改目录
                </button>
              </div>
              <div className="row">
                <FileImage />
                <b>默认保存格式</b>
                <span>另存为仍可随时切换扩展名</span>
                <div className="segments push">
                  {(['png', 'jpg', 'webp'] as const).map((fmt) => (
                    <button
                      key={fmt}
                      aria-pressed={(prefs.save_format || 'png') === fmt}
                      onClick={() => change('save_format', fmt)}
                    >
                      {fmt === 'webp' ? 'WebP' : fmt.toUpperCase()}
                    </button>
                  ))}
                </div>
              </div>
              {(prefs.save_format || 'png') === 'jpg' && (
                <div className="row">
                  <b>JPEG 画质</b>
                  <span>{prefs.jpeg_quality ?? 90}%</span>
                  <input
                    className="push"
                    type="range"
                    aria-label="JPEG 画质"
                    min={50}
                    max={100}
                    step={5}
                    value={prefs.jpeg_quality ?? 90}
                    onChange={(e) => change('jpeg_quality', e.target.value)}
                  />
                </div>
              )}
              <div className="row">
                <Rocket />
                <b>开机自动启动</b>
                <span>登录后静默常驻菜单栏 / 系统托盘</span>
                <button
                  role="switch"
                  aria-label="开机自动启动"
                  aria-checked={!!prefs.autostart}
                  className="switch push"
                  onClick={() => change('autostart', String(!prefs.autostart))}
                />
              </div>
              <div className="row">
                <Sun />
                <b>外观</b>
                <div className="segments push">
                  {[Monitor, Sun, Moon].map((Icon, i) => (
                    <button
                      key={i}
                      aria-pressed={['system', 'light', 'dark'][i] === prefs.theme}
                      onClick={() => change('theme', ['system', 'light', 'dark'][i])}
                    >
                      <Icon />
                      {['跟随系统', '浅色', '深色'][i]}
                    </button>
                  ))}
                </div>
              </div>
            </section>
            <TranslateConfig
              value={{ ...translateDefaults, ...(prefs.translate ?? {}) }}
              save={(next) => change('translate', JSON.stringify(next))}
            />
            <StorageSettings prefs={prefs} change={change} tip={tip} />
            <div className="sub">
              <h2>常用标注工具</h2>
              <button
                className="link"
                onClick={() => change('tools', JSON.stringify(defaultTools))}
              >
                恢复默认
              </button>
            </div>
            <section className="panel priority">
              <p>按选择顺序排列，最多 6 项。其余工具可从工具栏的下拉菜单打开。</p>
              <div>
                {(Object.keys(toolNames) as Tool[])
                  .filter((t) => t !== 'select')
                  .map((t) => (
                    <button key={t} aria-pressed={tools.includes(t)} onClick={() => toggleTool(t)}>
                      {tools.includes(t) && <b>{tools.indexOf(t) + 1}</b>}
                      {toolNames[t]}
                    </button>
                  ))}
              </div>
            </section>
          </>
        )}
      </main>
      <footer>
        <span className="online" />
        托盘运行中
        <span className="split" />
        <button onClick={() => go(1)}>{count} 张贴图</button>
        {prefs?.notices.length ? (
          <button className="warn-link" onClick={() => go(3)}>
            <AlertCircle />
            设置有提示
          </button>
        ) : (
          <span className="push">
            <Check /> 快捷键已就绪
          </span>
        )}
        <span className="split" />
        M6 · 开发版
      </footer>
      <Recovery host={draftHost} />
      {message && (
        <div className="toast" role="status">
          {message}
        </div>
      )}
    </div>
  )
}
