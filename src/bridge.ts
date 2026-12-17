import { invoke } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { useEffect, useRef } from 'react'
import { packPin, type Scene, type Rect, type PinModel } from './model'
import { png } from './render'
export const win = getCurrentWindow()
export const mac = /mac/i.test(navigator.platform)
export const command = mac ? '⌘' : 'Ctrl'
export function useEvent<T>(name: string, callback: (payload: T) => void) {
  const f = useRef(callback)
  f.current = callback
  useEffect(() => {
    let disposed = false
    const ready = win.listen<T>(name, (e) => {
      if (!disposed) f.current(e.payload)
    })
    return () => {
      disposed = true
      void ready.then((remove) => remove())
    }
  }, [name])
}
export function describe(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}
export type Action = 'copy' | 'save' | 'quick' | 'pin'
export type Line = Rect & { text: string; confidence?: number }
export function output(
  scene: Scene,
  action: Action | 'record',
  at: Rect,
  canvas: HTMLCanvasElement,
  model?: PinModel,
) {
  return packet(scene, action, at, canvas, model).then((body) => invoke<string>('publish', body))
}
export function recognize(scene: Scene, at: Rect, canvas: HTMLCanvasElement, record = false) {
  return packet(scene, record ? 'record' : 'ocr', at, canvas).then((body) =>
    invoke<Line[]>('recognize', body),
  )
}
export const writeText = (id: number, value: string) => invoke('write_text', { id, value })
async function packet(
  scene: Scene,
  action: Action | 'record' | 'ocr',
  at: Rect,
  canvas: HTMLCanvasElement,
  model?: PinModel,
) {
  const bounds = {
    x: Math.round(at.x),
    y: Math.round(at.y),
    w: Math.max(1, Math.round(at.w)),
    h: Math.max(1, Math.round(at.h)),
  }
  const meta = new TextEncoder().encode(
    JSON.stringify({
      id: scene.id,
      action,
      at: bounds,
      long: scene.long,
      model: model ? packPin(model) : undefined,
    }),
  )
  const len = new ArrayBuffer(4)
  new DataView(len).setUint32(0, meta.length, true)
  const body = await new Blob([len, meta, await png(canvas)]).arrayBuffer()
  return new Uint8Array(body)
}
export const option = (kind: string, value: number, ax = 0.5, ay = 0.5) =>
  invoke('pin_option', { kind, value, ax, ay })
