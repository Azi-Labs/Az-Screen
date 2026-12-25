#[cfg(windows)]
pub fn probe() -> Result<usize, String> {
    Ok(platform::grab(None)?.0.len())
}
mod archive;
mod barcode;
mod controls;
mod geometry;
mod io;
mod ocr;
mod pinboard;
#[cfg(windows)]
#[path = "windows.rs"]
mod platform;
#[cfg(target_os = "macos")]
#[path = "macos.rs"]
mod platform;
mod recorder;
mod refresh;
mod scroll;
mod settings;
#[cfg(feature = "smoke")]
mod smoke;
mod stitch;
mod translate;

pub(crate) fn is_shot(label: &str) -> bool {
    label == "shot" || label.starts_with("shot-")
}
pub(crate) fn hide_other_shots(app: &AppHandle, keep: &str) {
    for (label, w) in app.webview_windows() {
        if is_shot(&label) && label != keep {
            let _ = w.hide();
        }
    }
}

use geometry::{Rect, Scene, Tile};
use serde_json::{json, Value};
use settings::{configure, settings, Settings};
use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicU64, AtomicUsize, Ordering::SeqCst},
        Mutex,
    },
    thread,
    time::Duration,
};
use tauri::{
    menu::{MenuBuilder, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindow as View, WebviewWindowBuilder,
};

#[derive(Default)]
struct Status {
    last_dir: Mutex<Option<std::path::PathBuf>>,
    scenes: Mutex<HashMap<String, Scene>>,
    closed: Mutex<Vec<Scene>>,
    pin_io: Mutex<()>,
    board: Mutex<pinboard::Board>,
    seq: AtomicU64,
    active: AtomicU64,
    focus: AtomicUsize,
    prefs: Mutex<Settings>,
    changing: Mutex<()>,
    capture_lock: Mutex<()>,
    preview: Mutex<Option<refresh::Preview>>,
    regions: Mutex<geometry::Regions>,
    scroll: Mutex<Option<scroll::Run>>,
    recording: Mutex<Option<recorder::Run>>,
    cameras: Mutex<recorder::camera::Cameras>,
    scroll_stop: std::sync::atomic::AtomicBool,
    clipboard: ClipboardOrder,
    pending: Mutex<HashMap<u64, std::sync::mpsc::SyncSender<()>>>,
}
#[derive(Default)]
struct ClipboardOrder {
    sequence: AtomicU64,
    writer: Mutex<()>,
}
impl ClipboardOrder {
    fn reserve(&self) -> u64 {
        self.sequence.fetch_add(1, SeqCst) + 1
    }
    fn claim(&self, ticket: u64) -> Result<std::sync::MutexGuard<'_, ()>, String> {
        if ticket == 0 {
            return Err("无法开始复制，请重试".into());
        }
        let guard = self.writer.lock().unwrap();
        if ticket != self.sequence.load(SeqCst) {
            return Err("expired".into());
        }
        Ok(guard)
    }
}
#[tauri::command]
fn reserve_copy(state: State<'_, Status>) -> u64 {
    state.clipboard.reserve()
}

#[test]
fn a_late_encoder_cannot_replace_a_newer_copy() {
    let clipboard = ClipboardOrder::default();
    let a = clipboard.reserve();
    let b = clipboard.reserve();
    assert!(clipboard.claim(b).is_ok());
    assert!(clipboard.claim(a).is_err());
    assert!(clipboard.claim(0).is_err());
}

