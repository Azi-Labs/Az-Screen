//! Only presented windows belong to the board. Session visibility and pointer
//! passthrough never enter the archive or change the editable image.
use super::{archive, platform, Rect, Status, View};
use serde_json::{json, Value};
use std::{collections::BTreeMap, thread, time::Duration};
use tauri::{menu::MenuItem, AppHandle, Emitter, Manager, State};

#[derive(Clone, Copy, Default, Debug, PartialEq, Eq)]
enum Visibility {
    #[default]
    Visible,
    Hidden,
    Group,
}
#[derive(Default)]
struct Entry {
    visibility: Visibility,
    pass: bool,
    width: usize,
    height: usize,
}
#[derive(Default)]
pub(super) struct Board {
    entries: BTreeMap<u64, Entry>,
    watching: bool,
}
pub(super) struct Menu(pub MenuItem<tauri::Wry>);

impl Board {
    fn visible(&self) -> bool {
        self.entries
            .values()
            .any(|p| p.visibility == Visibility::Visible)
    }

    // One toggle restores the group that it hid. If every pin was hidden
    // individually, there is no group and the toggle shows them all.
    fn targets(&self) -> (Visibility, Vec<u64>) {
        use Visibility::*;
        let (from, to) = if self.visible() {
            (Visible, Group)
        } else if self.entries.values().any(|p| p.visibility == Group) {
            (Group, Visible)
        } else {
            (Hidden, Visible)
        };
        (
            to,
            self.entries
                .iter()
                .filter(|(_, p)| p.visibility == from)
                .map(|(&id, _)| id)
                .collect(),
        )
    }

    fn updated(&self, app: &AppHandle) {
        let enabled = !self.entries.is_empty();
        let label = if self.visible() || !enabled {
            "隐藏所有贴图"
        } else if self
            .entries
            .values()
            .any(|p| p.visibility == Visibility::Group)
        {
            "恢复刚隐藏的贴图"
        } else {
            "显示所有贴图"
        };
        if let Some(menu) = app.try_state::<Menu>() {
            let item = menu.0.clone();
            let _ = app.run_on_main_thread(move || {
                let _ = item.set_text(label);
                let _ = item.set_enabled(enabled);
            });
        }
        let _ = app.emit_to("main", "pins", ());
    }

    fn change(
        &mut self,
        app: &AppHandle,
        id: u64,
        to: Visibility,
        rescue: bool,
        screens: &[Rect],
    ) -> Result<(), String> {
        let p = self.entries.get_mut(&id).ok_or("贴图已关闭")?;
        let w = app
            .get_webview_window(&format!("pin-{id}"))
            .ok_or("贴图已关闭")?;
        if to == Visibility::Visible {
            reposition(&w, screens)?;
            if rescue {
                w.set_ignore_cursor_events(false)
                    .map_err(|e| e.to_string())?;
                p.pass = false;
                let _ = w.emit_to(w.label(), "recover", ());
            }
            platform::show_overlay(&w, false)?;
        } else {
            w.hide().map_err(|e| e.to_string())?;
        }
        p.visibility = to;
        Ok(())
    }
}

// Mutations that can call a platform window API only run on workers (async
// commands or launch threads). No synchronous UI callback waits for this lock.
pub(super) fn present(w: &View, st: &Status, id: u64) -> Result<(), String> {
    let app = w.app_handle();
    let mut board = st.board.lock().unwrap();
    let (width, height) = st
        .scenes
        .lock()
        .unwrap()
        .get(w.label())
        .filter(|s| s.pin && s.id == id)
        .ok_or("expired")?
        .tiles
        .first()
        .map_or((0, 0), |t| (t.width, t.height));
    if board.entries.contains_key(&id) {
        return Ok(());
    }
    platform::show_overlay(w, false)?;
    board.entries.insert(
        id,
        Entry {
            width,
            height,
            ..Entry::default()
        },
    );
    board.updated(app);
    if !board.watching {
        board.watching = true;
        let handle = app.clone();
        thread::spawn(move || watch(&handle));
    }
    Ok(())
}
pub(super) fn forget(app: &AppHandle, id: u64) {
    let st = app.state::<Status>();
    let mut board = st.board.lock().unwrap();
    if board.entries.remove(&id).is_some() {
        board.updated(app);
    }
}

pub(super) fn toggle(app: &AppHandle, rescue: bool) -> Result<(), String> {
    let st = app.state::<Status>();
    let mut board = st.board.lock().unwrap();
    let (to, ids) = if rescue {
        (Visibility::Visible, board.entries.keys().copied().collect())
    } else {
        board.targets()
    };
    let screens = platform::displays();
    let mut result = Ok(());
    for id in ids {
        if let Err(e) = board.change(app, id, to, rescue, &screens) {
            result = Err(e);
        }
    }
    board.updated(app);
    result
}

