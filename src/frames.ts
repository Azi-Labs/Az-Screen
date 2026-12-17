import { invoke } from '@tauri-apps/api/core'
import { raster, type Raster } from './render'
import type { Scene } from './model'
type SharedEvent = Event & {
  additionalData?: { id: number; index: number }
  getBuffer(): ArrayBuffer
}
type Webview = EventTarget & { releaseBuffer(bytes: ArrayBuffer): void }
const webview = (window as Window & { chrome?: { webview?: Webview } }).chrome?.webview
export async function readTile(scene: Scene, index: number) {
  const args = { id: scene.id, index },
    tile = scene.tiles[index]
  if (webview && typeof webview.releaseBuffer === 'function') {
    let timer: number | undefined
    let finish: (result: Raster | undefined) => void
    const pending = new Promise<Raster | undefined>((resolve) => {
      finish = resolve
    })
    const consume = (ev: Event) => {
      const event = ev as SharedEvent
      if (event.additionalData?.id !== args.id || event.additionalData.index !== index) return
      const bytes = event.getBuffer()
      try {
        finish(raster(tile, bytes))
      } catch {
        finish(undefined)
      } finally {
        webview.releaseBuffer(bytes)
      }
    }
    webview.addEventListener('sharedbufferreceived', consume)
    try {
      if (await invoke<boolean>('shared_frame', args)) {
        timer = window.setTimeout(() => finish(undefined), 1200)
        const result = await pending
        if (result) return result
      }
    } finally {
      webview.removeEventListener('sharedbufferreceived', consume)
      clearTimeout(timer)
    }
  }
  return raster(tile, await invoke<ArrayBuffer>('frame', args))
}