impl Status {
    fn next(&self) -> u64 {
        self.seq.fetch_add(1, SeqCst) + 1
    }
    fn check(&self, w: &View, id: u64) -> Result<(), String> {
        if is_shot(w.label()) && self.active.load(SeqCst) != id {
            return Err("expired".into());
        }
        if self
            .scenes
            .lock()
            .unwrap()
            .get(w.label())
            .is_some_and(|s| s.id == id)
        {
            Ok(())
        } else {
            Err("expired".into())
        }
    }
    fn remember_area(&self, label: &str, id: u64, area: Rect) {
        let limit = self.prefs.lock().unwrap().history.limit;
        let scenes = self.scenes.lock().unwrap();
        if let Some(s) = scenes.get(label).filter(|s| s.id == id) {
            self.regions.lock().unwrap().push(s, area, limit)
        }
    }
    fn remember(&self, scene: Scene) {
        let mut closed = self.closed.lock().unwrap();
        closed.push(scene);
        while closed.len() > 1
            && (closed.len() > 8
                || closed
                    .iter()
                    .map(|s| s.tiles.first().map_or(0, |t| t.rgba.len()))
                    .sum::<usize>()
                    > 128 * 1024 * 1024)
        {
            closed.remove(0);
        }
    }
}
fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        platform::activate_main(&w);
    }
}
fn notice(app: &AppHandle, msg: &str) {
    if msg == "expired" {
        return;
    }
    #[cfg(feature = "smoke")]
    if smoke::on() {
        smoke::fail(msg)
    }
    show_main(app);
    let _ = app.emit_to("main", "notice", msg);
}
fn overlay(app: &AppHandle, label: &str, pin: bool) -> tauri::Result<View> {
    let w = WebviewWindowBuilder::new(app, label, WebviewUrl::default())
        .title(if pin {
            "Az-Screen · 贴图"
        } else {
            "Az-Screen · 截图"
        })
        .inner_size(480., 320.)
        .visible(false)
        .focused(false)
        .always_on_top(true)
        .resizable(false)
        .transparent(pin)
        .accept_first_mouse(true)
        .shadow(false)
        .skip_taskbar(true)
        .decorations(false)
        .visible_on_all_workspaces(true)
        .build()?;
    let _ = platform::prepare_overlay(&w);
    Ok(w)
}
fn begin(app: &AppHandle, id: u64, delay: bool, repeat: bool) -> Result<(), String> {
    let st = app.state::<Status>();
    let _guard = st.capture_lock.lock().unwrap();
    if st.active.load(SeqCst) != id {
        return Ok(());
    }
    let foreground = platform::foreground();
    let w = app.get_webview_window("shot").ok_or("取景窗口不可用")?;
    scroll::clear(app, &st)?;
    let mut wait = false;
    let shots: Vec<View> = app
        .webview_windows()
        .into_iter()
        .filter(|(label, _)| is_shot(label))
        .map(|(_, view)| view)
        .collect();
    let mut any_visible = false;
    for view in &shots {
        if view.is_visible().unwrap_or(false) {
            view.hide().map_err(|e| e.to_string())?;
            any_visible = true;
            wait = true;
        }
        refresh::reset(&st, view)?;
    }
    if !any_visible {
        st.focus.store(foreground, SeqCst);
    }
    if let Some(home) = app.get_webview_window("main") {
        if home.is_visible().unwrap_or(false) {
            home.hide().map_err(|e| e.to_string())?;
            wait = true;
        }
    }
    {
        let mut scenes = st.scenes.lock().unwrap();
        let keys: Vec<String> = scenes.keys().filter(|k| is_shot(k)).cloned().collect();
        for key in keys {
            if let Some(scene) = scenes.remove(&key) {
                st.cameras.lock().unwrap().release(scene.id);
            }
        }
    }
    if delay {
        for _ in 0..60 {
            if st.active.load(SeqCst) != id {
                return Ok(());
            }
            thread::sleep(Duration::from_millis(50))
        }
    } else if wait {
        thread::sleep(Duration::from_millis(155))
    }
    if st.active.load(SeqCst) != id {
        return Ok(());
    }
    let mut scene = Scene::snapshot(id, None)?;
    st.regions.lock().unwrap().restore(&mut scene);
    scene.repeat = repeat;
    if st.active.load(SeqCst) != id {
        return Ok(());
    }
    // On macOS, separate Spaces per monitor clip a single NSWindow spanning
    // multiple displays. Present one native overlay window per display instead.
    if cfg!(target_os = "macos") && scene.tiles.len() > 1 {
        let mut targets = Vec::with_capacity(scene.tiles.len());
        for (idx, tile) in scene.tiles.iter().enumerate() {
            let label = if idx == 0 {
                "shot".to_string()
            } else {
                format!("shot-{idx}")
            };
            let view = match app.get_webview_window(&label) {
                Some(existing) => existing,
                None => overlay(app, &label, false).map_err(|e| e.to_string())?,
            };
            let area = tile.bounds;
            let windows = scene
                .windows
                .iter()
                .filter_map(|r| r.intersection(area))
                .collect();
            let regions = scene
                .regions
                .iter()
                .copied()
                .filter(|r| r.intersection(area) == Some(*r))
                .collect();
            let display_scene = Scene {
                id,
                bounds: area,
                displays: vec![area],
                windows,
                tiles: vec![tile.clone()],
                cursor: scene.cursor,
                model: None,
                pin: false,
                card: None,
                restored: false,
                key: String::new(),
                capture_ms: scene.capture_ms,
                regions,
                repeat: repeat && area.contains(scene.cursor[0], scene.cursor[1]),
            };
            platform::place(&view, area)?;
            targets.push((label, display_scene));
        }
        {
            let mut scenes = st.scenes.lock().unwrap();
            for (label, s) in &targets {
                scenes.insert(label.clone(), s.clone());
            }
        }
        for (label, _) in targets {
            app.emit_to(&label, "scene", id)
                .map_err(|e| e.to_string())?;
        }
    } else {
        platform::place(&w, scene.bounds)?;
        st.scenes.lock().unwrap().insert("shot".to_string(), scene);
        app.emit_to("shot", "scene", id)
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}
fn pin(app: &AppHandle, mut scene: Scene) -> Result<(), String> {
    if scene.key.is_empty() {
        scene.key = format!(
            "{}-{}",
            time::OffsetDateTime::now_utc().unix_timestamp_nanos(),
            scene.id
        );
    }
    let label = format!("pin-{}", scene.id);
    scene.bounds = pinboard::on_screen(scene.bounds, &platform::displays());
    let st = app.state::<Status>();
    let mut scenes = st.scenes.lock().unwrap();
    if scenes.values().filter(|s| s.pin).count() >= 24 {
        return Err("请先关闭部分贴图".into());
    }
    scenes.insert(label.clone(), scene);
    drop(scenes);
    if let Err(e) = overlay(app, &label, true) {
        st.scenes.lock().unwrap().remove(&label);
        return Err(e.to_string());
    }
    Ok(())
}
fn launch(app: &AppHandle, action: String) {
    if recorder::route(app, &action) {
        return;
    }
    let app = app.clone();
    let st = app.state::<Status>();
    let id = st.next();
    if matches!(action.as_str(), "capture" | "delay" | "repeat") {
        st.active.store(id, SeqCst);
    }
    thread::spawn(move || {
        let result = match action.as_str() {
            "capture" | "delay" | "repeat" => {
                begin(&app, id, action == "delay", action == "repeat")
            }
            "paste" => io::from_clipboard(id).and_then(|s| pin(&app, s)),
            "restore" => {
                let st = app.state::<Status>();
                let saved = st.closed.lock().unwrap().pop();
                if let Some(mut s) = saved {
                    s.id = id;
                    s.restored = true;
                    let result = pin(&app, s.clone());
                    if result.is_err() {
                        st.remember(s);
                    }
                    result
                } else {
                    archive::restore(&app, id)
                }
            }
            "rescue" | "toggle-pins" => pinboard::toggle(&app, action == "rescue"),
            "record-pause" | "record-stop" => Err("请先框选区域，按 G 开始录屏".to_string()),
            "home" => {
                show_main(&app);
                Ok(())
            }
            "quit" => {
                app.exit(0);
                Ok(())
            }
            _ => Err("未知操作".into()),
        };
        if let Err(e) = result {
            notice(&app, &e)
        }
    });
}
#[tauri::command]
fn action(app: AppHandle, kind: String) {
    launch(&app, kind)
}
#[tauri::command]
fn scene(window: View, state: State<'_, Status>) -> Option<Scene> {
    state.scenes.lock().unwrap().get(window.label()).cloned()
}
#[tauri::command]
async fn frame(
    window: View,
    state: State<'_, Status>,
    id: u64,
    index: usize,
) -> Result<tauri::ipc::Response, String> {
    let data = refresh::pixels(&state, &window, id, index)?;
    Ok(tauri::ipc::Response::new(data.as_ref().clone()))
}
#[tauri::command]
async fn shared_frame(
    window: View,
    state: State<'_, Status>,
    id: u64,
    index: usize,
) -> Result<bool, String> {
    let data = refresh::pixels(&state, &window, id, index)?;
    #[cfg(windows)]
    {
        let (tx, rx) = std::sync::mpsc::sync_channel(1);
        window
            .with_webview(move |view| {
                let _ = tx.try_send(platform::share(view, id, index, &data).is_ok());
            })
            .map_err(|e| e.to_string())?;
        Ok(rx.recv_timeout(Duration::from_secs(1)).unwrap_or(false))
    }
    #[cfg(not(windows))]
    {
        let _ = data;
        Ok(false)
    }
}
#[tauri::command]
async fn present(window: View, state: State<'_, Status>, id: u64) -> Result<(), String> {
    state.check(&window, id)?;
    let (bounds, displays, pin, cursor) = {
        let scenes = state.scenes.lock().unwrap();
        let s = scenes
            .get(window.label())
            .filter(|s| s.id == id)
            .ok_or("expired")?;
        (s.bounds, s.displays.clone(), s.pin, s.cursor)
    };
    if !pin {
        let current = platform::displays();
        if !displays.iter().all(|d| current.contains(d)) {
            return Err("屏幕布局变化，请重新截图".into());
        }
    }
    platform::place(&window, bounds)?;
    state.check(&window, id)?;
    #[cfg(feature = "smoke")]
    if smoke::on() {
        smoke::ready(&window, id, pin)?;
        if let Some(tx) = state.pending.lock().unwrap().remove(&id) {
            let _ = tx.try_send(());
        }
        return Ok(());
    }
    if pin {
        pinboard::present(&window, &state, id)?;
    } else {
        let focus = if cfg!(target_os = "macos") {
            let shots: Vec<Rect> = state
                .scenes
                .lock()
                .unwrap()
                .iter()
                .filter(|(k, s)| is_shot(k) && s.id == id)
                .map(|(_, s)| s.bounds)
                .collect();
            if shots.len() <= 1 {
                true
            } else if bounds.contains(cursor[0], cursor[1]) {
                true
            } else {
                window.label() == "shot"
                    && !shots.iter().any(|r| r.contains(cursor[0], cursor[1]))
            }
        } else {
            true
        };
        platform::show_overlay(&window, focus)?;
    }
    if let Some(tx) = state.pending.lock().unwrap().remove(&id) {
        let _ = tx.try_send(());
    }
    Ok(())
}
#[tauri::command]
async fn failed(window: View, app: AppHandle, id: u64, message: String) {
    let st = app.state::<Status>();
    if st.check(&window, id).is_err() {
        return;
    }
    let _ = window.hide();
    if is_shot(window.label()) {
        hide_other_shots(&app, "");
        st.cameras.lock().unwrap().release(id);
        let mut scenes = st.scenes.lock().unwrap();
        scenes.retain(|k, _| !is_shot(k));
    } else if let Some(s) = st.scenes.lock().unwrap().remove(window.label()) {
        if s.restored {
            archive::release(&s.key)
        }
    }
    if window.label().starts_with("pin-") {
        pinboard::forget(&app, id);
        let _ = window.destroy();
    }
    notice(&app, &message);
}
#[tauri::command]
async fn dismiss(
    window: View,
    app: AppHandle,
    id: u64,
    model: Option<Value>,
    card: Option<String>,
) -> Result<(), String> {
    let st = app.state::<Status>();
    st.check(&window, id)?;
    if is_shot(window.label()) {
        st.active
            .compare_exchange(id, 0, SeqCst, SeqCst)
            .map_err(|_| "expired")?;
        st.cameras.lock().unwrap().release(id);
        scroll::clear(&app, &st)?;
        for (label, w) in app.webview_windows() {
            if is_shot(&label) {
                let _ = w.hide();
            }
        }
        st.scenes.lock().unwrap().retain(|k, _| !is_shot(k));
        #[cfg(feature = "smoke")]
        if smoke::on() {
            return Ok(());
        }
        platform::restore(st.focus.load(SeqCst));
    } else {
        let bounds = platform::bounds(&window)?;
        let mut s = st
            .scenes
            .lock()
            .unwrap()
            .remove(window.label())
            .ok_or("expired")?;
        s.bounds = bounds;
        s.model = model;
        if s.card.is_some() && card.is_some() {
            s.card = card
        }
        if let Err(e) = window.destroy() {
            st.scenes
                .lock()
                .unwrap()
                .insert(window.label().to_string(), s);
            return Err(e.to_string());
        }
        pinboard::forget(&app, id);
        let handle = app.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let st = handle.state::<Status>();
            let _guard = st.pin_io.lock().unwrap();
            if archive::persist(&s, i64::MAX, true).is_err() {
                st.remember(s);
            }
        })
        .await
        .map_err(|e| e.to_string())?;
        let _ = app.emit_to("main", "pins", ());
    }
    Ok(())
}
#[tauri::command]
async fn publish(
    window: View,
    app: AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<String, String> {
    let tauri::ipc::InvokeBody::Raw(raw) = request.body() else {
        return Err("没有可用图像".into());
    };
    let (packet, png) = io::packet(raw)?;
    let state = app.state::<Status>();
    state.check(&window, packet.id)?;
    let png = png.to_vec();
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<Status>();
        let result: Result<String, String> = match packet.action.as_str() {
            "copy" => {
                let image = io::to_image(&png)?;
                #[cfg(feature = "smoke")]
                if smoke::on() {
                    smoke::copied(&image);
                }
                let _serial = state.clipboard.claim(packet.ticket.unwrap_or_default())?;
                state.check(&window, packet.id)?;
                let scale = platform::scale_at(packet.at.x, packet.at.y);
                io::copy_png(&png, &image, scale)
            }
            "quick" => io::save(&app, &png, false),
            "save" => {
                let _ = window.set_always_on_top(false);
                let result = io::save(&app, &png, true);
                platform::restore_level(&window);
                result
            }
            "pin" => {
                let image = io::to_image(&png)?;
                let mut at = packet.at;
                if packet.long {
                    let scale = platform::scale_at(at.x, at.y);
                    at.w = ((at.w as f64) / scale).round().max(1.0) as i32;
                    at.h = ((at.h as f64) / scale).round().max(1.0) as i32;
                }
                let tile = Tile::new(
                    at,
                    image.width() as usize,
                    image.height() as usize,
                    image.into_raw(),
                )?;
                state.check(&window, packet.id)?;
                let id = state.next();
                let (tx, rx) = std::sync::mpsc::sync_channel(1);
                state.pending.lock().unwrap().insert(id, tx);
                let mut pinned = Scene::pin(id, tile, packet.model);
                if packet.long {
                    if let Some(screen) = platform::displays()
                        .into_iter()
                        .find(|d| d.contains(at.x, at.y))
                    {
                        pinned.bounds = pinned.bounds.fitted(screen);
                        if let Some(model) = pinned.model.as_mut() {
                            model["normal"] = json!(at.w);
                            model["zoom"] = json!(pinned.bounds.w as f64 / at.w.max(1) as f64);
                        }
                    }
                }
                let result = pin(&app, pinned).and_then(|_| {
                    rx.recv_timeout(Duration::from_secs(6))
                        .map_err(|_| "贴图未能及时显示，请重试".to_owned())
                });
                state.pending.lock().unwrap().remove(&id);
                if let Err(e) = result {
                    let label = format!("pin-{id}");
                    state.scenes.lock().unwrap().remove(&label);
                    pinboard::forget(&app, id);
                    if let Some(w) = app.get_webview_window(&label) {
                        let _ = w.destroy();
                    }
                    return Err(e);
                }
                Ok("已贴图".into())
            }
            "record" if window.label().starts_with("pin-") => Ok("已贴图".into()),
            _ => Err("未知操作".into()),
        };
        let published = result.as_ref().is_ok_and(|msg| !msg.is_empty());
        if published && is_shot(window.label()) && !packet.long {
            state.remember_area(window.label(), packet.id, packet.at)
        }
        if published && packet.action != "pin" {
            let kind = match packet.action.as_str() {
                "quick" => "save",
                "record" => "pin",
                v => v,
            };
            archive::record(&app, kind, Some(&png), None);
        }
        result
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
fn record_card(window: View, app: AppHandle, id: u64, color: bool) -> Result<(), String> {
    let state = app.state::<Status>();
    state.check(&window, id)?;
    let content = state
        .scenes
        .lock()
        .unwrap()
        .get(window.label())
        .and_then(|s| s.card.clone())
        .ok_or("不是文字贴图")?;
    archive::record(
        &app,
        if color { "color" } else { "text" },
        None,
        Some(&content),
    );
    Ok(())
}
#[tauri::command]
fn write_text(
    window: View,
    ticket: u64,
    at: Option<Rect>,
    state: State<'_, Status>,
    id: u64,
    value: String,
) -> Result<(), String> {
    state.check(&window, id)?;
    io::validate_text(&value)?;
    let _serial = state.clipboard.claim(ticket)?;
    state.check(&window, id)?;
    platform::clipboard_write_text(&value)?;
    if let Some(area) = at.filter(|_| is_shot(window.label())) {
        state.remember_area(window.label(), id, area);
    }
    Ok(())
}
#[tauri::command]
fn copy_color(
    window: View,
    ticket: u64,
    state: State<'_, Status>,
    id: u64,
    value: String,
) -> Result<(), String> {
    state.check(&window, id)?;
    if value.len() > 40 {
        return Err("颜色无效".into());
    }
    let _serial = state.clipboard.claim(ticket)?;
    state.check(&window, id)?;
    platform::clipboard_write_text(&value)
}
struct RecordingMenu {
    pause: MenuItem<tauri::Wry>,
    stop: MenuItem<tauri::Wry>,
    mode: std::sync::atomic::AtomicU8,
}
fn sync_record_menu(app: &AppHandle, phase: &str) {
    let Some(items) = app.try_state::<RecordingMenu>() else {
        return;
    };
    let mode = match phase {
        "recording" => 1,
        "paused" => 2,
        "countdown" | "starting" => 3,
        _ => 0,
    };
    if items.mode.swap(mode, SeqCst) == mode {
        return;
    }
    let a = app.clone();
    let _ = app.run_on_main_thread(move || {
        let menu = a.state::<RecordingMenu>();
        let mode = menu.mode.load(SeqCst);
        let _ = menu.pause.set_text(if mode == 2 {
            "继续录屏"
        } else {
            "暂停录屏"
        });
        let _ = menu.pause.set_enabled(matches!(mode, 1 | 2));
        let _ = menu.stop.set_text(if mode == 3 {
            "取消录屏"
        } else {
            "停止录屏"
        });
        let _ = menu.stop.set_enabled(mode != 0);
    });
}
fn tray(app: &AppHandle) -> tauri::Result<()> {
    let pause = MenuItem::with_id(app, "record-pause", "暂停录屏", false, None::<&str>)?;
    let stop = MenuItem::with_id(app, "record-stop", "停止录屏", false, None::<&str>)?;
    let toggle = MenuItem::with_id(app, "toggle-pins", "隐藏所有贴图", false, None::<&str>)?;
    let menu = MenuBuilder::new(app)
        .text("capture", "截图")
        .text("repeat", "重截上次区域")
        .text("delay", "3 秒后截图")
        .item(&pause)
        .item(&stop)
        .text("paste", "从剪贴板贴图")
        .separator()
        .text("restore", "恢复最近关闭的贴图")
        .item(&toggle)
        .text("rescue", "找回所有贴图并解除穿透")
        .separator()
        .text("home", "打开 Az-Screen")
        .text("quit", "退出")
        .build()?;
    app.manage(pinboard::Menu(toggle));
    app.manage(RecordingMenu {
        pause,
        stop,
        mode: Default::default(),
    });
    TrayIconBuilder::with_id("azscreen")
        .icon(app.default_window_icon().unwrap().clone())
        .tooltip("Az-Screen · 截图与贴图")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| launch(app, event.id().0.clone()))
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                launch(tray.app_handle(), "capture".into())
            }
        })
        .build(app)?;
    Ok(())
}
pub fn run() {
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--ocr-worker")) {
        ocr::serve();
        return;
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            show_main(app)
        }))
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec!["--silent"]),
        ))
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .manage(Status::default())
        .register_asynchronous_uri_scheme_protocol("azmedia", recorder::media::respond)
        .setup(|app| {
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);
            #[cfg(feature = "smoke")]
            if smoke::on() {
                return smoke::start(app.handle()).map_err(Into::into);
            }
            settings::init(app.handle());
            if let Err(e) = archive::init(app.handle()) {
                app.state::<Status>().prefs.lock().unwrap().notices.push(e);
            }
            tray(app.handle())?;
            overlay(app.handle(), "shot", false)?;
            let silent = std::env::args().any(|a| a == "--silent");
            let main = WebviewWindowBuilder::new(app, "main", WebviewUrl::default())
                .title("Az-Screen")
                .inner_size(910., 610.)
                .min_inner_size(720., 520.)
                .center()
                .visible(!silent)
                .decorations(false)
                .build()?;
            if !silent {
                platform::activate_main(&main);
            }
            Ok(())
        })
        .on_window_event(|w, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                if w.label() == "main" {
                    let _ = w.hide();
                } else {
                    let _ = w.app_handle().emit_to(w.label(), "close-pin", ());
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            settings,
            configure,
            action,
            scene,
            frame,
            shared_frame,
            refresh::refresh_shot,
            present,
            dismiss,
            failed,
            pinboard::manage_pin,
            pinboard::pins,
            pinboard::pin_option,
            publish,
            ocr::recognize,
            barcode::scan_codes,
            barcode::open_link,
            translate::translate_texts,
            translate::translate_image,
            recorder::stage::recording_stage,
            recorder::stage::recording_brush,
            recorder::camera::recording_devices,
            recorder::camera::recording_camera,
            recorder::camera::recording_lens,
            recorder::keys::recording_hints,
            recorder::keys::recording_key_access,
            recorder::recording_begin,
            recorder::recording_op,
            recorder::recording_drafts,
            recorder::recording_recover,
            recorder::recording_export,
            scroll::scroll_start,
            scroll::scroll_op,
            scroll::scroll_preview,
            scroll::scroll_pixels,
            scroll::scroll_save,
            scroll::scroll_write,
            controls::snap_controls,
            controls::accessibility,
            archive::checkpoint,
            archive::history_list,
            archive::history_thumb,
            archive::history_do,
            reserve_copy,
            write_text,
            record_card,
            copy_color
        ])
        .run(tauri::generate_context!())
        .expect("无法启动 Az-Screen")
}