#[tauri::command]
pub async fn pins(state: State<'_, Status>) -> Result<Value, String> {
    let items: Vec<_> = state.board.lock().unwrap().entries.iter().map(|(id,p)| json!({
        "id":id,"width":p.width,"height":p.height,"pass":p.pass,
        "hidden":p.visibility != Visibility::Visible,"group":p.visibility == Visibility::Group
    })).collect();
    let closed = state.closed.lock().unwrap().len() + archive::closed_count();
    Ok(json!({"items":items,"closed":closed}))
}

#[tauri::command]
pub async fn manage_pin(app: AppHandle, id: u64, kind: String) -> Result<(), String> {
    let st = app.state::<Status>();
    let mut board = st.board.lock().unwrap();
    if !board.entries.contains_key(&id) {
        return Err("贴图已关闭".into());
    }
    let label = format!("pin-{id}");
    let to = match kind.as_str() {
        "close" => {
            return app
                .emit_to(label, "close-pin", ())
                .map_err(|e| e.to_string())
        }
        "hide" => Visibility::Hidden,
        "show" | "locate" => Visibility::Visible,
        _ => return Err("贴图操作无效".into()),
    };
    let result = board.change(&app, id, to, kind == "locate", &platform::displays());
    board.updated(&app);
    result?;
    if kind == "locate" {
        let target = app.get_webview_window(&label).ok_or("贴图已关闭")?;
        platform::show_overlay(&target, true)?;
    }
    Ok(())
}

// A reachable strip on either display is enough. Never resize a pin to
// correct its position: its saved zoom and the editor must keep agreeing.
fn reachable(b: Rect, screens: &[Rect]) -> bool {
    screens
        .iter()
        .filter_map(|s| s.intersection(b))
        .any(|r| r.w >= ((b.w + 1) / 2).min(32) && r.h >= ((b.h + 1) / 2).min(24))
}
pub(super) fn on_screen(b: Rect, screens: &[Rect]) -> Rect {
    if reachable(b, screens) {
        return b;
    }
    let Some(screen) = screens.iter().min_by_key(|s| {
        let dx = (i64::from(b.x) - i64::from(s.x)).clamp(0, i64::from(s.w)) + i64::from(s.x)
            - i64::from(b.x);
        let dy = (i64::from(b.y) - i64::from(s.y)).clamp(0, i64::from(s.h)) + i64::from(s.y)
            - i64::from(b.y);
        dx.abs() + dy.abs()
    }) else {
        return b;
    };
    Rect {
        x: b.x.clamp(screen.x, screen.x + (screen.w - b.w).max(0)),
        y: b.y.clamp(screen.y, screen.y + (screen.h - b.h).max(0)),
        ..b
    }
}
fn reposition(w: &View, screens: &[Rect]) -> Result<(), String> {
    let b = platform::bounds(w)?;
    let next = on_screen(b, screens);
    if b != next {
        platform::place(w, next)?
    }
    Ok(())
}

#[derive(Default)]
struct Layout {
    applied: Vec<Rect>,
    pending: Vec<Rect>,
}
impl Layout {
    fn changed(&mut self, screens: &[Rect]) -> bool {
        if screens.is_empty() || self.applied == screens {
            self.pending.clear();
        } else if self.pending == screens {
            self.applied = std::mem::take(&mut self.pending);
            return true;
        } else {
            self.pending = screens.to_vec();
        }
        false
    }
}
fn watch(app: &AppHandle) {
    let st = app.state::<Status>();
    let mut layout = Layout::default();
    loop {
        thread::sleep(Duration::from_millis(1200));
        let mut board = st.board.lock().unwrap();
        if board.entries.is_empty() {
            board.watching = false;
            return;
        }
        let screens = platform::displays();
        if !layout.changed(&screens) {
            continue;
        }
        for (id, entry) in &board.entries {
            if entry.visibility == Visibility::Visible {
                if let Some(w) = app.get_webview_window(&format!("pin-{id}")) {
                    let _ = reposition(&w, &screens);
                }
            }
        }
    }
}

