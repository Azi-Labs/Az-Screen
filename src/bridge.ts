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
export type Code = Rect & { format: string; text: string; url: boolean }
export type TranslateResult = {
  items: string[]
  detected: string
  target: string
  provider: string
  mode: 'blocks' | 'vision'
}
// Reserve in click order, before PNG encoding, OCR, or video export can reorder two windows.
export const reserveCopy = () => invoke<number>('reserve_copy').catch(() => 0)
export async function output(
  scene: Scene,
  action: Action | 'record',
  at: Rect,
  canvas: HTMLCanvasElement,
  model?: PinModel,
  pending?: Promise<number>,
) {
  const ticket = action === 'copy' ? await (pending ?? reserveCopy()) : undefined
  return invoke<string>('publish', await packet(scene, action, at, canvas, model, ticket))
}
export function recognize(scene: Scene, at: Rect, canvas: HTMLCanvasElement, record = false) {
  return packet(scene, record ? 'record' : 'ocr', at, canvas).then((body) =>
    invoke<Line[]>('recognize', body),
  )
}
export function scanCodes(scene: Scene, at: Rect, canvas: HTMLCanvasElement) {
  return packet(scene, 'ocr', at, canvas).then((body) => invoke<Code[]>('scan_codes', body))
}
export function openLink(url: string) {
  return invoke<void>('open_link', { url })
}
export function translateTexts(
  id: number,
  texts: string[],
  provider?: string,
  target?: string,
) {
  return invoke<TranslateResult>('translate_texts', { id, texts, provider, target })
}
export function translateImage(
  scene: Scene,
  at: Rect,
  canvas: HTMLCanvasElement,
  target?: string,
) {
  return packet(scene, 'ocr', at, canvas, target ? ({ target } as unknown as PinModel) : undefined).then(
    (body) => invoke<TranslateResult>('translate_image', body),
  )
}
export const writeText = async (id: number, value: string, pending = reserveCopy(), at?: Rect) =>
  invoke('write_text', { id, value, ticket: await pending, at })
async function packet(
  scene: Scene,
  action: Action | 'record' | 'ocr',
  at: Rect,
  canvas: HTMLCanvasElement,
  model?: PinModel,
  ticket?: number,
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
      ticket,
      action,
      at: bounds,
      long: scene.long,
      model: model ? ('history' in model ? packPin(model) : model) : undefined,
    }),
  )
  const len = new ArrayBuffer(4)
  new DataView(len).setUint32(0, meta.length, true)
  const body = await new Blob([len, meta, await png(canvas)]).arrayBuffer()
  return new Uint8Array(body)
}
// Wheel and key repeats can arrive faster than a native resize. Keep each
// pin's operations in input order, even if one of them fails.
let pendingOption = Promise.resolve()
export function option(kind: string, value: number, ax = 0.5, ay = 0.5, rotated?: boolean) {
  const result = pendingOption.then(() =>
    invoke<void>('pin_option', { kind, value, ax, ay, ...(rotated !== undefined ? { rotated } : {}) }),
  )
  pendingOption = result.catch(() => {})
  return result
}
export function managePin(id: number, kind: 'hide' | 'show' | 'locate' | 'close') {
  return invoke<void>('manage_pin', { id, kind })
}
export function nudgePin(e: KeyboardEvent, tip: (error: unknown) => void) {
  const step = e.shiftKey ? 10 : 1
  const x = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0
  const y = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0
  void option('nudge', 0, x, y).catch(tip)
}
