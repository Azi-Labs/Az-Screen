// Exercise the bundled UI with generated pixels. No native permission or personal images needed.
const { chromium } = require('playwright-core')
const fs = require('node:fs'),
  assert = require('node:assert/strict'),
  http = require('node:http'),
  path = require('node:path')
const output = 'qa-output'
fs.mkdirSync(output, { recursive: true })
const server = http.createServer((req, res) => {
  const file = path.join('dist', req.url === '/' ? 'index.html' : req.url.slice(1))
  if (!path.resolve(file).startsWith(path.resolve('dist') + path.sep) || !fs.existsSync(file)) {
    res.writeHead(404)
    return res.end()
  }
  res.setHeader(
    'Content-Type',
    { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html' }[path.extname(file)] ||
      'image/svg+xml',
  )
  res.end(fs.readFileSync(file))
})
function mock({ label, scene, base }) {
  const seen = (window.events = []),
    handlers = {},
    callbacks = {}
  let next = 1
  let prefs = {
    theme: 'light',
    folder: 'Pictures / Az-Screen',
    snap: true,
    keys: ['Ctrl+1', 'Ctrl+2', 'Ctrl+3'],
    notices: [],
  }
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} }
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label }, currentWebview: { label } },
    transformCallback(cb) {
      callbacks[next] = cb
      return next++
    },
    unregisterCallback() {},
    async invoke(key, p) {
      if (key === 'plugin:event|listen') {
        handlers[p.event] = callbacks[p.handler]
        return p.handler
      }
      if (key === 'plugin:event|unlisten') return
      if (key === 'scene') return scene
      if (key === 'settings') return prefs
      if (key === 'configure') {
        if (p.change === 'theme') prefs.theme = p.value
        if (p.change === 'key') prefs.keys[p.index] = p.value
        return { ...prefs }
      }
      if (key === 'pins') return { items: [], closed: 1 }
      if (key === 'frame') {
        const t = scene.tiles[p.index],
          c = document.createElement('canvas')
        const w = (c.width = t.width),
          h = (c.height = t.height),
          ctx = c.getContext('2d')
        if (base) {
          const image = new Image()
          image.src = base
          await image.decode()
          ctx.drawImage(image, 0, 0)
        } else {
          ctx.fillStyle = '#e8eef8'
          ctx.fillRect(0, 0, w, h)
          ctx.fillStyle = '#ffffff'
          ctx.fillRect(146, 95, w - 292, h - 184)
          ctx.fillStyle = '#263452'
          ctx.font = 'bold 28px sans-serif'
          ctx.fillText('工作量统计', 202, 180)
          ctx.fillStyle = '#61718b'
          ctx.font = '17px sans-serif'
          ctx.fillText('2026 年 12 月     /     项目进度表', 202, 217)
          for (let i = 0; i < 4; i++) {
            ctx.fillStyle = i % 2 ? '#fff' : '#f5f7fb'
            ctx.fillRect(202, 248 + 64 * i, 690, 64)
            ctx.fillStyle = '#172944'
            ctx.fillText(['开发', '设计', '测试', '发布'][i], 228, 289 + 64 * i)
            ctx.fillText(['12', '24', '18', '6'][i], 408, 289 + 64 * i)
            ctx.fillStyle = '#738aff'
            ctx.fillRect(526, 272 + 64 * i, [146, 280, 226, 74][i], 14)
          }
        }
        return ctx.getImageData(0, 0, w, h).data.buffer
      }
      if (key === 'publish') {
        const data = new Uint8Array(p),
          n = new DataView(data.buffer).getUint32(0, true)
        const meta = JSON.parse(new TextDecoder().decode(data.slice(4, 4 + n)))
        const png = data.slice(4 + n)
        const image = await createImageBitmap(new Blob([png], { type: 'image/png' }))
        const c = document.createElement('canvas')
        c.width = image.width
        c.height = image.height
        const ctx = c.getContext('2d')
        ctx.drawImage(image, 0, 0)
        window.lastImage = c.toDataURL()
        window.check = (x, y) => [...ctx.getImageData(x, y, 1, 1).data]
        seen.push({ key, meta, w: image.width, h: image.height })
        if (window.rejectSave) throw '保存失败'
        return 'ok'
      }
      seen.push({ key, p })
    },
  }
  window.emit = (name, payload) => handlers[name]?.({ event: name, payload })
}
async function run() {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const browser = await chromium.launch({ executablePath: process.env.AZ_CHROME, headless: true })
  const errors = []
  async function page(label, width, height, scene, base) {
    const p = await browser.newPage({ viewport: { width, height } })
    p.setDefaultTimeout(3500)
    p.on('pageerror', (e) => {
      console.error(e)
      errors.push(String(e))
    })
    await p.addInitScript(mock, { label, scene, base })
    await p.goto('http://127.0.0.1:' + server.address().port)
    await p.waitForSelector(label === 'main' ? '.hero' : '.editor')
    return p
  }
  const shot = (p, name) => p.screenshot({ path: output + '/' + name + '.png' })
  async function drag(p, x, y, a, b) {
    await p.mouse.move(x, y)
    await p.mouse.down()
    await p.mouse.move(a, b, { steps: 5 })
    await p.mouse.up()
  }
  const event = async (p, key) => {
    await p.waitForFunction((key) => window.events.some((e) => e.key === key), key)
    return p.evaluate((key) => window.events.filter((e) => e.key === key).at(-1), key)
  }
  const button = (p, name) => p.getByRole('button', { name, exact: true }).click()
  try {
    const home = await page('main', 910, 610)
    await shot(home, 'home')
    await button(home, '设置')
    await button(home, '深色')
    await shot(home, 'settings')
    await home.locator('.bind').first().click()
    await home.keyboard.press('Alt+Shift+F6')
    await home.getByText('F6').waitFor()
    await home.setViewportSize({ width: 720, height: 520 })
    await button(home, '工作台')
    await shot(home, 'compact')
    await button(home, '3 秒')
    assert.equal((await event(home, 'action')).p.kind, 'delay')
    await home.close()
    console.log('PASS home / key binding / theme / delay')
    const r = { x: -500, y: -100, w: 1100, h: 720 }
    const scene = {
      id: 2,
      pin: false,
      bounds: r,
      windows: [{ x: -354, y: -5, w: 808, h: 536 }],
      tiles: [{ bounds: r, width: r.w, height: r.h }],
      displays: [r],
      cursor: [-280, 55],
    }
    const p = await page('shot', 1100, 720, scene)
    await event(p, 'present')
    await shot(p, 'snap')
    await p.mouse.click(235, 153)
    assert.equal(await p.locator('.size').textContent(), '808 × 536')
    await drag(p, 954, 631, 952, 626)
    assert.equal(await p.locator('.size').textContent(), '806 × 531')
    await p.keyboard.press('ArrowRight')
    await button(p, '箭头')
    await drag(p, 333, 239, 400, 277)
    await button(p, '序号')
    await p.mouse.click(180, 282)
    await p.mouse.click(180, 346)
    await button(p, '文字')
    await p.mouse.click(578, 181)
    const input = p.locator('.text-input')
    await input.fill('请核对第 2 列')
    await input.evaluate((t) =>
      t.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, isComposing: true })),
    )
    assert.equal(await input.count(), 1)
    await input.press('Control+Enter')
    await button(p, '更多标注工具')
    await button(p, '实色遮挡')
    await drag(p, 400, 327, 450, 361)
    await p.keyboard.press('Control+z')
    await p.keyboard.press('Control+Shift+z')
    await shot(p, 'annotation')
    await p.keyboard.press('Control+t')
    const first = await event(p, 'publish')
    assert.deepEqual(first.meta.at, { x: -353, y: -5, w: 806, h: 531 })
    assert.equal(first.meta.action, 'pin')
    const model = first.meta.model
    const active = (m) => m.frames[m.cursor].map((i) => m.objects[i])
    assert.equal(active(model).length, 5)
    assert.deepEqual(
      active(model).map((m) => m.kind),
      ['arrow', 'number', 'number', 'text', 'cover'],
    )
    assert.deepEqual(active(model)[0].a, { x: 186, y: 144 })
    assert.equal(active(model)[2].text, '2')
    const base = await p.evaluate(() => window.lastImage)
    assert.notDeepEqual(await p.evaluate(() => window.check(270, 248)), [21, 35, 62, 255])
    await p.close()
    console.log('PASS snap / resize / nudge / arrow / number / IME / cover / undo / pin')

    const pin = await page(
      'pin-3',
      806,
      531,
      {
        ...scene,
        id: 3,
        pin: true,
        bounds: first.meta.at,
        tiles: [{ bounds: first.meta.at, width: 806, height: 531 }],
        model,
      },
      base,
    )
    await event(pin, 'present')
    await pin.mouse.move(70, 110)
    await pin.mouse.wheel(0, 100)
    assert.equal((await event(pin, 'pin_option')).p.kind, 'resize')
    await pin.setViewportSize({ width: 403, height: 266 })
    await pin.keyboard.down('Control')
    await pin.mouse.wheel(0, 200)
    await pin.keyboard.up('Control')
    await pin.waitForFunction(() => document.querySelector('.photo').style.opacity === '0.95')
    await pin.keyboard.press('e')
    await pin.mouse.dblclick(240, 49)
    await pin.locator('.text-input').fill('已核对')
    await pin.locator('.text-input').press('Control+Enter')
    await pin.keyboard.press('v')
    await pin.mouse.click(110, 82)
    await drag(pin, 126, 91, 150, 105)
    await pin.keyboard.press('Escape')
    await pin.keyboard.press('Control+c')
    const copy = await event(pin, 'publish')
    assert.equal(copy.meta.action, 'copy')
    assert.equal(copy.w, 806)
    assert.equal(copy.h, 531)
    assert.equal(copy.meta.model, undefined)
    assert.deepEqual(await pin.evaluate(() => window.check(270, 248)), [21, 35, 62, 255])
    await pin.mouse.click(80, 84, { button: 'right' })
    await button(pin, '鼠标穿透')
    await pin.waitForFunction(() =>
      window.events.some((e) => e.key === 'pin_option' && e.p.kind === 'pass'),
    )
    await pin.evaluate(() => window.emit('recover'))
    await pin.keyboard.press('Escape')
    const closed = await event(pin, 'dismiss')
    assert.equal(active(closed.p.model)[3].text, '已核对')
    assert.notEqual(active(closed.p.model)[0].b.x, 253)
    const restored = await page(
      'pin-6',
      403,
      266,
      {
        ...scene,
        id: 6,
        pin: true,
        bounds: { x: 0, y: 0, w: 403, h: 266 },
        tiles: [{ bounds: first.meta.at, width: 806, height: 531 }],
        model: closed.p.model,
      },
      base,
    )
    await event(restored, 'present')
    await restored.keyboard.press('Control+z')
    await restored.keyboard.press('Escape')
    const savedAgain = await event(restored, 'dismiss')
    assert.equal(active(savedAgain.p.model)[0].b.x, 253)
    assert.equal(active(savedAgain.p.model)[3].text, '已核对')
    await restored.close()
    await pin.close()
    console.log(
      'PASS 50% pin / opacity / text and arrow edits / original-size copy / click-through / restore state',
    )
    const second = await page('shot', 1100, 720, { ...scene, id: 4 })
    await drag(second, 10, 10, 240, 190)
    await second.evaluate(() => (window.rejectSave = true))
    await second.keyboard.press('Control+s')
    await second.getByText('保存失败').waitFor()
    await second.evaluate(() => (window.rejectSave = false))
    await second.keyboard.press('Control+Shift+s')
    await event(second, 'dismiss')
    assert.equal((await event(second, 'publish')).meta.action, 'quick')
    await second.close()
    const third = await page('shot', 1100, 720, { ...scene, id: 5 })
    await third.keyboard.press('c')
    assert.equal((await event(third, 'copy_color')).p.value, '#FFFFFF')
    console.log('PASS failed save / retry / color sampler')
    await third.close()
    const left = { x: -400, y: 0, w: 400, h: 620 },
      right = { x: 0, y: 0, w: 500, h: 620 }
    const mixed = await page('shot', 900, 620, {
      ...scene,
      id: 9,
      bounds: { x: -400, y: 0, w: 900, h: 620 },
      windows: [],
      displays: [left, right],
      tiles: [
        { bounds: left, width: 400, height: 620 },
        { bounds: right, width: 1000, height: 1240 },
      ],
    })
    await drag(mixed, 300, 25, 500, 105)
    assert.equal(await mixed.locator('.size').textContent(), '400 × 160')
    await mixed.keyboard.press('Enter')
    const retina = await event(mixed, 'publish')
    assert.deepEqual([retina.w, retina.h], [400, 160])
    assert.deepEqual(
      await mixed.evaluate(() => [199, 200].map((x) => window.check(x, 50)[3])),
      [255, 255],
    )
    await mixed.close()
    const draw = await page('shot', 1100, 720, { ...scene, id: 10 })
    await drag(draw, 130, 60, 965, 540)
    for (const [i, k] of ['r', 'o', 'l', 'p', 'h', 'b', 'm'].entries()) {
      await draw.keyboard.press(k)
      await drag(draw, 155 + i * 110, 162, 230 + i * 110, 308)
    }
    await draw.keyboard.press('Tab')
    assert.equal(await draw.locator('.toolbar').count(), 0)
    await draw.keyboard.press('Tab')
    await draw.keyboard.press('Control+t')
    const other = await event(draw, 'publish')
    assert.deepEqual(
      active(other.meta.model).map((m) => m.kind),
      ['rect', 'ellipse', 'line', 'pen', 'highlighter', 'blur', 'mosaic'],
    )
    await draw.close()
    console.log('PASS mixed 1x and 2x display seam / remaining drawing tools / toolbar toggle')
    if (process.env.AZ_SCREEN_BENCH === '1') {
      const rect = { x: 0, y: 0, w: 3840, h: 2160 }
      const large = await page('shot', 3840, 2160, {
        ...scene,
        id: 11,
        bounds: rect,
        windows: [],
        displays: [rect],
        tiles: [{ bounds: rect, width: 3840, height: 2160 }],
      })
      await large.keyboard.press('Control+a')
      await large.keyboard.press('r')
      await large.mouse.move(560, 400)
      await large.mouse.down()
      const frames = await large.evaluate(async () => {
        const el = document.querySelector('.stage')
        const next = () =>
          new Promise((resolve) => requestAnimationFrame(() => resolve(performance.now())))
        const times = []
        let last = await next()
        for (let i = 0; i < 600; i++) {
          el.dispatchEvent(
            new PointerEvent('pointermove', {
              bubbles: true,
              buttons: 1,
              pointerId: 1,
              clientX: 2010 + 800 * Math.sin(i / 48),
              clientY: 1250 + 550 * Math.cos(i / 60),
            }),
          )
          const now = await next()
          times.push(now - last)
          last = now
        }
        times.sort((a, b) => a - b)
        return { samples: times.length, p50: times[299], p95: times[569], max: times[599] }
      })
      console.log('4K synthetic rectangle drag, frame intervals (ms)', frames)
      await large.mouse.move(2360, 1440)
      await large.mouse.up()
      await large.keyboard.press('Enter')
      const result = await event(large, 'publish')
      assert.deepEqual([result.w, result.h], [3840, 2160])
      assert.deepEqual(await large.evaluate(() => window.check(560, 700)), [255, 69, 78, 255])
      await large.close()
    }
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
}
run()
  .catch((e) => {
    console.error(e)
    process.exitCode = 1
  })
  .finally(() => server.close())
