const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
function install() {
  let current,
    serial = 70
  window.recCalls = []
  window.recMock = async (key, p) => {
    if (key === 'recording_lens') {
      if (window.dropCamera) throw '摄像头已断开'
      const c = document.createElement('canvas')
      c.width = 640
      c.height = 360
      const ctx = c.getContext('2d')
      const col = ctx.createLinearGradient(0, 0, 640, 360)
      col.addColorStop(0, p.index ? '#67d9d0' : '#7993ff')
      col.addColorStop(1, p.index ? '#174969' : '#172550')
      ctx.fillStyle = col
      ctx.fillRect(0, 0, 640, 360)
      ctx.beginPath()
      ctx.arc(320, 125, 69, 0, Math.PI * 2)
      ctx.fillStyle = '#f1f6ff'
      ctx.fill()
      ctx.beginPath()
      ctx.roundRect(172, 224, 296, 192, 96)
      ctx.fill()
      ctx.fillStyle = '#fed281'
      ctx.fillRect(18, 18, 31, 32)
      return ctx.getImageData(0, 0, c.width, c.height).data.buffer
    }
    if (p.kind !== 'status') window.recCalls.push({ key, ...p })
    if (key === 'recording_stage') {
      if (p.kind === 'load')
        return {
          lenses: window.__stageLenses ?? [
            {
              device: 0,
              x: 0.97,
              y: 0.95,
              size: 24,
              border: 3,
              round: true,
              color: '#ffffff',
              mirror: true,
              turn: 0,
            },
          ],
          brush: null,
        }
      return null
    }
    if (key === 'recording_key_access') return !window.keyDenied
    if (key === 'recording_devices') return ['内置摄像头', '演示相机']
    if (key === 'recording_camera') {
      if (window.busyCamera && p.device !== null) throw '摄像头占用中'
      return null
    }
    if (key === 'recording_hints')
      return [
        { at: 0, label: 'Ctrl + Shift + S', shortcut: true },
        { at: 1600, label: 'Tab', shortcut: false },
      ]
    if (key === 'recording_brush') return null
    if (key === 'recording_drafts')
      return (
        window.drafts ??
        (window.recover
          ? [{ id: 'legacy', ms: 3000, bytes: 150000, created: 1700000000000, usable: true }]
          : [])
      )
    if (key === 'recording_recover') {
      if (window.drafts) {
        const draft = window.drafts.find((d) => d.id === p.id)
        if (!draft) throw '录屏草稿已更新'
        if (p.kind === 'discard') {
          window.drafts = window.drafts.filter((d) => d.id !== p.id)
          return null
        }
        window.recover = { ms: draft.ms, options: { fps: 24, audio: [false, false], quick: false } }
      }
      if (!window.recover) return null
      if (p.kind === 'discard') {
        window.recover = false
        return null
      }
      current = { ...window.recover, token: ++serial, phase: 'review' }
      return { ...current }
    }
    if (key === 'recording_begin') {
      if (window.startFailure) throw '请检查麦克风权限'
      current = {
        phase: p.options.delay ? 'countdown' : 'recording',
        remaining: p.options.delay,
        token: ++serial,
        options: p.options,
        hints_enabled: !!p.options.keys,
        width: p.area.w,
        height: p.area.h,
        ms: 0,
        warning: '',
        progress: 0,
      }
      return { ...current }
    }
    if (!current || p.token !== current.token) throw 'expired'
    if (key === 'recording_op') {
      if (p.kind === 'status' && window.ready) {
        current.phase = 'recording'
        current.ms = 1500
        window.ready = false
      }
      if (p.kind === 'pause') current.phase = 'paused'
      if (p.kind === 'toggle-keys') current.hints_enabled = !current.hints_enabled
      if (p.kind === 'resume') current.phase = 'recording'
      if (p.kind === 'stop') {
        current.phase = 'review'
        current.ms = 3000
      }
      if (['close', 'keep', 'keep-quit', 'close-quit'].includes(p.kind)) {
        current = null
        window.recover = false
        return null
      }
      if (p.kind === 'cancel') {
        window.cancel?.()
        return { ...current }
      }
      return { ...current }
    }
    if (key === 'recording_export') {
      if (window.hang) {
        current.phase = 'exporting'
        current.progress = 42
        await new Promise((resolve) => (window.cancel = resolve))
        current.phase = 'review'
        window.hang = false
        throw '已取消导出'
      }
      if (window.failExport) {
        window.failExport = false
        throw '磁盘空间不足'
      }
      return {
        path: 'Pictures / Az-Screen / take.' + p.edit.format,
        message: p.mode === 'copy' ? '已复制文件' : '已保存',
      }
    }
  }
}
async function test({ page, scene, shot, drag, event, button, output }) {
  const run = (args) =>
    execFileSync(
      require('ffmpeg-static'),
      ['-nostdin', '-hide_banner', '-loglevel', 'error', '-y', ...args],
      { windowsHide: true },
    )
  const movie = output + '/playback.webm',
    audio = output + '/tone.wav'
  // Headless Chromium can lack the system AVC decoder. Exercise real HTML media
  // clocks with VP8 and WAV; Rust validates actual H.264/AAC data separately.
  const render = () =>
    run([
      '-loop',
      '1',
      '-framerate',
      '12',
      '-i',
      output + '/record-setup.png',
      '-vf',
      'crop=796:526:148:96',
      '-t',
      '3',
      '-c:v',
      'libvpx',
      '-pix_fmt',
      'yuv420p',
      movie,
    ])
  run(['-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo', '-t', '3', audio])
  const attach = async (p) => {
    p.setDefaultTimeout(7500)
    await p.route('**/azmedia.localhost/**', (route) => {
      const video = route.request().url().endsWith('.mp4')
      return route.fulfill({
        path: video ? movie : audio,
        contentType: video ? 'video/webm' : 'audio/wav',
      })
    })
  }
  const make = async (id) => {
    const p = await page('shot', 1100, 720, { ...scene, id })
    await attach(p)
    await drag(p, 147, 95, 947, 625)
    return p
  }
  const p = await make(50)
  await p.keyboard.press('g')
  await p.getByLabel('帧率').selectOption('30')
  await p.getByLabel('录制延迟').selectOption('2')
  await p.locator('[title="录制系统声音"]').click()
  await p.locator('[title="录制麦克风"]').click()
  await shot(p, 'record-setup')
  render()
  await button(p, '录制')
  await p.getByText('2 秒后开始').waitFor()
  const params = await p.evaluate(() => window.recCalls.find((c) => c.key === 'recording_begin'))
  assert.deepEqual(params.options, {
    fps: 30,
    delay: 2,
    quick: false,
    cursor: true,
    audio: [true, true],
  })
  assert.deepEqual(params.area, { x: -353, y: -5, w: 800, h: 530 })
  await p.setViewportSize({ width: 478, height: 56 })
  await p.evaluate(() => (window.ready = true))
  await p.getByText('00:01').waitFor()
  await shot(p, 'record-live')
  await p.keyboard.press('Space')
  await p.getByText('已暂停').waitFor()
  await p.evaluate(() => window.emit('record-control', 'record-pause'))
  await p.getByText('30 FPS').waitFor()
  await p.evaluate(() => window.emit('record-control', 'capture'))
  await p.setViewportSize({ width: 1100, height: 720 })
  await p.locator('.rec-review').waitFor()
  await p.waitForFunction(() => document.querySelector('.rec-picture video')?.readyState >= 2)
  await p.getByTitle('播放回放').click()
  await p.waitForFunction(() => document.querySelector('video').currentTime > 0.1)
  await p.locator('.rec-picture video').click()
  const set = (name, value) =>
    p.getByLabel(name).evaluate((e, value) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(
        e,
        String(value),
      )
      e.dispatchEvent(new Event('input', { bubbles: true }))
    }, value)
  await set('裁剪起点', 400)
  await set('裁剪终点', 2700)
  await set('系统音量', 55)
  await set('麦克风音量', 80)
  await p.getByLabel('播放与导出倍速').selectOption('1.5')
  await p.getByLabel('导出画质').selectOption('2')
  await shot(p, 'record-review')
  await p.evaluate(() => (window.failExport = true))
  await button(p, '保存')
  await p.getByText('磁盘空间不足').waitFor()
  const cmd = await p.evaluate(() => window.recCalls.find((c) => c.key === 'recording_export'))
  assert.deepEqual(cmd.edit, {
    format: 'mp4',
    quality: 2,
    start: 400,
    end: 2700,
    speed: 1.5,
    volume: [55, 80],
  })
  await button(p, 'GIF')
  await p.getByText('动图不含声音').waitFor()
  await p.evaluate(() => (window.hang = true))
  await p.keyboard.press('Control+s')
  await button(p, '取消导出')
  await p.getByText('已取消导出').waitFor()
  await button(p, 'WebP')
  await p.keyboard.press('Control+c')
  await p.getByText(/已复制文件/).waitFor()
  assert.equal(await p.evaluate(() => window.recCalls.at(-1).edit.format), 'webp')
  await p.keyboard.press('Escape')
  await event(p, 'dismiss')
  await p.close()

  const demo = await make(53)
  await demo.keyboard.press('g')
  const key = demo.getByTitle('显示按键', { exact: false })
  await demo.evaluate(() => (window.keyDenied = true))
  await key.click()
  await demo.getByText(/允许输入监控/).waitFor()
  assert.equal(await key.getAttribute('aria-pressed'), 'false')
  await demo.evaluate(() => (window.keyDenied = false))
  await key.click()
  await demo.getByTitle('摄像头叠加', { exact: true }).click()
  await demo.evaluate(() => (window.busyCamera = true))
  await button(demo, '启用摄像头')
  await demo.getByText('摄像头占用中').waitFor()
  await demo.evaluate(() => (window.busyCamera = false))
  await button(demo, '启用摄像头')
  const camera = demo.locator('.rec-lens').first()
  await camera.waitFor()
  await demo.waitForFunction(
    () =>
      document.querySelector('.rec-lens canvas').getContext('2d').getImageData(310, 120, 1, 1)
        .data[0] > 200,
  )
  const first = await camera.boundingBox()
  const a = first.x + first.width / 2,
    b = first.y + first.height / 2
  await drag(demo, a, b, a - 12, b - 243)
  assert.ok((await camera.boundingBox()).y < first.y - 200)
  await button(demo, '添加镜头')
  await demo.locator('.rec-lens').nth(1).waitFor()
  await button(demo, '矩形')
  await demo.getByTitle('顺时针旋转 90 度').click()
  await demo.getByTitle('镜像', { exact: true }).click()
  const second = await demo.locator('.rec-lens').nth(1).boundingBox()
  assert.ok(second.height > second.width)
  await shot(demo, 'camera-setup')
  await demo.keyboard.press('Escape')
  await demo.locator('.rec-camera-panel').waitFor({ state: 'detached' })
  await button(demo, '录制')
  await demo.getByTitle('实时标注  P').waitFor()
  const take = await demo.evaluate(() => window.recCalls.find((c) => c.key === 'recording_begin'))
  assert.equal(take.lenses.length, 2)
  assert.equal(take.lenses[1].turn, 1)
  assert.equal(take.lenses[1].mirror, false)
  assert.equal(take.options.keys, true)
  await demo.setViewportSize({ width: 556, height: 56 })
  await shot(demo, 'demo-live')
  await demo.getByTitle('重新录制', { exact: true }).click()
  await button(demo, '重新录制')
  await demo.waitForFunction(
    () => window.recCalls.filter((c) => c.key === 'recording_begin').length === 2,
  )
  const retake = await demo.evaluate(() =>
    window.recCalls.filter((c) => c.key === 'recording_begin').at(-1),
  )
  assert.deepEqual(retake, take)
  const reopened = await demo.evaluate(() =>
    window.recCalls
      .filter((c) => c.key === 'recording_camera' && c.device !== null)
      .slice(-2)
      .map((c) => c.device),
  )
  assert.deepEqual(reopened, [0, 1])
  await demo.getByTitle('按键显示', { exact: true }).click()
  await demo.waitForSelector('[title="按键显示"][aria-pressed=false]')
  await demo.getByTitle('实时标注  P').click()
  await demo.getByTitle('箭头', { exact: true }).click()
  await demo.getByTitle('切换颜色').click()
  await demo.getByTitle('切换粗细').click()
  await demo.keyboard.press('Control+z')
  await demo.getByTitle('清空标注').click()
  const commands = await demo.evaluate(() =>
    window.recCalls.filter((c) => c.key === 'recording_brush'),
  )
  assert.deepEqual(
    commands.map((c) => c.action),
    ['set', 'set', 'set', 'set', 'undo', 'clear'],
  )
  assert.equal(commands.at(-1).brush.tool, 'arrow')
  await shot(demo, 'ink-toolbar')
  assert.ok(
    await demo.evaluate(() => document.querySelector('.rec-live').scrollWidth <= innerWidth),
  )
  await demo.keyboard.press('Escape')
  await demo.getByTitle('实时标注  P').waitFor()
  await demo.keyboard.press('p')
  await demo.locator('.rec-ink-tools').waitFor()
  await demo.evaluate(() => window.emit('ink-leave', 72))
  await button(demo, '停止')
  await demo.setViewportSize({ width: 1100, height: 720 })
  await demo.getByText('Ctrl + Shift + S', { exact: true }).waitFor()
  await button(demo, '按键样式')
  await button(demo, '浅色')
  await button(demo, '顶部')
  await demo.waitForFunction(() => document.querySelector('video').readyState >= 2)
  await demo.getByLabel('按键大小').press('End')
  assert.ok(
    await demo.locator('.rec-caption kbd').evaluate((e) => {
      const text = parseFloat(getComputedStyle(e).fontSize)
      return text > 30 && e.getBoundingClientRect().height > text * 1.3
    }),
  )
  await shot(demo, 'key-review')
  await demo.getByLabel('组合键', { exact: true }).uncheck()
  await demo.locator('.rec-caption').waitFor({ state: 'detached' })
  await demo.getByLabel('功能与导航键').uncheck()
  await button(demo, '按键样式')
  await button(demo, '保存')
  const style = await demo.evaluate(
    () => window.recCalls.find((c) => c.key === 'recording_export').edit.hints,
  )
  assert.deepEqual(
    [style.shortcuts, style.navigation, style.light, style.top],
    [false, false, true, true],
  )
  await demo.close()
  const retry = await make(54)
  await retry.keyboard.press('g')
  await retry.getByTitle('摄像头叠加', { exact: true }).click()
  await button(retry, '启用摄像头')
  await retry.locator('.rec-lens').waitFor()
  await button(retry, '录制')
  await retry.getByTitle('重新录制', { exact: true }).click()
  await retry.evaluate(() => (window.busyCamera = true))
  await button(retry, '重新录制')
  await retry.getByText('摄像头占用中').waitFor()
  assert.equal(await retry.locator('.rec-lens').count(), 0)
  await retry.evaluate(() => (window.busyCamera = false))
  await button(retry, '启用摄像头')
  await retry.locator('.rec-lens').waitFor()
  await retry.getByTitle('关闭全部摄像头').click()
  await retry.locator('.rec-lens').waitFor({ state: 'detached' })
  await retry.keyboard.press('Escape')
  await retry.keyboard.press('Escape')
  await retry.locator('.rec-setup').waitFor({ state: 'detached' })
  await retry.close()

  // A separate transparent webview receives the same tool command payloads.
  const surface = await page('ink-71', 800, 530)
  await surface.waitForFunction(() => window.recCalls.some((c) => c.kind === 'ready'))
  await attach(surface)
  await surface.evaluate(() => {
    const image = document.createElement('video')
    image.src = 'http://azmedia.localhost/71/preview.mp4'
    image.style = 'position:fixed;inset:0;width:100%;height:100%;object-fit:fill;z-index:-1'
    image.muted = true
    document.body.prepend(image)
  })
  await surface.waitForFunction(() => document.querySelector('video').readyState >= 2)
  const send = (tool, action = 'set', color = '#ff415c') =>
    surface.evaluate(
      ({ tool, action, color }) =>
        window.emit('ink-command', {
          brush: tool ? { tool, color, size: 4 } : null,
          action,
        }),
      { tool, action, color },
    )
  await send('rect')
  await surface.locator('[data-writing=true]').waitFor()
  await drag(surface, 41, 207, 649, 259)
  await send('arrow')
  await drag(surface, 596, 122, 434, 213)
  await send('number')
  await surface.mouse.click(379, 117)
  await send('highlighter', 'set', '#ffce39')
  await drag(surface, 72, 310, 198, 310)
  await send('pen', 'set', '#3157ce')
  await drag(surface, 65, 400, 270, 385)
  const visible = async (present) =>
    surface.waitForFunction((exists) => {
      const ctx = document.querySelector('.rec-stage>canvas').getContext('2d')
      return ctx.getImageData(41, 235, 1, 1).data[3] > 0 === exists
    }, present)
  await visible(true)
  await surface.waitForFunction(() => {
    const ctx = document.querySelector('.rec-stage>canvas').getContext('2d')
    const pixel = (x, y) => ctx.getImageData(x, y, 1, 1).data
    return (
      pixel(370, 117)[0] > 220 &&
      pixel(370, 117)[3] > 200 &&
      pixel(461, 198)[0] > 220 &&
      pixel(114, 310)[3] > 50 &&
      pixel(114, 310)[3] < 130 &&
      pixel(128, 395)[2] > 170
    )
  })
  await shot(surface, 'ink-stage')
  await send('eraser')
  await surface.mouse.click(41, 235)
  await visible(false)
  await surface.keyboard.press('Control+z')
  await visible(true)
  await send('pen', 'clear')
  await visible(false)
  await send('pen', 'undo')
  await visible(true)
  await surface.mouse.click(15, 40, { button: 'right' })
  await surface.locator('[data-writing=false]').waitFor()
  await surface.waitForFunction(() => window.recCalls.some((c) => c.kind === 'leave'))
  await surface.evaluate(() => (window.dropCamera = true))
  await surface.waitForFunction(() => window.recCalls.some((c) => c.kind === 'lost'))
  await surface.close()
  console.log(
    'PASS camera preview / two devices / drag and rotate / keys and filtering / stage drawing, erase, undo, pass-through and disconnect',
  )
  const fast = await make(51)
  await button(fast, '录制屏幕')
  await fast.getByLabel('录制模式').selectOption('1')
  await fast.keyboard.press('Enter')
  await button(fast, '停止')
  await event(fast, 'dismiss')
  const quick = await fast.evaluate(() => window.recCalls.find((c) => c.key === 'recording_export'))
  assert.deepEqual([quick.mode, quick.edit.format, quick.edit.quality], ['quick', 'mp4', 2])
  await fast.close()

  const restart = await make(52)
  await restart.keyboard.press('g')
  await restart.evaluate(() => (window.startFailure = true))
  await restart.keyboard.press('Enter')
  await restart.getByText('请检查麦克风权限').waitFor()
  await restart.evaluate(() => (window.startFailure = false))
  await restart.keyboard.press('Enter')
  await restart.locator('[title="重新录制"]').click()
  await button(restart, '重新录制')
  await restart.waitForFunction(
    () => window.recCalls.filter((c) => c.key === 'recording_begin').length === 3,
  )
  await button(restart, '停止')
  await restart.keyboard.press('Escape')
  await button(restart, '取消')
  await restart.keyboard.press('Escape')
  await button(restart, '放弃')
  await restart.locator('.rec-root').waitFor({ state: 'detached' })
  await restart.keyboard.press('Control+t')
  assert.equal((await event(restart, 'publish')).meta.action, 'pin')
  await restart.close()

  const home = await page('main', 720, 520)
  await attach(home)
  await home.evaluate(() => {
    window.recover = { ms: 3000, options: { fps: 24, audio: [false, false], quick: false } }
    window.dispatchEvent(new Event('focus'))
  })
  await button(home, '恢复录制')
  await home.getByText('恢复的录制').waitFor()
  await home.waitForFunction(() => document.querySelector('video')?.readyState >= 2)
  await shot(home, 'record-recover')

  await home.keyboard.press('Escape')
  await button(home, '放弃')
  await home.locator('.rec-root').waitFor({ state: 'detached' })
  await home.close()
  await require('./stability-ui.cjs').test({ page, scene, drag, button, event, shot, make, attach })
  console.log(
    'PASS recording / countdown / pause / global control / playback / trim / mix / cancel / retry / quick MP4 / retake / recover',
  )
}
module.exports = { install, test }