#[tauri::command]
pub async fn pin_option(
    window: View,
    state: State<'_, Status>,
    kind: String,
    value: f64,
    ax: f64,
    ay: f64,
    rotated: Option<bool>,
) -> Result<(), String> {
    let mut board = state.board.lock().unwrap();
    let (id, orig) = state
        .scenes
        .lock()
        .unwrap()
        .get(window.label())
        .filter(|s| s.pin)
        .map(|s| (s.id, s.tiles.first().map(|t| t.bounds)))
        .ok_or("贴图已关闭")?;
    let entry = board.entries.get_mut(&id).ok_or("贴图已关闭")?;
    if kind == "pass" {
        window
            .set_ignore_cursor_events(value > 0.)
            .map_err(|e| e.to_string())?;
        entry.pass = value > 0.;
        let _ = window.emit_to(window.label(), "pin-pass", entry.pass);
        board.updated(window.app_handle());
        return Ok(());
    }
    let b = platform::bounds(&window)?;
    let screens = platform::displays();
    let next = match kind.as_str() {
        "nudge" => {
            let target = Rect {
                x: b.x.saturating_add(ax.round().clamp(-10., 10.) as i32),
                y: b.y.saturating_add(ay.round().clamp(-10., 10.) as i32),
                ..b
            };
            if !reachable(target, &screens) {
                return Ok(());
            }
            target
        }
        "resize" => {
            let orig = orig.unwrap_or(b);
            let (ow, oh) = if rotated.unwrap_or(false) {
                (orig.h, orig.w)
            } else {
                (orig.w, orig.h)
            };
            let width = value.round().clamp(24., 16384.) as i32;
            let height = ((width as f64 * oh as f64 / ow.max(1) as f64).round() as i32)
                .clamp(1, 16384);
            on_screen(
                Rect {
                    x: b.x + ((b.w - width) as f64 * ax.clamp(0., 1.)).round() as i32,
                    y: b.y + ((b.h - height) as f64 * ay.clamp(0., 1.)).round() as i32,
                    w: width,
                    h: height,
                },
                &screens,
            )
        }
        _ => return Err("贴图操作无效".into()),
    };
    platform::place(&window, next)
}

#[cfg(test)]
mod tests {
    use super::*;
    use Visibility::*;
    #[test]
    fn group_restore_respects_individual_hides_and_closed_pins() {
        let mut board = Board::default();
        for id in 1..=3 {
            board.entries.insert(id, Entry::default());
        }
        board.entries.get_mut(&2).unwrap().visibility = Hidden;
        board.entries.get_mut(&3).unwrap().pass = true;
        let (to, ids) = board.targets();
        assert_eq!(ids, [1, 3]);
        for id in ids {
            board.entries.get_mut(&id).unwrap().visibility = to
        }
        board.entries.remove(&1);
        assert_eq!(board.targets(), (Visible, vec![3]));
        assert!(board.entries[&3].pass);
        board.entries.remove(&3);
        assert_eq!(board.targets(), (Visible, vec![2]));
        board.entries.clear();
        assert!(board.targets().1.is_empty());
    }

    const PRIMARY: Rect = Rect {
        x: 0,
        y: 0,
        w: 1920,
        h: 1080,
    };
    const LEFT: Rect = Rect {
        x: -1280,
        y: -100,
        w: 1280,
        h: 720,
    };
    #[test]
    fn wait_for_a_stable_layout_after_sleep_or_unplug() {
        let mut layout = Layout::default();
        let pair = [LEFT, PRIMARY];
        assert!(!layout.changed(&pair));
        assert!(layout.changed(&pair));
        for screens in [&[PRIMARY][..], &[], &[PRIMARY], &pair, &[PRIMARY]] {
            assert!(!layout.changed(screens));
        }
        assert!(layout.changed(&[PRIMARY]));
        assert!(!layout.changed(&[PRIMARY]));
    }
    #[test]
    fn protect_negative_coordinates_seams_and_zoom() {
        let b = Rect {
            x: -670,
            y: -45,
            w: 400,
            h: 200,
        };
        assert_eq!(on_screen(b, &[LEFT, PRIMARY]), b);
        assert_eq!(on_screen(b, &[PRIMARY]), Rect { x: 0, y: 0, ..b });
        let big = Rect {
            x: 2000,
            w: 3000,
            h: 1400,
            ..b
        };
        assert_eq!(on_screen(big, &[PRIMARY]), Rect { x: 0, y: 0, ..big });
        for seam in [
            Rect {
                x: -18,
                y: 60,
                w: 40,
                ..b
            },
            Rect {
                x: -9,
                y: 0,
                w: 12,
                h: 12,
            },
        ] {
            assert!(reachable(seam, &[LEFT, PRIMARY]));
        }
        assert_eq!(on_screen(b, &[]), b);
    }
}
