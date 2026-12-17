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
export async function output(
  scene: Scene,
  action: Action,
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
    JSON.stringify({ id: scene.id, action, at: bounds, model: model ? packPin(model) : undefined }),
  )
  const len = new ArrayBuffer(4)
  new DataView(len).setUint32(0, meta.length, true)
  const body = await new Blob([len, meta, await png(canvas)]).arrayBuffer()
  return invoke<string>('publish', new Uint8Array(body))
}
export const option = (kind: string, value: number, ax = 0.5, ay = 0.5) =>
  invoke('pin_option', { kind, value, ax, ay })
