const assert = require('node:assert/strict')

// Only the desktop adapter is simulated. The editor, pixel transport, OCR
// segmentation, command routing and output stripe renderer are the app code.
function install() {
  let progress,
    token = 0
  window.scrollMock = async (key, p) => {
    const calls = (window.scrollCalls ??= [])
    if (key !== 'scroll_write') calls.push({ key, p })
    if (key === 'scroll_start') {
      const size = window.fakeSize ?? [p.area.w, p.area.h]
      progress = {
        token: ++token,
        w: size[0],
        h: size[1],
        viewport: p.area.h,
        pos: 0,
        revision: 1,
        horizontal: false,
        undo: false,
        auto: false,
        paused: false,
        matched: true,
        hint: '',
        docked: false,
      }
      return { ...progress }
    }
    if (key === 'scroll_op') {
      if (p.token !== progress.token) throw 'expired'
      if (p.kind === 'cancel') return null
      if (p.kind === 'finish') {
        if (window.loseLast) {
          window.loseLast = false
          progress.paused = true
          progress.matched = false
          progress.hint = '完成已拼接部分'
          return { ...progress }
        }
        progress.finished = true
        progress[progress.horizontal ? 'w' : 'h'] -= p.edges[0] + p.edges[1]
      }
      if (p.kind === 'pause') progress.paused = !progress.paused
      if (p.kind === 'auto') progress.auto = !progress.auto
      if (p.kind === 'sample' && window.nextFrame) {
        Object.assign(progress, window.nextFrame)
        progress.revision++
        window.nextFrame = null
      }
      if (p.kind === 'undo') {
        progress.paused = true
        progress.h = progress.viewport
        progress.pos = 0
        progress.undo = false
      }
      if (p.kind === 'start' || p.kind === 'end') progress.revision++
      if (p.kind === 'horizontal' || p.kind === 'vertical') {
        progress.horizontal = p.kind === 'horizontal'
        progress.viewport = progress.horizontal ? progress.w : progress.h
        progress.revision++
      }
      return { ...progress }
    }
    if (key === 'scroll_preview' || key === 'scroll_pixels') {
      const r = p.rect ?? { x: 0, y: 0, w: progress.w, h: progress.h }
      const canvas = document.createElement('canvas')
      const k = key === 'scroll_preview' ? Math.min(1, 860 / r.h, 300 / r.w) : 1
      canvas.width = Math.max(1, Math.round(k * r.w))
      canvas.height = Math.max(1, Math.round(k * r.h))
      const ctx = canvas.getContext('2d')
      ctx.scale(k, k)
      ctx.translate(-r.x, -r.y)
      ctx.fillStyle = '#fff'
      ctx.fillRect(r.x, r.y, r.w, r.h)
      ctx.fillStyle = '#172a54'
      ctx.font = 'bold 26px sans-serif'
      ctx.fillText('工作量统计', 50, 60)
      for (let i = Math.max(0, Math.floor(r.y / 61) - 2); i < Math.ceil((r.y + r.h) / 61); i++) {
        const y = 100 + i * 61
        ctx.fillStyle = i % 2 ? '#f1f5fe' : '#fbfcff'
        ctx.fillRect(40, y - 25, 605, 60)
        ctx.fillStyle = '#24396a'
        ctx.font = '17px sans-serif'
        ctx.fillText('项目 ' + (i + 1), 56, y + 10)
        ctx.fillStyle = '#748afb'
        ctx.fillRect(200, y, 120 + ((i * 71) % 270), 14)
      }
      if (progress.h === 50000) {
        for (let y = 120; y < 435; y++) {
          ctx.fillStyle = y % 2 ? '#114477' : '#ffdd88'
          ctx.fillRect(205, y, 206, 1)
        }
      }
      if (key === 'scroll_preview')
        return (await new Promise((resolve) => canvas.toBlob(resolve))).arrayBuffer()
      return ctx.getImageData(0, 0, r.w, r.h).data.buffer
    }
    if (key === 'scroll_save') {
      if (p.kind === 'quick' || p.kind === 'save') {
        window.nextY = 0
        window.red = []
        window.filters = []
        return 'ready'
      }
      if (p.kind === 'finish' && window.nextY !== progress.h) throw Error('missing rows')
      return 'saved'
    }
    if (key === 'scroll_write') {
      const dv = new DataView(p.buffer, p.byteOffset, p.byteLength)
      const y = Number(dv.getBigUint64(16, true))
      if (y !== window.nextY || Number(dv.getBigUint64(8, true)) !== token)
        throw Error('stripe order')
      const rows = (p.byteLength - 24) / (progress.w * 4)
      if (rows && y < 512) {
        const rendered = (window.rendered ??= document.createElement('canvas'))
        if (y === 0) {
          rendered.width = progress.w
          rendered.height = 512
        }
        const pixels = new Uint8ClampedArray(p.buffer, p.byteOffset + 24, p.byteLength - 24)
        rendered.getContext('2d').putImageData(new ImageData(pixels, progress.w, rows), 0, y)
      }
      for (const gy of [254, 255, 256, 257]) {
        if (y <= gy && gy < y + rows) {
          const at = 24 + ((gy - y) * progress.w + 125) * 4
          window.red.push([...p.slice(at, at + 4)])
          const x = 24 + ((gy - y) * progress.w + 240) * 4
          window.filters.push([...p.slice(x, x + 4)])
        }
      }
      window.nextY += rows || Math.min(256, progress.h - y)
    }
  }
}
async function article(p, output) {
  const images = await p.evaluate(() => {
    const draw = (offset, height) => {
      const canvas = document.createElement('canvas')
      canvas.width = 1200
      canvas.height = height
      const ctx = canvas.getContext('2d')
      ctx.fillStyle = '#fff'
      ctx.fillRect(0, 0, 1200, height)
      ctx.fillStyle = '#f5f7fb'
      ctx.fillRect(0, 0, 82, height)
      const sentences = [
        '滚动选区中的文字与插图，留意固定标题会遮住多少内容。',
        'The next paragraph includes a unique reference and an amount.',
        '快速查阅每一行记录，确认图片分段边缘没有遗漏。',
        'Changes to the scroll position keep the selected area intact.',
      ]
      for (let i = 0; i < 64; i++) {
        const y = 93 + i * 35 - offset
        ctx.fillStyle = '#22315a'
        ctx.font = '18px sans-serif'
        ctx.fillText(
          String(i + 1).padStart(3, '0') +
            '   ' +
            sentences[(i * i + 3 * i + (i >> 1)) % 4] +
            '    ' +
            ((18623171 * (i + 9)) % 8936651),
          114,
          y,
        )
        ctx.fillStyle = '#326cde'
        ctx.fillRect(901, y - 12, 37 + ((i * 125) % 196), 12)
      }
      ctx.fillStyle = '#243254'
      ctx.fillRect(0, 0, 1200, 64)
      ctx.fillStyle = '#fff'
      ctx.font = 'bold 21px sans-serif'
      ctx.fillText('Az-Screen  /  工作记录', 36, 39)
      ctx.fillStyle = '#d6e1f6'
      ctx.fillRect(0, height - 32, 1200, 32)
      return canvas.toDataURL().split(',')[1]
    }
    return [...[0, 108, 356, 564, 916].map((offset) => draw(offset, 800)), draw(0, 1716)]
  })
  images.forEach((data, i) =>
    require('node:fs').writeFileSync(output + '/scroll-' + i + '.png', Buffer.from(data, 'base64')),
  )
}
async function test({ page, scene, shot, drag, event, button, active, output }) {
  const make = (id) => page('shot', 1100, 720, { ...scene, id })
  const begin = async (p) => {
    await drag(p, 143, 94, 863, 606)
    await p.keyboard.press('l')
    await p.locator('.strip-image img').waitFor()
  }
  const p = await make(39)
  await article(p, output)
  await begin(p)
  assert.deepEqual(await p.evaluate(() => window.scrollCalls[0].p.area), {
    x: -357,
    y: -6,
    w: 720,
    h: 512,
  })
  await p.evaluate(() => (window.nextFrame = { h: 1556, pos: 1044, undo: true }))
  await p.getByText('720 × 1556').waitFor()
  await p.locator('.strip-image img').evaluate((img) => img.decode())
  await shot(p, 'scroll')
  await p.keyboard.press('a')
  await p.locator('.scroll-tools button[aria-pressed=true]').waitFor()
  await p.keyboard.press('a')
  await p.keyboard.press('l')
  await p.locator('[title="继续  L"]').waitFor()
  await p.keyboard.press('j')
  await p.waitForFunction(() => window.scrollCalls.some((c) => c.p.kind === 'start'))
  await p.keyboard.press('k')
  await p.waitForFunction(() => window.scrollCalls.some((c) => c.p.kind === 'end'))
  await p.keyboard.press('e')
  await p.locator('.document-bar').waitFor()
  await p.keyboard.press('a')
  await drag(p, 334, 142, 605, 276)
  await shot(p, 'long-editor')
  await p.keyboard.press('v')
  await drag(p, 441, 565, 441, 256)
  const top = await p
    .locator('[data-long=true] .composite')
    .evaluate((c) => c.getBoundingClientRect().top)
  assert(top < -200)
  await p.evaluate(() =>
    window.dispatchEvent(
      new WheelEvent('wheel', { ctrlKey: true, clientX: 510, clientY: 250, deltaY: -120 }),
    ),
  )
  await p.getByText(/112%/).waitFor()
  await p.keyboard.press('Control+t')
  const pinned = await event(p, 'publish')
  assert.equal(pinned.meta.action, 'pin')
  assert.deepEqual([pinned.w, pinned.h], [720, 1556])
  assert.equal(active(pinned.meta.model)[0].kind, 'arrow')
  await p.close()

  const back = await make(40)
  await drag(back, 155, 90, 840, 560)
  await back.keyboard.press('r')
  await drag(back, 221, 133, 427, 292)
  await button(back, '长截图')
  await button(back, '开始长截图')
  await back.locator('.strip-image img').waitFor()
  await back.locator('[title="切换为横向"]').click()
  await back.locator('[title="切换为纵向"]').waitFor()
  await back.evaluate(() => (window.nextFrame = { w: 1320, pos: 635, undo: true }))
  await back.getByText('1320 × 470').waitFor()
  await back.keyboard.press('Control+z')
  await back.waitForFunction(() => window.scrollCalls.some((c) => c.p.kind === 'undo'))
  await back.keyboard.press('Escape')
  await back.locator('.scroll-panel').waitFor({ state: 'detached' })
  await back.keyboard.press('Control+t')
  assert.equal(active((await event(back, 'publish')).meta.model)[0].kind, 'rect')
  await back.close()

  const wide = await make(43)
  await drag(wide, 30, 90, 1070, 555)
  await wide.keyboard.press('l')
  await wide.locator('.scroll-panel[data-wide=true] img').waitFor()
  await wide.locator('[title="切换为横向"]').click()
  await wide.locator('[title="切换为纵向"]').waitFor()
  await wide.evaluate(() => (window.nextFrame = { w: 1860, pos: 820, undo: true }))
  await wide.getByText('1860 × 465').waitFor()
  await shot(wide, 'scroll-wide')
  await wide.locator('[title="裁剪"]').click()
  await wide.getByLabel('裁去左部像素').fill('64')
  await wide.getByLabel('裁去右部像素').fill('32')
  await wide.getByText('1764 × 465').waitFor()
  await wide.keyboard.press('Enter')
  await wide.evaluate(() => (window.loseLast = true))
  await wide.keyboard.press('Control+c')
  await wide.getByText('完成已拼接部分').waitFor()
  assert.equal(await wide.locator('.document-bar').count(), 0)
  await wide.keyboard.press('Control+c')
  const copied = await event(wide, 'publish')
  assert.deepEqual([copied.w, copied.h], [1764, 465])
  await wide.close()

  const ocr = await make(41)
  await ocr.evaluate(() => {
    window.fakeSize = [720, 6210]
    window.ocrPositions = [55, 1500, 2992, 3010, 5788, 6010, 6185]
  })
  await begin(ocr)
  await ocr.keyboard.press('Shift+c')
  const text = await event(ocr, 'write_text')
  assert.deepEqual(
    text.p.value.split('\n'),
    [55, 1500, 2992, 3010, 5788, 6010, 6185].map((n) => 'row ' + n),
  )
  assert.equal(
    await ocr.evaluate(() => window.events.filter((e) => e.key === 'recognize').length),
    3,
  )
  await ocr.close()

  const huge = await make(42)
  huge.setDefaultTimeout(18000)
  await huge.evaluate(() => (window.fakeSize = [1440, 50000]))
  await begin(huge)
  await huge.keyboard.press('e')
  await huge.locator('.document-bar').waitFor()
  await huge.keyboard.press('Control+c')
  await huge.getByText('保存整图').waitFor()
  await button(huge, '取消')
  await huge.locator('[title="下一段"]').click()
  await huge.getByText(/第 2 /).waitFor()
  await huge.locator('[title="上一段"]').click()
  await huge.getByText(/第 1 /).waitFor()
  await huge.keyboard.press('p')
  const pt = (x, y) => [24 + (x * 1052) / 1440, 54 + (y * 1052) / 1440]
  await drag(huge, ...pt(125, 180), ...pt(125, 370))
  await huge.keyboard.press('m')
  await drag(huge, ...pt(210, 185), ...pt(400, 380))
  const expected = await huge
    .locator('[data-long=true] .composite')
    .evaluate((c) =>
      [254, 255, 256, 257].map((y) => [...c.getContext('2d').getImageData(240, y, 1, 1).data]),
    )
  assert(expected.every((p) => p[0] > 17 && p[0] < 255))
  const reference = await huge.locator('[data-long=true] .composite').evaluate((c) => {
    const preview = document.createElement('canvas')
    preview.width = c.width
    preview.height = 512
    preview.getContext('2d').drawImage(c, 0, 0)
    return preview.toDataURL().split(',')[1]
  })
  await huge.keyboard.press('Control+Shift+s')
  await event(huge, 'dismiss')
  const receipt = await huge.evaluate(() => [window.nextY, window.red, window.filters])
  assert.equal(receipt[0], 50000)
  assert.equal(receipt[1].length, 4)
  assert(receipt[1].every((p) => p[0] === 255 && p[1] === 69 && p[2] === 78))
  assert.deepEqual(receipt[2], expected)
  const rendered = await huge.evaluate(() => window.rendered.toDataURL().split(',')[1])
  for (const [name, data] of Object.entries({ reference, rendered })) {
    require('node:fs').writeFileSync(
      output + '/stripe-' + name + '.png',
      Buffer.from(data, 'base64'),
    )
  }
  await huge.close()
  console.log(
    'PASS long capture / auto / crop / edit / return draft / horizontal / OCR bands / 1440x50000 marked stripes',
  )
}
module.exports = { install, test }
