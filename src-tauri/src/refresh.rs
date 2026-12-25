//! F5 keeps the current editor and its undo stack. Stage all monitors under
//! a distinct frame ID so late shared buffers cannot corrupt a later refresh.
use super::{is_shot, platform, Scene, SeqCst, Status, View};
use std::{sync::Arc, thread, time::Duration};
use tauri::{AppHandle, Manager};

pub(super) struct Preview {
    owner: u64,
    sample: Option<Scene>,
}
impl Preview {
    fn stage(&mut self, current: &Scene, sample: Scene) -> Result<Scene, String> {
        if current.id != self.owner {
            return Err("expired".into());
        }
        if !current.same_layout(&sample) {
            return Err("屏幕布局或缩放已变化，已保留原图，请重新截图".into());
        }
        self.sample = Some(sample.clone());
        Ok(sample)
    }

    fn apply(self, current: &mut Scene) -> Result<(), String> {
        if current.id != self.owner {
            return Err("expired".into());
        }
        let mut sample = self.sample.ok_or("缺少刷新画面")?;
        sample.id = self.owner;
        sample.regions = std::mem::take(&mut current.regions);
        *current = sample;
        Ok(())
    }
}

pub(super) fn pixels(st: &Status, w: &View, id: u64, index: usize) -> Result<Arc<Vec<u8>>, String> {
    if is_shot(w.label()) && id != st.active.load(SeqCst) {
        return st
            .preview
            .lock()
            .unwrap()
            .as_ref()
            .filter(|p| p.owner == st.active.load(SeqCst))
            .and_then(|p| p.sample.as_ref())
            .filter(|s| s.id == id)
            .and_then(|s| s.tiles.get(index))
            .map(|t| t.rgba.clone())
            .ok_or_else(|| "expired".into());
    }
    st.check(w, id)?;
    st.scenes
        .lock()
        .unwrap()
        .get(w.label())
        .filter(|s| s.id == id)
        .and_then(|s| s.tiles.get(index))
        .map(|t| t.rgba.clone())
        .ok_or_else(|| "expired".into())
}

// Caller owns capture_lock. Always restore the reusable native window even
// if the front-end was interrupted while reading the last monitor.
pub(super) fn reset(st: &Status, w: &View) -> Result<(), String> {
    if st.preview.lock().unwrap().is_some() {
        platform::peek(w, false)?;
        *st.preview.lock().unwrap() = None;
    }
    Ok(())
}

#[tauri::command]
pub async fn refresh_shot(
    window: View,
    app: AppHandle,
    id: u64,
    phase: String,
) -> Result<Option<Scene>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let st = app.state::<Status>();
        let _guard = st.capture_lock.lock().unwrap();
        let label = window.label().to_owned();
        if !is_shot(&label) {
            return Err("此处无法刷新截图".into());
        }
        st.check(&window, id)?;
        match phase.as_str() {
            "peek" => {
                if st.preview.lock().unwrap().is_some()
                    || st.scroll.lock().unwrap().is_some()
                    || st.recording.lock().unwrap().is_some()
                {
                    return Err("请先结束当前操作".into());
                }
                platform::peek(&window, true)?;
                *st.preview.lock().unwrap() = Some(Preview {
                    owner: id,
                    sample: None,
                });
            }
            "read" => {
                if !st
                    .preview
                    .lock()
                    .unwrap()
                    .as_ref()
                    .is_some_and(|p| p.owner == id)
                {
                    return Err("expired".into());
                }
                // Let the window server finish applying the visibility change.
                thread::sleep(Duration::from_millis(65));
                st.check(&window, id)?;
                let mut sample = Scene::snapshot(st.next(), Some(&window))?;
                st.check(&window, id)?;
                let mut preview = st.preview.lock().unwrap();
                let current = st.scenes.lock().unwrap();
                let active = current.get(&label).ok_or("expired")?;
                // On macOS multi-monitor, each overlay holds a single display slice.
                if active.displays.len() == 1 && sample.tiles.len() > 1 {
                    let target = active.bounds;
                    if let Some(tile) = sample.tiles.into_iter().find(|t| t.bounds == target) {
                        sample.bounds = target;
                        sample.displays = vec![target];
                        sample.windows.retain(|w| w.intersection(target).is_some());
                        sample.tiles = vec![tile];
                    } else {
                        return Err("屏幕布局或缩放已变化，已保留原图，请重新截图".into());
                    }
                }
                return preview.as_mut().ok_or("expired")?.stage(active, sample).map(Some);
            }
            "apply" | "cancel" => {
                platform::peek(&window, false)?;
                let preview = st.preview.lock().unwrap().take().ok_or("expired")?;
                if phase == "apply" {
                    let mut scenes = st.scenes.lock().unwrap();
                    preview.apply(scenes.get_mut(&label).ok_or("expired")?)?;
                }
            }
            _ => return Err("刷新操作无效".into()),
        }
        Ok(None)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Rect, Tile};
    fn scene(id: u64, scale: usize) -> Scene {
        let bounds = Rect {
            x: -8,
            y: 0,
            w: 16,
            h: 8,
        };
        let tile = Tile::new(
            bounds,
            16 * scale,
            8 * scale,
            vec![id as u8; 512 * scale * scale],
        )
        .unwrap();
        let mut s = Scene::pin(id, tile, None);
        s.pin = false;
        s
    }
    #[test]
    fn refresh_keeps_original_until_all_tiles_arrive() {
        let mut current = scene(1, 1);
        current.regions.push(current.bounds);
        let mut p = Preview {
            owner: 1,
            sample: None,
        };
        assert!(p.stage(&current, scene(2, 2)).is_err());
        let mut moved = scene(3, 1);
        moved.displays[0].x = 0;
        assert!(p.stage(&current, moved).is_err());
        assert!(p.sample.is_none());
        assert_eq!(p.stage(&current, scene(4, 1)).unwrap().id, 4);
        assert_eq!(current.tiles[0].rgba[0], 1);
        p.apply(&mut current).unwrap();
        assert_eq!(current.id, 1);
        assert_eq!(current.tiles[0].rgba[0], 4);
        assert_eq!(current.regions, [current.bounds]);
    }
    #[test]
    fn a_late_refresh_cannot_replace_a_new_screenshot() {
        let mut next = scene(5, 1);
        let p = Preview {
            owner: 1,
            sample: Some(scene(2, 1)),
        };
        assert!(p.apply(&mut next).is_err());
        assert_eq!(next.tiles[0].rgba[0], 5);
    }
}
