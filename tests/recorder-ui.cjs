const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
function install() {
  let current,
    serial = 70
  window.recCalls = []
  window.recMock = async (key, p) => {
    if (p.kind !== 'status') window.recCalls.push({ key, ...p })
    if (key === 'recording_recover') {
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
      if (p.kind === 'resume') current.phase = 'recording'
      if (p.kind === 'stop') {
        current.phase = 'review'
        current.ms = 3000
      }
      if (p.kind === 'close') {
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
      return 'Pictures / Az-Screen / take.' + p.edit.format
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
      'crop=796:526:148:96,drawbox=x=48:y=206:w=650:h=57:t=3:color=red',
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
  console.log(
    'PASS recording / countdown / pause / global control / playback / trim / mix / cancel / retry / quick MP4 / retake / recover',
  )
}
module.exports = { install, test }
