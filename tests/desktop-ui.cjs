const assert = require('node:assert/strict')
module.exports = async function desktop({ page, scene, event, drag, button, shot }) {
  const pin = await page('pin-501', 800, 500, { ...scene, id: 501, pin: true })
  await event(pin, 'present')
  const calls = async (p, kind) =>
    p.evaluate((kind) => window.events.filter((e) => e.key === kind).map((e) => e.p), kind)
  await pin.keyboard.press('ArrowLeft')
  await pin.keyboard.press('Shift+ArrowDown')
  assert.deepEqual(
    (await calls(pin, 'pin_option')).map((p) => [p.kind, p.ax, p.ay]),
    [
      ['nudge', -1, 0],
      ['nudge', 0, 10],
    ],
  )
  await pin.mouse.move(400, 330)
  await pin.mouse.wheel(0, 100)
  await pin.getByText('90%', { exact: true }).waitFor()
  await pin.keyboard.down('Alt')
  await pin.mouse.wheel(0, -100)
  await pin.getByText('91%', { exact: true }).waitFor()
  await pin.keyboard.up('Alt')
  await pin.keyboard.down('Shift')
  await pin.mouse.dblclick(380, 350)
  await pin.keyboard.up('Shift')
  assert.equal((await event(pin, 'pin_option')).p.value, 160)
  await pin.keyboard.press('r')
  assert.equal((await event(pin, 'pin_option')).p.value, 1001)
  await pin.mouse.click(320, 340, { button: 'middle' })
  assert.equal((await event(pin, 'pin_option')).p.value, 1100)
  await pin.keyboard.press('b')
  assert.deepEqual((await event(pin, 'manage_pin')).p, { id: 501, kind: 'hide' })
  await pin.keyboard.press('e')
  await pin.keyboard.press('b')
  await pin.keyboard.press('ArrowLeft')
  assert.equal((await calls(pin, 'pin_option')).length, 7)
  assert.equal((await calls(pin, 'manage_pin')).length, 1)
  await pin.keyboard.press('Escape')
  await pin.mouse.click(390, 200, { button: 'right' })
  assert.equal(await pin.locator('.toast').count(), 0)
  await shot(pin, 'pin-options')
  await button(pin, '鼠标穿透')
  await pin.waitForFunction(() => document.querySelector('.photo').style.opacity === '0.5')
  await pin.evaluate(() => window.emit('recover'))
  await pin.waitForFunction(() => document.querySelector('.photo').style.opacity === '1')
  assert.equal((await calls(pin, 'recognize')).length, 1)
  assert.equal((await calls(pin, 'dismiss')).length, 0)
  await pin.close()

  const card = await page('pin-502', 360, 160, {
    ...scene,
    id: 502,
    tiles: [],
    pin: true,
    card: '便签',
  })
  await event(card, 'present')
  await card.keyboard.press('e')
  await card.locator('textarea').fill('保留草稿')
  await card.keyboard.press('ArrowLeft')
  await card.keyboard.press('b')
  assert.equal(await card.locator('textarea').inputValue(), '保留草b稿')
  assert.equal((await calls(card, 'manage_pin')).length, 0)
  assert.equal((await calls(card, 'pin_option')).length, 0)
  await card.keyboard.press('Control+Enter')
  await card.keyboard.press('ArrowRight')
  assert.equal((await event(card, 'pin_option')).p.ax, 1)
  await card.keyboard.press('b')
  assert.deepEqual((await event(card, 'manage_pin')).p, { id: 502, kind: 'hide' })
  await card.close()
  console.log(
    'PASS pin and card keyboard / zoom steps / compact / middle click / pass opacity / preserve editing',
  )

  const home = await page('main', 910, 610)
  await home.evaluate(() => {
    window.data = {
      items: [
        { id: 501, width: 1100, height: 720, pass: true, hidden: false },
        { id: 502, width: 0, height: 0, hidden: true },
        { id: 503, width: 16384, height: 16384, hidden: true, pass: true },
      ],
      closed: 1,
    }
    window.pinList = () => structuredClone(window.data)
    window.emit('pins')
  })
  await button(home, '贴图')
  await home.getByText('3 张贴图 · 已隐藏 2 张').waitFor()
  await shot(home, 'pin-list')
  await button(home, '隐藏所有贴图')
  assert.equal((await event(home, 'action')).p.kind, 'toggle-pins')
  await home.locator('.pin-row').nth(1).getByText('显示', { exact: true }).click()
  assert.deepEqual((await event(home, 'manage_pin')).p, { id: 502, kind: 'show' })
  await home.locator('.pin-row').first().getByText('解除穿透', { exact: true }).click()
  assert.deepEqual((await event(home, 'manage_pin')).p, { id: 501, kind: 'locate' })
  await button(home, '设置')
  await button(home, '深色')
  await home.locator('.bind').last().click()
  await home.keyboard.press('Control+Alt+h')
  await home.locator('.bind').last().getByText('H', { exact: true }).waitFor()
  await home.locator('[title="清除隐藏或显示贴图快捷键"]').click()
  await home.getByText('未设置').waitFor()
  await home.setViewportSize({ width: 720, height: 520 })
  await button(home, '贴图')
  await home.evaluate(() => {
    Object.assign(window.data.items[0], { hidden: true, group: true })
    window.emit('pins')
  })
  await home.getByText('恢复刚隐藏的贴图').waitFor()
  assert.equal(
    await home
      .locator('.pin-row')
      .evaluateAll((rows) => rows.every((r) => r.scrollWidth <= r.clientWidth)),
    true,
  )
  await shot(home, 'pin-list-dark')
  await home.close()
  console.log(
    'PASS pin list visibility / focus / individual rescue / optional shortcut / narrow dark',
  )

  const displays = [
    { ...scene.bounds, w: 550 },
    { ...scene.bounds, x: 50, w: 550 },
  ]
  const screen = await page('shot', 1100, 720, {
    ...scene,
    id: 504,
    displays,
    tiles: displays.map((bounds) => ({ bounds, width: 550, height: 720 })),
  })
  await event(screen, 'present')
  await drag(screen, 128, 100, 921, 510)
  await screen.keyboard.press('d')
  await drag(screen, 220, 193, 390, 317)
  const phase = async () => (await calls(screen, 'refresh_shot')).map((p) => p.phase)
  await screen.keyboard.press('o')
  await screen.locator('.readline').first().waitFor()
  await screen.keyboard.press('Escape')
  await screen.evaluate(() => (window.refreshColor = '#1242a0'))
  await screen.keyboard.down('F5')
  await event(screen, 'refresh_shot')
  await screen.keyboard.down('F5')
  assert.deepEqual(await phase(), ['peek'])
  await screen.keyboard.press('Escape')
  await screen.keyboard.up('F5')
  await screen.locator('.editor:not(.busy)').waitFor()
  assert.deepEqual(await phase(), ['peek', 'cancel'])
  await screen.keyboard.press('F5')
  await screen.getByText('截图已刷新').waitFor()
  assert.deepEqual(await phase(), ['peek', 'cancel', 'peek', 'read', 'apply'])
  assert.equal(
    await screen
      .locator('.toolbar .tools:first-child button')
      .evaluateAll(
        (btns) =>
          new Set(btns.map((b) => Math.round(b.getBoundingClientRect().y + b.clientHeight / 2)))
            .size,
      ),
    1,
  )
  await shot(screen, 'refresh')
  await screen.keyboard.press('o')
  await screen.locator('.readline').first().waitFor()
  assert.equal((await calls(screen, 'recognize')).length, 2)
  await screen.keyboard.press('Escape')
  await screen.keyboard.press('Control+z')
  assert.equal(await screen.locator('.composite').count(), 0)
  await screen.keyboard.press('Control+Shift+z')
  await screen.locator('.composite').waitFor()
  await screen.evaluate(() => {
    window.refreshColor = '#a95523'
    window.failTile = 1
  })
  await button(screen, '刷新截图')
  await screen.getByText(/屏幕读取失败/).waitFor()
  await screen.locator('.editor:not(.busy)').waitFor()
  assert.deepEqual((await phase()).slice(-3), ['peek', 'read', 'cancel'])
  await screen.keyboard.press('Enter')
  const saved = await event(screen, 'publish')
  assert.equal(saved.meta.id, 504)
  assert.deepEqual(saved.meta.at, { x: -372, y: 0, w: 793, h: 410 })
  assert.deepEqual(
    await screen.evaluate(() => [
      window.check(10, 20),
      window.check(603, 10),
      window.check(160, 110),
    ]),
    [
      [18, 66, 160, 255],
      [18, 66, 160, 255],
      [21, 35, 62, 255],
    ],
  )
  await screen.close()
  console.log(
    'PASS F5 hold / cancel / refresh / invalidate OCR / undo / keep both tiles after a failed read',
  )

  // Leave one synthetic camera request outstanding through stage shutdown.
  const ink = await page('ink-505', 500, 320)
  await ink.waitForFunction(() => window.recCalls.some((e) => e.kind === 'ready'))
  await ink.evaluate(() => {
    const mock = window.recMock
    window.recMock = (cmd, args) => {
      if (cmd === 'recording_lens') {
        window.requests = (window.requests || 0) + 1
        return new Promise((resolve) => {
          window.finishLens = () => resolve(mock(cmd, args))
        })
      }
      return mock(cmd, args)
    }
  })
  await ink.waitForFunction(() => window.finishLens !== undefined)
  await ink.evaluate(() => window.emit('ink-stop', 504))
  assert.equal(await ink.locator('.rec-stage canvas').count(), 2)
  await ink.evaluate(() => window.emit('ink-stop', 505))
  await ink.waitForFunction(() => document.querySelectorAll('.rec-stage canvas').length === 1)
  assert.equal((await calls(ink, 'plugin:event|emit')).length, 0)
  await ink.evaluate(() => window.finishLens())
  await ink.waitForFunction(() =>
    window.events.some((e) => e.key === 'plugin:event|emit' && e.p.event === 'ink-idle-505'),
  )
  assert.deepEqual(
    await ink.evaluate(() => [window.requests, window.recCalls.some((c) => c.kind === 'lost')]),
    [1, false],
  )
  await ink.close()
  console.log('PASS stage shutdown waits for a pending camera frame and ignores an older token')
}
