const assert = require('node:assert/strict')

// Exercise the real UI and command order, without writing the system clipboard,
// opening a camera or touching personal drafts.
async function test({ page, scene, drag, event, button, shot, make, attach }) {
  const review = await make(401)
  await review.keyboard.press('g')
  await button(review, '录制')
  await button(review, '停止')
  const track = review.locator('.rec-track')
  await track.waitFor()
  const box = await track.boundingBox()
  const y = box.y + box.height / 2
  const range = () =>
    review.evaluate(() => [...document.querySelectorAll('.rec-trim')].map((el) => Number(el.value)))
  await drag(review, box.x, y, box.x + box.width * 0.4, y)
  const [anchor] = await range()
  assert.ok(Math.abs(anchor - 1200) < 5)
  await drag(review, box.x + box.width, y, box.x + (box.width * 0.7) / 3, y)
  assert.deepEqual(await range(), [anchor, anchor + 100])
  await drag(review, box.x + box.width * 0.4, y, box.x + box.width * 0.9, y)
  assert.deepEqual(await range(), [anchor, anchor + 100])
  await button(review, '保存')
  await review.getByText(/已保存/).waitFor()
  const edit = await review.evaluate(
    () => window.recCalls.find((c) => c.key === 'recording_export').edit,
  )
  assert.deepEqual([edit.start, edit.end], [anchor, anchor + 100])
  await review.close()

  const home = await page('main', 720, 520)
  await attach(home)
  const drafts = async (ids) =>
    home.evaluate((ids) => {
      window.drafts = ids.map((id, i) => ({
        id,
        created: 1700000000000 - i * 60000,
        bytes: 4000000,
        ms: 3000,
        usable: true,
      }))
      window.dispatchEvent(new Event('focus'))
    }, ids)
  await drafts(['a'])
  await button(home, '丢弃')
  await home.getByRole('button', { name: '确认删除' }).waitFor()
  await drafts(['b', 'a'])
  await home.getByText(/2 份录屏草稿/).waitFor()
  assert.equal(await home.getByText('确认删除').count(), 0)
  await button(home, '查看草稿')
  await home.locator('.rec-draft-row').nth(1).getByText('丢弃').click()
  await shot(home, 'drafts')
  await button(home, '确认删除')
  await home.waitForFunction(() => window.drafts.length === 1)
  assert.deepEqual(await home.evaluate(() => window.drafts.map((d) => d.id)), ['b'])
  await button(home, '恢复录制')
  await home.getByText('恢复的录制').waitFor()
  await home.keyboard.press('Escape')
  await button(home, '保留草稿')
  await home.getByText('恢复录制').waitFor()
  assert.equal(await home.evaluate(() => window.recCalls.find((c) => c.kind === 'open').id), 'b')
  await home.close()

  // Both pages share this native adapter. Release A's encoder after B completes.
  let ticket = 0,
    clipboard
  const issued = [],
    arrived = []
  const pin = async (id) => {
    const p = await page('pin-' + id, 740, 410, {
      ...scene,
      id,
      pin: true,
      restored: true,
      manual_ocr: true,
    })
    await event(p, 'present')
    await p.exposeFunction('reserveCopy', () => {
      issued.push(id)
      return ++ticket
    })
    await p.exposeFunction('finishCopy', (meta) => {
      arrived.push(meta.id)
      if (meta.ticket === ticket) clipboard = meta.id
    })
    return p
  }
  const a = await pin(410),
    b = await pin(411)
  await a.evaluate(() => {
    const orig = HTMLCanvasElement.prototype.toBlob
    HTMLCanvasElement.prototype.toBlob = function (cb, ...args) {
      orig.call(this, (blob) => (window.finishEncoding = () => cb(blob)), ...args)
    }
  })
  await a.keyboard.press('Control+c')
  await a.waitForFunction(() => !!window.finishEncoding)
  await b.keyboard.press('Control+c')
  await event(b, 'publish')
  assert.equal(clipboard, 411)
  await a.evaluate(() => window.finishEncoding())
  await event(a, 'publish')
  assert.deepEqual(issued, [410, 411])
  assert.deepEqual(arrived, [411, 410])
  assert.equal(clipboard, 411)
  await a.close()
  await b.close()

  for (const failures of [1, -1, 99, 100]) {
    const p = await make(420 + failures)
    await p.keyboard.press('g')
    await button(p, '录制')
    await p.evaluate((failures) => {
      const original = window.recMock
      window.n = 0
      window.remainingFailures = failures
      window.recMock = async (key, args) => {
        if (args.kind === 'status' && window.finishing) {
          window.n++
          if (window.remainingFailures === -1 && window.n === 1)
            return new Promise((resolve) => (window.lateStatus = resolve))
          if (window.remainingFailures-- > 0) throw '模拟短时失败'
        }
        const info = await original(key, args)
        if (args.kind === 'stop') {
          window.finishing = true
          return { ...info, phase: 'stopping' }
        }
        return info
      }
    }, failures)
    await button(p, '停止')
    if (failures > 1) {
      await p.setViewportSize({ width: 478, height: 56 })
      await p.getByText('重试').waitFor()
      await p.getByText('保留草稿并返回').waitFor()
      if (failures === 100) {
        await button(p, '保留草稿并返回')
        await p.waitForFunction(() => window.recCalls.at(-1).kind === 'keep')
        await p.locator('.rec-root').waitFor({ state: 'detached' })
        assert.equal(await p.evaluate(() => window.recCalls.some((c) => c.kind === 'close')), false)
        await p.close()
        continue
      }
      await shot(p, 'poll-retry')
      await p.evaluate(() => (window.remainingFailures = 0))
      await button(p, '重试')
      await p.setViewportSize({ width: 1100, height: 720 })
    }
    await p.locator('.rec-review').waitFor()
    assert.ok(await p.evaluate(() => window.n >= 2))
    if (failures === -1) {
      await p.evaluate(() => window.lateStatus({ phase: 'stopping', token: 71 }))
      await p.waitForTimeout(200)
      assert.ok(await p.locator('.rec-review').isVisible())
    }
    await p.close()
  }
  console.log(
    'PASS trim bounds / stable draft ID and refresh / concurrent pin copies / retry interrupted status',
  )
  const regions = [
    { x: -401, y: 33, w: 524, h: 280 },
    { x: -237, y: -36, w: 600, h: 340 },
  ]
  const snap = await page('shot', 1100, 720, { ...scene, id: 530, regions })
  await event(snap, 'present')
  await snap.keyboard.press('r')
  assert.equal(await snap.locator('.size').textContent(), '524 × 280')
  await snap.keyboard.press('r')
  assert.equal(await snap.locator('.size').textContent(), '600 × 340')
  await snap.keyboard.press('Shift+r')
  await shot(snap, 'region-reuse')
  await snap.keyboard.press('Enter')
  assert.deepEqual((await event(snap, 'publish')).meta.at, regions[0])
  await snap.close()
  const again = await page('shot', 1100, 720, { ...scene, id: 531, regions, repeat: true })
  await again.getByText('524 × 280').waitFor()
  await again.keyboard.press('ArrowRight')
  await again.keyboard.press('r')
  await drag(again, 180, 188, 432, 273)
  await again.keyboard.press('Control+t')
  const pinned = await event(again, 'publish')
  assert.equal(pinned.meta.at.x, regions[0].x + 1)
  assert.ok(JSON.stringify(pinned.meta.model).includes('"rect"'))
  await again.close()

  const tray = await make(532)
  const send = async (action) => tray.evaluate((k) => window.emit('record-control', k), action)
  await tray.keyboard.press('g')
  await tray.getByLabel('录制延迟').selectOption('2')
  await button(tray, '录制')
  await tray.getByText('2 秒后开始').waitFor()
  await send('record-pause')
  await tray.evaluate(() => (window.ready = true))
  await tray.getByText('00:01').waitFor()
  await tray.setViewportSize({ width: 478, height: 56 })
  await send('quit')
  await tray.getByRole('dialog').waitFor()
  await shot(tray, 'quit-recording')
  assert.equal(
    await tray.evaluate(() => document.querySelector('[role="dialog"]').scrollWidth <= innerWidth),
    true,
  )
  await button(tray, '取消')
  await tray.waitForFunction(() => window.recCalls.at(-1).kind === 'resume')
  await send('record-pause')
  await tray.getByText('已暂停').waitFor()
  await send('quit')
  await tray.keyboard.press('Escape')
  await tray.getByText('已暂停').waitFor()
  await send('quit')
  await button(tray, '保留草稿退出')
  await tray.waitForFunction(() => window.recCalls.at(-1).kind === 'keep-quit')
  assert.equal(await tray.evaluate(() => window.recCalls.some((c) => c.kind === 'close')), false)
  await tray.close()
  console.log(
    'PASS previous region cycling / precision nudge and rectangle tool / countdown and tray quit',
  )
}
module.exports = { test }
