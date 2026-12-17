import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { invoke } from '@tauri-apps/api/core'
import { InkStage } from './Ink'
import { Home } from './Home'
import { Card } from './Card'
import { Editor } from './Editor'
import { describe, win } from './bridge'
import type { Raster } from './render'
import { readTile } from './frames'
import { unpackPin, type Scene, type Settings, type PinState } from './model'
import './editor.css'
type Loaded = { scene: Scene; rasters: Raster[]; prefs: Settings }
function Host() {
  const [data, show] = useState<Loaded>()
  useEffect(() => {
    let request = 0,
      loading = -1
    async function load() {
      const n = ++request
      const data = await invoke<(Omit<Scene, 'model'> & { model?: PinState }) | null>('scene')
      if (!data || n !== request || loading === data.id) return
      const scene: Scene = {
        ...data,
        model: data.model && !data.card ? unpackPin(data.model) : undefined,
        cardOpacity: data.model?.opacity,
      }
      loading = scene.id
      show(undefined)
      try {
        const prefs = await invoke<Settings>('settings')
        const rasters: Raster[] = []
        for (const [index, tile] of scene.tiles.entries()) {
          if (scene.pin) tile.bounds = { ...tile.bounds, x: 0, y: 0 }
          const frame = await readTile(scene, index)
          if (loading !== scene.id) return
          rasters.push(frame)
        }
        if (loading === scene.id) show({ scene, rasters, prefs })
      } catch (e) {
        if (loading === scene.id && describe(e) !== 'expired')
          void invoke('failed', { id: scene.id, message: describe(e) })
      }
    }
    const ready = win.listen('scene', load)
    void ready.then(load)
    return () => {
      loading = -1
      void ready.then((remove) => remove())
    }
  }, [])
  if (data?.scene.card != null) return <Card key={data.scene.id} scene={data.scene} />
  return data ? (
    <Editor
      key={data.scene.id}
      {...data}
      release={() => show((current) => (current?.scene.id === data.scene.id ? undefined : current))}
    />
  ) : null
}
document.addEventListener('contextmenu', (e) => e.preventDefault())
document.addEventListener('dragstart', (e) => e.preventDefault())
window.addEventListener('keydown', (e) => {
  if (
    e.key === 'F5' ||
    ((e.ctrlKey || e.metaKey) && ['r', '+', '-', '=', '0', 'p', 'f'].includes(e.key.toLowerCase()))
  )
    e.preventDefault()
})
createRoot(document.getElementById('root')!).render(
  win.label === 'main' ? <Home /> : win.label.startsWith('ink-') ? <InkStage /> : <Host />,
)
