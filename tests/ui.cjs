// Exercise the bundled UI with generated pixels. No native permission or personal images needed.
const scrollUI = require('./scroll-ui.cjs')
const recorderUI = require('./recorder-ui.cjs')
const { chromium } = require('playwright-core')
const fs = require('node:fs'),
  assert = require('node:assert/strict'),
  http = require('node:http'),
  path = require('node:path')
const output = process.env.AZ_UI_OUTPUT || 'qa-output'
const ui = process.env.AZ_UI_ROOT || 'dist'
fs.mkdirSync(output, { recursive: true })
const server = http.createServer((req, res) => {
  const file = path.join(ui, req.url === '/' ? 'index.html' : req.url.slice(1))
  if (!path.resolve(file).startsWith(path.resolve(ui) + path.sep) || !fs.existsSync(file)) {
    res.writeHead(404)
    return res.end()
  }
  res.setHeader(
    'Content-Type',
    { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.png': 'image/png' }[
      path.extname(file)
    ] || 'image/svg+xml',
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
    manual_ocr: scene?.manual_ocr,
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
      if (key === 'reserve_copy') return window.reserveCopy?.() ?? 1
      if (key === 'scene') return scene
      if (key === 'settings') return prefs
      if (key === 'configure') {
        if (p.change === 'theme') prefs.theme = p.value
        if (p.change === 'save_format') prefs.save_format = p.value
        if (p.change === 'jpeg_quality') prefs.jpeg_quality = Number(p.value)
        if (p.change === 'autostart') prefs.autostart = p.value === 'true'
        if (p.change === 'translate') prefs.translate = JSON.parse(p.value)
        if (p.change === 'key' && p.index === 3) prefs.toggle_pins = p.value
        else if (p.change === 'key') prefs.keys[p.index] = p.value
        return { ...prefs }
      }
      if (key === 'translate_texts') {
        seen.push({ key, p })
        const items = p.texts.map((t) =>
          p.target === 'en' ? 'Translated: ' + t : '译文：' + t,
        )
        return {
          items,
          detected: 'en',
          target: p.target || 'zh-Hans',
          provider: p.provider || 'bing',
          mode: 'blocks',
        }
      }
      if (key === 'scan_codes') {
        seen.push({ key })
        return (
          window.codes ?? [
            {
              format: 'QR Code',
              text: 'https://screen.azi36.com/',
              url: true,
              x: 0.2,
              y: 0.2,
              w: 0.25,
              h: 0.25,
            },
          ]
        )
      }
      if (key === 'open_link') {
        seen.push({ key, p })
        return null
      }
      if (key === 'pins') return window.pinList?.() ?? { items: [], closed: 1 }
      if (key.startsWith('recording_')) return window.recMock(key, p)
      if (key.startsWith('scroll_')) return window.scrollMock(key, p)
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
        if (p.id !== scene.id && window.refreshColor) {
          if (p.index === window.failTile) throw '屏幕读取失败'
          ctx.fillStyle = window.refreshColor
          ctx.fillRect(0, 0, w, h)
        }
        return ctx.getImageData(0, 0, w, h).data.buffer
      }
      if (key === 'publish' || key === 'recognize') {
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
        if (key === 'publish' && meta.action === 'copy') await window.finishCopy?.(meta)
        seen.push({ key, meta, w: image.width, h: image.height })
        if (key === 'recognize') {
          if (window.ocrError) throw '识字进程意外退出，请重试'
          if (window.ocrPositions)
            return window.ocrPositions
              .filter((y) => y >= meta.at.y && y < meta.at.y + meta.at.h)
              .map((y) => ({
                x: 0.12,
                w: 0.27,
                y: (y - meta.at.y - 4) / meta.at.h,
                h: 8 / meta.at.h,
                text: 'row ' + y,
              }))
          const data = window.rows ?? [
            { x: 0.12, y: 0.14, w: 0.36, h: 0.08, text: '截图工具' },
            { x: 0.12, y: 0.35, w: 0.6, h: 0.1, text: 'Az-Screen 123' },
          ]
          if (window.ocrDelay) await new Promise((done) => setTimeout(done, window.ocrDelay))
          return data
        }
        if (window.rejectSave) throw '保存失败'
        return 'ok'
      }
      seen.push({ key, p })
      if (key === 'refresh_shot') {
        if (p.phase === 'peek') await new Promise((done) => setTimeout(done, 45))
        if (p.phase === 'read') return { ...scene, id: scene.id + 1000 }
        return null
      }
      if (key === 'pin_option' && p.kind === 'pass') window.emit('pin-pass', !!p.value)
      if (key === 'snap_controls') {
        if (window.snapDelay) await new Promise((done) => setTimeout(done, window.snapDelay))
        return window.levels || []
      }
      if (key === 'history_list')
        return (window.library ?? []).filter(
          (x) => (!p.kind || x.kind === p.kind) && (!p.q || x.text.includes(p.q)),
        )
      if (key === 'history_thumb') {
        const c = document.createElement('canvas')
        c.width = 300
        c.height = 150
        const ctx = c.getContext('2d')
        ctx.fillStyle = '#fff'
        ctx.fillRect(0, 0, 300, 150)
        ctx.fillStyle = '#273461'
        ctx.font = 'bold 22px sans-serif'
        ctx.fillText('项目进度表', 33, 50)
        ctx.fillStyle = '#7088ef'
        ctx.fillRect(33, 76, 180, 10)
        ctx.fillRect(33, 106, 111, 10)
        return (await new Promise((resolve) => c.toBlob(resolve))).arrayBuffer()
      }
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
    await p.addInitScript(recorderUI.install)
    await p.addInitScript(scrollUI.install)
    await p.addInitScript(mock, { label, scene, base })
    await p.goto('http://127.0.0.1:' + server.address().port)
    await p.waitForSelector(
      label === 'main' ? '.hero' : label.startsWith('ink-') ? '.rec-stage' : '.editor',
    )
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
    const fixture = await home.evaluate(() => {
      const c = document.createElement('canvas')
      c.width = 720
      c.height = 222
      const ctx = c.getContext('2d')
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(0, 0, c.width, c.height)
      ctx.fillStyle = '#10182e'
      ctx.font = 'bold 48px "Microsoft YaHei UI","PingFang SC",sans-serif'
      ctx.fillText('截图工具 测试文字', 36, 82)
      ctx.fillText('Az-Screen 123', 36, 166)
      return c.toDataURL('image/png').split(',')[1]
    })
    fs.writeFileSync(path.join(output, 'ocr-fixture.png'), Buffer.from(fixture, 'base64'))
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
    await require('./desktop-ui.cjs')({ page, scene, shot, drag, event, button })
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
      t.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, isComposing: true }),
      ),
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
    const recorded = await event(pin, 'recognize')
    assert.equal(recorded.meta.action, 'record')
    assert.equal(recorded.meta.model, undefined)
    assert.deepEqual(await pin.evaluate(() => window.check(270, 248)), [21, 35, 62, 255])
    await pin.locator('.passive .readline').first().waitFor()
    assert.equal(await pin.locator('.readbar').count(), 0)
    await drag(pin, 99, 97, 241, 97)
    await pin.keyboard.press('Control+c')
    assert.equal((await event(pin, 'write_text')).p.value, '截图')
    await pin.keyboard.press('Escape')
    await pin.keyboard.press('Shift+c')
    await pin.waitForFunction(() =>
      window.events.some((e) => e.key === 'write_text' && e.p.value === '截图工具\nAz-Screen 123'),
    )
    await pin.keyboard.press('Control+a')
    await pin.getByText('已选 2 行').waitFor()
    await pin.keyboard.press('Escape')
    await pin.keyboard.down('Alt')
    await pin.mouse.click(141, 99)
    await pin.keyboard.up('Alt')
    await pin.waitForFunction(() => window.events.some((e) => e.key.includes('start_dragging')))
    assert.equal(
      await pin.evaluate(() => window.events.filter((e) => e.key === 'recognize').length),
      1,
    )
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
    await pin.waitForFunction(() =>
      window.events.some((e) => e.key === 'publish' && e.meta.action === 'copy'),
    )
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
        restored: true,
      },
      base,
    )
    await event(restored, 'present')
    await restored.keyboard.press('Control+z')
    await restored.keyboard.press('Escape')
    const savedAgain = await event(restored, 'dismiss')
    assert.equal(
      await restored.evaluate(() => window.events.some((e) => e.key === 'publish')),
      false,
    )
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
    for (const [i, k] of ['r', 'i', 'f', 'p', 'h', 'b', 'm'].entries()) {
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
    const snap = await page('shot', 1100, 720, { ...scene, id: 21 })
    await snap.evaluate(() => {
      window.levels = [
        { x: -298, y: 40, w: 200, h: 62 },
        { x: -312, y: 30, w: 360, h: 196 },
      ]
    })
    await snap.mouse.move(250, 156)
    await snap.locator('.size').filter({ hasText: '200 × 62' }).waitFor()
    await snap.mouse.wheel(0, -100)
    await snap.locator('.size').filter({ hasText: '360 × 196' }).waitFor()
    await snap.mouse.click(250, 156)
    assert.equal(await snap.locator('.size').textContent(), '360 × 196')
    await snap.close()
    const slow = await page('shot', 1100, 720, { ...scene, id: 22 })
    await slow.evaluate(() => {
      window.snapDelay = 500
      window.levels = [{ x: -298, y: 40, w: 200, h: 62 }]
      window.events.length = 0
    })
    await slow.mouse.move(235, 155)
    await event(slow, 'snap_controls')
    await drag(slow, 235, 155, 650, 501)
    await slow.waitForTimeout(540)
    assert.equal(await slow.locator('.size').textContent(), '415 × 346')
    await slow.close()
    console.log('PASS parent selection / slow candidates do not replace drag')

    const read = await page('shot', 1100, 720, { ...scene, id: 23 })
    await drag(read, 150, 95, 910, 590)
    await read.evaluate(() => {
      window.ocrDelay = 400
      window.rows = [{ text: '旧版本', x: 0.1, y: 0.1, w: 0.3, h: 0.1 }]
    })
    await read.keyboard.press('o')
    await event(read, 'recognize')
    await read.keyboard.press('Escape')
    await read.keyboard.press('d')
    await drag(read, 182, 130, 510, 201)
    await read.evaluate(() => {
      window.ocrDelay = 0
      window.rows = [
        { text: '开发', x: 0.102, y: 0.36, w: 0.044, h: 0.04 },
        { text: '设计', x: 0.102, y: 0.49, w: 0.044, h: 0.04 },
      ]
    })
    await read.keyboard.press('o')
    await read.locator('.readline').first().waitFor()
    await read.waitForTimeout(450)
    assert.deepEqual(await read.evaluate(() => window.check(100, 60)), [21, 35, 62, 255])
    assert.equal(await read.locator('[title="旧版本"]').count(), 0)
    assert.equal(await read.locator('.readline').count(), 2)
    await drag(read, 199, 238, 495, 300)
    await shot(read, 'read')
    await read.keyboard.press('Control+c')
    assert.equal((await event(read, 'write_text')).p.value, '开发')
    await event(read, 'dismiss')
    assert.equal(
      await read.evaluate(() => window.events.filter((v) => v.key === 'publish').length),
      0,
    )
    await read.close()
    const readpin = await page('pin-24', 740, 410, {
      ...scene,
      id: 24,
      pin: true,
      restored: true,
      manual_ocr: true,
    })
    await readpin.evaluate(() => (window.ocrError = true))
    await readpin.keyboard.press('o')
    await readpin.getByText('识字进程意外退出，请重试').waitFor()
    await readpin.evaluate(() => (window.ocrError = false))
    await readpin.locator('[title="重新识别"]').click()
    await readpin.locator('.readline').first().waitFor()
    await readpin.mouse.click(132, 71)
    await readpin.keyboard.press('Control+c')
    assert.equal((await event(readpin, 'write_text')).p.value, '截图工具')
    await drag(readpin, 90, 74, 221, 74)
    await readpin.keyboard.press('Control+c')
    await readpin.waitForFunction(() =>
      window.events.some((e) => e.key === 'write_text' && e.p.value === '截图'),
    )
    await readpin.keyboard.press('Escape')
    await readpin.mouse.wheel(0, -60)
    await event(readpin, 'pin_option')
    await readpin.setViewportSize({ width: 520, height: 300 })
    await readpin.keyboard.press('o')
    await readpin.locator('.readline').first().waitFor()
    assert.equal(
      await readpin.evaluate(() => window.events.filter((e) => e.key === 'recognize').length),
      2,
    )
    await readpin.keyboard.press('Control+a')
    await readpin.locator('[title="编辑识别文字"]').click()
    await readpin.locator('.readbar textarea').fill('第一行\n第二行')
    await readpin.locator('[title="合并断行"]').click()
    await readpin.keyboard.press('Control+c')
    await readpin.waitForFunction(() =>
      window.events.some((e) => e.key === 'write_text' && e.p.value === '第一行第二行'),
    )
    await readpin.close()
    console.log(
      'PASS OCR cancellation / covered pixels / region copy / retry / zoom cache / editable text',
    )
    const card = await page('pin-25', 360, 150, {
      ...scene,
      id: 25,
      pin: true,
      tiles: [],
      card: '#3568ff',
    })
    assert.equal((await event(card, 'record_card')).p.color, true)
    await shot(card, 'color')
    await card.locator('[title="复制 RGB"]').click()
    assert.equal((await event(card, 'write_text')).p.value, 'rgb(53, 104, 255)')
    await card.keyboard.press('e')
    await card.locator('textarea').fill('明天 10 点\n整理验收记录')
    await card.keyboard.press('Control+Enter')
    assert.equal(await card.locator('.note').textContent(), '明天 10 点\n整理验收记录')
    await card.waitForFunction(() =>
      window.events.some((e) => e.key === 'checkpoint' && e.p.card.startsWith('明天')),
    )
    await card.keyboard.press('Escape')
    assert.equal((await event(card, 'dismiss')).p.card, '明天 10 点\n整理验收记录')
    await card.close()
    const library = await page('main', 910, 610)
    await library.evaluate(() => {
      window.library = [
        ['copy', '项目进度表'],
        ['text', '明天 10 点\n整理验收记录'],
        ['color', '#3568FF'],
        ['pin', '项目进度表'],
        ['save', '进度表'],
        ['color', 'rgb(47, 176, 114)'],
      ].map(([kind, text], index) => ({
        id: 6 - index,
        kind,
        text,
        w: ['text', 'color'].includes(kind) ? 0 : 300,
        h: 150,
        status: 1,
        time: Date.now() - index * 2170000,
      }))
    })
    await button(library, '历史')
    await library.locator('.thumb img').first().waitFor()
    await shot(library, 'library')
    await library.locator('.filters input[type=search]').fill('项目')
    await library.waitForFunction(() => document.querySelectorAll('.library article').length === 2)
    await library.locator('[aria-label=筛选来源]').selectOption('pin')
    await library.waitForFunction(() => document.querySelectorAll('.library article').length === 1)
    await library.locator('.thumb').click()
    assert.deepEqual((await event(library, 'history_do')).p, { kind: 'pin', id: 3 })
    await button(library, '清空历史')
    await button(library, '取消')
    assert.equal(
      await library.evaluate(() => window.events.filter((e) => e.key === 'history_do').length),
      1,
    )
    await button(library, '设置')
    await button(library, '深色')
    await library.setViewportSize({ width: 720, height: 520 })
    await button(library, '历史')
    await library.locator('.thumb img').first().waitFor()
    await shot(library, 'library-dark')
    assert.equal(
      await library.evaluate(
        () =>
          document.querySelector('main').scrollWidth <= document.querySelector('main').clientWidth,
      ),
      true,
    )
    await library.close()
    console.log(
      'PASS color / edited note / checkpoint / search / source / re-pin / safe clear / narrow dark',
    )
    await scrollUI.test({ page, scene, shot, drag, event, button, active, output })
    await recorderUI.test({ page, scene, shot, drag, event, button, output })

    // Verify daily-driver additions: screenshot translation (in-place + bilingual),
    // QR scanner, beautify frame export, pin rotate/flip, and settings persistence.
    const tr = await page('shot', 1100, 720, { ...scene, id: 601 })
    await drag(tr, 150, 95, 910, 590)
    await tr.keyboard.press('q')
    await tr.locator('.translate-box').first().waitFor()
    await shot(tr, 'translate-inplace')
    await tr.locator('[title="双语对照面板"]').click()
    await tr.locator('.translate-panel').waitFor()
    await shot(tr, 'translate-panel')
    await tr.keyboard.press(' ')
    assert.equal(await tr.locator('.translate-box').count(), 0)
    await tr.keyboard.press(' ')
    await tr.locator('.translate-box').first().waitFor()
    await tr.locator('[title="复制原位译图"]').click()
    const trImg = await event(tr, 'publish')
    assert.equal(trImg.meta.action, 'copy')
    assert.equal(trImg.w, 760)
    assert.equal(trImg.h, 495)
    await tr.close()

    const qr = await page('shot', 1100, 720, { ...scene, id: 602 })
    await drag(qr, 150, 95, 650, 495)
    await button(qr, '识别二维码')
    await qr.locator('.scan-box').first().waitFor()
    await qr.getByText('https://screen.azi36.com/').waitFor()
    await qr.getByRole('button', { name: '打开' }).click()
    assert.equal((await event(qr, 'open_link')).p.url, 'https://screen.azi36.com/')
    await qr.close()

    const beauty = await page('shot', 1100, 720, { ...scene, id: 603 })
    await drag(beauty, 200, 140, 600, 440)
    await button(beauty, '截图美化')
    await beauty.locator('.beautify-panel').waitFor()
    await shot(beauty, 'beautify')
    await beauty.keyboard.press('Enter')
    const beautyOut = await event(beauty, 'publish')
    assert.equal(beautyOut.w, 400 + 36 * 2)
    assert.equal(beautyOut.h, 300 + 36 * 2)
    await beauty.close()

    const rot = await page('pin-604', 800, 500, {
      ...scene,
      id: 604,
      pin: true,
      restored: true,
      manual_ocr: true,
      bounds: { x: 0, y: 0, w: 800, h: 500 },
      tiles: [{ bounds: { x: 0, y: 0, w: 800, h: 500 }, width: 800, height: 500 }],
    })
    await event(rot, 'present')
    await rot.mouse.click(200, 200, { button: 'right' })
    await rot.getByRole('button', { name: /旋转 90°/ }).click()
    const resizeOpt = await event(rot, 'pin_option')
    assert.equal(resizeOpt.p.kind, 'resize')
    assert.equal(resizeOpt.p.rotated, true)
    await rot.keyboard.press('Control+c')
    const rotCopy = await event(rot, 'publish')
    assert.equal(rotCopy.w, 500)
    assert.equal(rotCopy.h, 800)
    await rot.close()

    const cfg = await page('main', 910, 610)
    await button(cfg, '设置')
    await button(cfg, 'WebP')
    await cfg.getByRole('switch', { name: '开机自动启动' }).click()
    await cfg.getByLabel('默认翻译引擎').selectOption('openai')
    await cfg.getByLabel('OpenAI 模型名称').waitFor()
    await shot(cfg, 'settings-new')
    await cfg.close()
    console.log('PASS translate (in-place + panel) / QR scan / beautify / pin rotate / new settings')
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
