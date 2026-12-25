import { useLayoutEffect, useRef } from 'react'
import {
  ArrowUpRight,
  Check,
  ChevronDown,
  Circle,
  CircleDot,
  Copy,
  Download,
  Droplets,
  Focus,
  Grid2X2,
  GripVertical,
  Highlighter,
  Minus,
  MousePointer2,
  MousePointerClick,
  PanelTopClose,
  PenLine,
  Pin,
  Redo2,
  ScanText,
  GalleryVerticalEnd,
  Video,
  RectangleHorizontal,
  Square,
  Trash2,
  Type,
  Undo2,
  X,
  ZoomIn,
  PencilLine,
  EyeOff,
  Ellipsis,
  FlipHorizontal2,
  FlipVertical2,
  Languages,
  QrCode,
  RotateCw,
  Sparkles,
} from 'lucide-react'
import { command } from './bridge'
import { beautifyDefaults, beautifyPresets, clamp, contains, placement, type Tool } from './model'
import { bindings, colors, Session } from './session'
const tools = {
  select: [MousePointer2, '选择 / 移动'],
  rect: [RectangleHorizontal, '矩形'],
  ellipse: [Circle, '椭圆'],
  arrow: [ArrowUpRight, '箭头'],
  pen: [PenLine, '画笔'],
  highlighter: [Highlighter, '荧光笔'],
  line: [Minus, '直线'],
  text: [Type, '文字'],
  number: [CircleDot, '序号'],
  cover: [Square, '实色遮挡'],
  mosaic: [Grid2X2, '马赛克'],
  blur: [Droplets, '模糊'],
} as const
export function viewport(s: Session) {
  if (s.long) return s.long.viewport
  if (s.pin) return { x: 0, y: 0, w: innerWidth, h: innerHeight }
  const r = s.area
  const nearest =
    s.scene.displays.find((d) => contains(d, s.point)) ??
    s.scene.displays.find((d) => contains(d, r)) ??
    s.space
  return s.viewRect(nearest)
}
function ToolButton({ s, tool }: { s: Session; tool: Tool }) {
  const [Icon, name] = tools[tool]
  const key = Object.keys(bindings)
    .find((k) => bindings[k] === tool)!
    .toUpperCase()
  return (
    <button
      aria-label={name}
      title={name + '  ' + key}
      aria-pressed={s.activeTool === tool}
      onClick={() => s.choose(s.tool === tool && s.selected === undefined ? 'select' : tool)}
    >
      <Icon />
    </button>
  )
}
export function Toolbar({ s }: { s: Session }) {
  const root = useRef<HTMLDivElement>(null)
  const drag = useRef<{ x: number; y: number }>()
  const kind = s.activeTool,
    style = s.style,
    v = viewport(s)
  // Fit the current monitor, even when the WebView spans several screens.
  // Keep output actions together and move overflow tools into the chevron.
  const fixed = s.pin ? 10 : s.long ? 11 : 15
  const dense = v.w < (fixed + s.favorites.length) * 33 + 55
  const limit = dense ? Math.max(0, Math.floor((v.w - 38) / 27) - fixed) : s.favorites.length
  const favorites: Tool[] = ['select', ...s.favorites.slice(0, limit)]
  const extra = (Object.keys(tools) as Tool[]).filter((t) => !favorites.includes(t))
  useLayoutEffect(() => {
    const el = root.current!
    const r = s.viewRect(s.area),
      width = el.offsetWidth,
      height = el.offsetHeight
    const { left, top } = placement({ ...r, x: r.x - v.x, y: r.y - v.y }, width, height, v.w, v.h)
    const p =
      s.dock ??
      (s.long
        ? { x: v.x + (v.w - width) / 2, y: v.y + v.h - height - 12 }
        : { x: v.x + left, y: v.y + top })
    el.style.left = clamp(p.x, v.x + 3, Math.max(v.x + 3, v.x + v.w - width - 3)) + 'px'
    el.style.top = clamp(p.y, v.y + 3, Math.max(v.y + 3, v.y + v.h - height - 3)) + 'px'
  })
  return (
    <div
      ref={root}
      className="toolbar"
      data-dense={dense}
      style={{ maxWidth: v.w - 8, maxHeight: v.h - 8 }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="tools">
        <button
          className="handle"
          title="移动工具栏"
          onPointerDown={(e) => {
            const r = root.current!.getBoundingClientRect()
            drag.current = { x: e.clientX - r.x, y: e.clientY - r.y }
            e.currentTarget.setPointerCapture(e.pointerId)
          }}
          onPointerMove={(e) => {
            if (drag.current) {
              s.dock = { x: e.clientX - drag.current.x, y: e.clientY - drag.current.y }
              s.frame()
            }
          }}
          onPointerUp={() => (drag.current = undefined)}
        >
          <GripVertical />
        </button>
        {favorites.map((t) => (
          <ToolButton key={t} s={s} tool={t} />
        ))}
        <button
          title="更多标注工具"
          aria-label="更多标注工具"
          aria-pressed={s.panel || extra.includes(kind)}
          onClick={() => {
            s.panel = !s.panel
            s.render()
          }}
        >
          <ChevronDown />
        </button>
        <em />
        <button
          title={'撤销  ' + command + '+Z'}
          disabled={!s.history.before.length}
          onClick={() => s.undo()}
        >
          <Undo2 />
        </button>
        <button
          title={'重做  ' + command + '+Shift+Z'}
          disabled={!s.history.after.length}
          onClick={() => s.undo(true)}
        >
          <Redo2 />
        </button>
        <em />
        {!s.pin && !s.long && (
          <button
            title="录制屏幕  G"
            aria-label="录制屏幕"
            onClick={() => s.beginCaptureTool(true)}
          >
            <Video />
          </button>
        )}
        {!s.pin && !s.long && (
          <button title="长截图  L" aria-label="长截图" onClick={() => s.beginCaptureTool()}>
            <GalleryVerticalEnd />
          </button>
        )}
        <button title="识别文字  O" onClick={() => s.toggleRead()}>
          <ScanText />
        </button>
        <button title="截屏翻译  Q" aria-label="截屏翻译" onClick={() => s.toggleTranslate()}>
          <Languages />
        </button>
        <button title="识别二维码与条码" aria-label="识别二维码" onClick={() => s.toggleScan()}>
          <QrCode />
        </button>
        {!s.pin && !s.long && (
          <button
            title="美化（圆角、阴影与背景）"
            aria-label="截图美化"
            aria-pressed={s.beautify.enabled || s.beautifyOpen}
            onClick={() => s.toggleBeautifyPanel()}
          >
            <Sparkles />
          </button>
        )}
        {!s.pin && (
          <button title={'贴到桌面  ' + command + '+T'} onClick={() => s.publish('pin')}>
            <Pin />
          </button>
        )}
        <button
          title={'另存为  ' + command + '+S · Shift 快速保存'}
          onClick={(e) => s.publish(e.shiftKey ? 'quick' : 'save')}
        >
          <Download />
        </button>
        {s.pin ? (
          <button title="完成标注  Esc" onClick={() => s.toggleEdit()}>
            <Check />
          </button>
        ) : (
          <button title="取消  Esc" onClick={() => s.dismissEditor()}>
            <X />
          </button>
        )}
        <button className="done" title="复制  Enter" onClick={() => s.publish('copy')}>
          <Copy />
        </button>
      </div>
      {s.panel && (
        <div className="tools more">
          {extra.map((t) => (
            <ToolButton key={t} s={s} tool={t} />
          ))}
          <span>按住 Shift 约束方向</span>
        </div>
      )}
      {!s.pin && !s.long && s.beautifyOpen && (
        <div className="beautify-panel" aria-label="截图美化设置">
          <div className="beautify-head">
            <label>
              <input
                type="checkbox"
                checked={s.beautify.enabled}
                onChange={(e) => s.patchBeautify({ enabled: e.target.checked })}
              />
              启用美化导出
            </label>
            <button
              type="button"
              onClick={() => s.patchBeautify({ ...beautifyDefaults, enabled: s.beautify.enabled })}
            >
              重置
            </button>
          </div>
          <div className="beautify-swatches">
            {beautifyPresets.map((p) => (
              <button
                key={p.id}
                type="button"
                title={p.label}
                aria-label={p.label}
                aria-pressed={s.beautify.bg === p.id}
                style={{ background: p.css }}
                onClick={() => s.patchBeautify({ bg: p.id, enabled: true })}
              />
            ))}
          </div>
          <label>
            边距
            <input
              type="range"
              aria-label="美化边距"
              min={0}
              max={96}
              value={s.beautify.padding}
              onChange={(e) => s.patchBeautify({ padding: +e.target.value, enabled: true })}
            />
            <span>{s.beautify.padding}</span>
          </label>
          <label>
            圆角
            <input
              type="range"
              aria-label="美化圆角"
              min={0}
              max={32}
              value={s.beautify.radius}
              onChange={(e) => s.patchBeautify({ radius: +e.target.value, enabled: true })}
            />
            <span>{s.beautify.radius}</span>
          </label>
          <label>
            阴影
            <input
              type="range"
              aria-label="美化阴影"
              min={0}
              max={40}
              value={s.beautify.shadow}
              onChange={(e) => s.patchBeautify({ shadow: +e.target.value, enabled: true })}
            />
            <span>{s.beautify.shadow}</span>
          </label>
        </div>
      )}
      {kind !== 'select' && (
        <div className="tools styles">
          <span>{tools[kind][1]}</span>
          {[2, 4, 7, 12].map((size) => (
            <button
              key={size}
              aria-pressed={style.size === size}
              onClick={() => s.change({ size })}
              title={'粗细 ' + size}
            >
              <i style={{ width: size + 1, height: size + 1 }} />
            </button>
          ))}
          <span>{style.size}</span>
          {kind !== 'mosaic' && kind !== 'blur' && (
            <>
              <em />
              {colors.map((color) => (
                <button key={color} title={color} onClick={() => s.change({ color })}>
                  <i
                    className="swatch"
                    data-on={style.color === color}
                    style={{ background: color }}
                  />
                </button>
              ))}
            </>
          )}
          {s.current && (
            <button className="del" title="删除标注  Delete" onClick={() => s.remove()}>
              <Trash2 />
            </button>
          )}
        </div>
      )}
    </div>
  )
}
export function PinControls({ s }: { s: Session }) {
  const menu = s.menu
  const menuRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = menuRef.current
    if (!el || !menu) return
    el.style.top = clamp(menu.y, 2, Math.max(2, innerHeight - el.offsetHeight - 2)) + 'px'
    el.style.left = clamp(menu.x, 2, Math.max(2, innerWidth - el.offsetWidth - 2)) + 'px'
  }, [menu])
  if (menu)
    return (
      <div
        ref={menuRef}
        className="pin-menu"
        style={{
          top: clamp(menu.y, 2, Math.max(2, innerHeight - 380)),
          left: clamp(menu.x, 2, Math.max(2, innerWidth - 178)),
        }}
      >
        <button onClick={() => s.toggleEdit()}>
          <PencilLine />
          {s.edit ? '完成标注' : '编辑标注'}
          <small>E</small>
        </button>
        <button onClick={() => s.toggleRead()}>
          <ScanText />
          选取文字<small>O</small>
        </button>
        <button onClick={() => s.toggleTranslate()}>
          <Languages />
          翻译文字<small>Q</small>
        </button>
        <button onClick={() => s.toggleScan()}>
          <QrCode />
          识别二维码
        </button>
        <div className="pin-menu-row" aria-label="方向变换">
          <button title={'旋转 90°  ' + command + '+R'} onClick={() => s.rotatePin()}>
            <RotateCw size={15} />
            旋转 90°
          </button>
          <button title="水平翻转" aria-label="水平翻转" onClick={() => s.flipPin('x')}>
            <FlipHorizontal2 size={15} />
          </button>
          <button title="垂直翻转" aria-label="垂直翻转" onClick={() => s.flipPin('y')}>
            <FlipVertical2 size={15} />
          </button>
        </div>
        <button onClick={() => s.publish('copy')}>
          <Copy />
          复制<small>{command}+C</small>
        </button>
        <button onClick={() => s.publish('save')}>
          <Download />
          另存为<small>{command}+S</small>
        </button>
        <button
          onClick={() => {
            s.menu = undefined
            s.scale(1)
          }}
        >
          <Focus />
          原始大小<small>0</small>
        </button>
        <button title="浏览时按 Shift 双击贴图" onClick={() => s.toggleCompact()}>
          <PanelTopClose />
          {s.compact ? '还原贴图' : '缩略显示'}
          {!s.edit && <small>R</small>}
        </button>
        <button title="隐藏后可从托盘或工作台显示" onClick={() => s.hide()}>
          <EyeOff />
          隐藏贴图{!s.edit && <small>B</small>}
        </button>
        <button title="从托盘找回贴图并解除穿透" onClick={() => s.through()}>
          <MousePointerClick />
          鼠标穿透
        </button>
        <button onClick={() => s.close()}>
          <X />
          关闭<small>Esc</small>
        </button>
      </div>
    )
  return !s.edit && !s.pass ? (
    <div className="pin-actions">
      {s.compact ? (
        <button title="还原大小" onClick={() => s.toggleCompact()}>
          <ZoomIn />
        </button>
      ) : (
        <button title="编辑标注  E" onClick={() => s.toggleEdit()}>
          <PencilLine />
        </button>
      )}
      {!s.compact && (
        <button title="选取文字  O" onClick={() => s.toggleRead()}>
          <ScanText />
        </button>
      )}
      <button title="复制原图及标注" onClick={() => s.publish('copy')}>
        <Copy />
      </button>
      <button
        title="更多操作"
        onClick={() => {
          s.menu = { x: innerWidth - 176, y: 5 }
          s.render()
        }}
      >
        <Ellipsis />
      </button>
      <button title="关闭贴图" onClick={() => s.close()}>
        <X />
      </button>
    </div>
  ) : null
}
