#[cfg(windows)]
pub fn probe() -> Result<usize, String> {
    Ok(platform::grab()?.0.len())
}
mod archive;
mod controls;
mod geometry;
mod io;
mod ocr;
#[cfg(windows)]
#[path = "windows.rs"]
mod platform;
#[cfg(target_os = "macos")]
#[path = "macos.rs"]
mod platform;
mod recorder;
mod scroll;
mod settings;
#[cfg(feature = "smoke")]
mod smoke;
mod stitch;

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
    seq: AtomicU64,
    active: AtomicU64,
    focus: AtomicUsize,
    prefs: Mutex<Settings>,
    changing: Mutex<()>,
    capture_lock: Mutex<()>,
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
        if w.label() == "shot" && self.active.load(SeqCst) != id {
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
    fn remember_area(&self, id: u64, area: Rect) {
        let limit = self.prefs.lock().unwrap().history.limit;
        let scenes = self.scenes.lock().unwrap();
        if let Some(s) = scenes.get("shot").filter(|s| s.id == id) {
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
        let _ = w.set_focus();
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
    WebviewWindowBuilder::new(app, label, WebviewUrl::default())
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
        .build()
}
fn begin(app: &AppHandle, id: u64, delay: bool, repeat: bool) -> Result<(), String> {
    let st = app.state::<Status>();
    let _guard = st.capture_lock.lock().unwrap();
    if st.active.load(SeqCst) != id {
        return Ok(());
    }
    let foreground = platform::foreground();
    let w = app.get_webview_window("shot").ok_or("取景窗口不可用")?;
    scroll::clear(&st, &w)?;
    let mut wait = false;
    if w.is_visible().unwrap_or(false) {
        w.hide().map_err(|e| e.to_string())?;
        wait = true
    } else {
        st.focus.store(foreground, SeqCst);
    }
    if let Some(home) = app.get_webview_window("main") {
        if home.is_visible().unwrap_or(false) {
            home.hide().map_err(|e| e.to_string())?;
            wait = true;
        }
    }
    let previous = st.scenes.lock().unwrap().remove("shot");
    if let Some(scene) = previous {
        st.cameras.lock().unwrap().release(scene.id)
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
    let mut scene = Scene::snapshot(id)?;
    st.regions.lock().unwrap().restore(&mut scene);
    scene.repeat = repeat;
    if st.active.load(SeqCst) != id {
        return Ok(());
    }
    platform::place(&w, scene.bounds)?;
    st.scenes.lock().unwrap().insert("shot".to_string(), scene);
    app.emit_to("shot", "scene", id)
        .map_err(|e| e.to_string())?;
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
    let screens = platform::displays();
    if !screens
        .iter()
        .any(|s| s.intersection(scene.bounds).is_some())
    {
        if let Some(screen) = screens.first() {
            scene.bounds = scene.bounds.fitted(*screen);
        }
    }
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
    let _ = app.emit_to("main", "pins", ());
    Ok(())
}
fn reveal(app: &AppHandle, label: Option<&str>) {
    let screens = platform::displays();
    for (key, w) in app.webview_windows() {
        if !key.starts_with("pin-") || label.is_some_and(|s| key != s) {
            continue;
        }
        let _ = w.set_ignore_cursor_events(false);
        let _ = app.emit_to(key.as_str(), "recover", ());
        if let Ok(b) = platform::bounds(&w) {
            if let Some(screen) = screens
                .iter()
                .max_by_key(|s| s.intersection(b).map_or(0, |r| r.w * r.h))
            {
                let visible = screen.intersection(b);
                if !visible.is_some_and(|r| r.w >= b.w.min(90) && r.h >= b.h.min(48)) {
                    let _ = platform::place(&w, b.fitted(*screen));
                }
            }
        }
        let _ = w.show();
        let _ = w.set_always_on_top(true);
        if label.is_some() {
            let _ = w.set_focus();
        }
    }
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
            "rescue" => {
                reveal(&app, None);
                Ok(())
            }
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
    state.check(&window, id)?;
    let data = state
        .scenes
        .lock()
        .unwrap()
        .get(window.label())
        .filter(|s| s.id == id)
        .and_then(|s| s.tiles.get(index))
        .ok_or("expired")?
        .rgba
        .clone();
    Ok(tauri::ipc::Response::new(data.as_ref().clone()))
}
#[tauri::command]
async fn shared_frame(
    window: View,
    state: State<'_, Status>,
    id: u64,
    index: usize,
) -> Result<bool, String> {
    state.check(&window, id)?;
    #[cfg(windows)]
    {
        let data = state
            .scenes
            .lock()
            .unwrap()
            .get(window.label())
            .filter(|s| s.id == id)
            .and_then(|s| s.tiles.get(index))
            .ok_or("expired")?
            .rgba
            .clone();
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
        let _ = index;
        Ok(false)
    }
}
#[tauri::command]
async fn present(window: View, state: State<'_, Status>, id: u64) -> Result<(), String> {
    state.check(&window, id)?;
    let (bounds, displays, pin) = {
        let scenes = state.scenes.lock().unwrap();
        let s = scenes
            .get(window.label())
            .filter(|s| s.id == id)
            .ok_or("expired")?;
        (s.bounds, s.displays.clone(), s.pin)
    };
    if !pin && platform::displays() != displays {
        return Err("屏幕布局变化，请重新截图".into());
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
    window.show().map_err(|e| e.to_string())?;
    if !pin {
        window.set_focus().map_err(|e| e.to_string())?;
    }
    if let Some(tx) = state.pending.lock().unwrap().remove(&id) {
        let _ = tx.try_send(());
    }
    Ok(())
}
#[tauri::command]
fn failed(window: View, app: AppHandle, id: u64, message: String) {
    let st = app.state::<Status>();
    if st.check(&window, id).is_err() {
        return;
    }
    let _ = window.hide();
    if window.label() == "shot" {
        st.cameras.lock().unwrap().release(id)
    }
    if let Some(s) = st.scenes.lock().unwrap().remove(window.label()) {
        if s.restored {
            archive::release(&s.key)
        }
    }
    if window.label().starts_with("pin-") {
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
    if window.label() == "shot" {
        st.active
            .compare_exchange(id, 0, SeqCst, SeqCst)
            .map_err(|_| "expired")?;
        st.cameras.lock().unwrap().release(id);
        scroll::clear(&st, &window)?;
        window.hide().map_err(|e| e.to_string())?;
        st.scenes.lock().unwrap().remove("shot");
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
        window.destroy().map_err(|e| e.to_string())?;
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
fn pins(state: State<'_, Status>) -> Value {
    let mut v: Vec<_> = state
        .scenes
        .lock()
        .unwrap()
        .values()
        .filter(|s| s.pin)
        .map(|s| {
            (
                s.id,
                s.tiles.first().map_or(0, |t| t.width),
                s.tiles.first().map_or(0, |t| t.height),
            )
        })
        .collect();
    v.sort_unstable();
    json!({"items":v,"closed":state.closed.lock().unwrap().len()+archive::closed_count()})
}
#[tauri::command]
fn manage_pin(app: AppHandle, id: u64, close: bool) {
    let label = format!("pin-{id}");
    if close {
        let _ = app.emit_to(label, "close-pin", ());
    } else {
        reveal(&app, Some(&label));
    }
}
#[tauri::command]
fn pin_option(
    window: View,
    state: State<'_, Status>,
    kind: String,
    value: f64,
    ax: f64,
    ay: f64,
) -> Result<(), String> {
    if !window.label().starts_with("pin-") {
        return Err("不是贴图窗口".into());
    }
    match kind.as_str() {
        "pass" => window
            .set_ignore_cursor_events(value > 0.)
            .map_err(|e| e.to_string()),
        "resize" => {
            let b = platform::bounds(&window)?;
            let width = value.round().clamp(24., 16384.) as i32;
            let orig = state
                .scenes
                .lock()
                .unwrap()
                .get(window.label())
                .ok_or("贴图已关闭")?
                .tiles
                .first()
                .map_or(b, |t| t.bounds);
            let height = ((width as f64 * orig.h as f64 / orig.w.max(1) as f64).round() as i32)
                .clamp(1, 16384);
            platform::place(
                &window,
                Rect {
                    x: b.x + ((b.w - width) as f64 * ax.clamp(0., 1.)).round() as i32,
                    y: b.y + ((b.h - height) as f64 * ay.clamp(0., 1.)).round() as i32,
                    w: width,
                    h: height,
                },
            )
        }
        _ => Err("贴图操作无效".into()),
    }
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
                io::copy(&image)
            }
            "quick" => io::save(&app, &png, false),
            "save" => {
                let _ = window.set_always_on_top(false);
                let result = io::save(&app, &png, true);
                let _ = window.set_always_on_top(true);
                result
            }
            "pin" => {
                let image = io::to_image(&png)?;
                let at = packet.at;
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
                            model["zoom"] = json!(pinned.bounds.w as f64 / at.w as f64);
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
        if published && window.label() == "shot" && !packet.long {
            state.remember_area(packet.id, packet.at)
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
    arboard::Clipboard::new()
        .and_then(|mut c| c.set_text(value))
        .map_err(|_| "暂时无法复制文字".to_string())?;
    if let Some(area) = at.filter(|_| window.label() == "shot") {
        state.remember_area(id, area);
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
    arboard::Clipboard::new()
        .and_then(|mut c| c.set_text(value))
        .map_err(|e| e.to_string())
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
    let menu = MenuBuilder::new(app)
        .text("capture", "截图")
        .text("repeat", "重截上次区域")
        .text("delay", "3 秒后截图")
        .item(&pause)
        .item(&stop)
        .text("paste", "从剪贴板贴图")
        .separator()
        .text("restore", "恢复最近关闭的贴图")
        .text("rescue", "找回所有贴图并解除穿透")
        .separator()
        .text("home", "打开 Az-Screen")
        .text("quit", "退出")
        .build()?;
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
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .manage(Status::default())
        .register_asynchronous_uri_scheme_protocol("azmedia", recorder::media::respond)
        .setup(|app| {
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
            WebviewWindowBuilder::new(app, "main", WebviewUrl::default())
                .title("Az-Screen")
                .inner_size(910., 610.)
                .min_inner_size(720., 520.)
                .center()
                .decorations(false)
                .build()?;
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
            present,
            dismiss,
            failed,
            manage_pin,
            pins,
            pin_option,
            publish,
            ocr::recognize,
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
