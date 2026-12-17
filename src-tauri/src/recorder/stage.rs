//! A transparent surface covers exactly the selected area. ScreenCaptureKit
//! includes this one Az-Screen window. BitBlt uses CAPTUREBLT on Windows.
//! Controls remain in the separate, excluded shot window.
use super::{platform, AppHandle, Emitter, Manager, Rect, Result, Run, SeqCst, Status, View};
use serde::{Deserialize, Serialize};
use tauri::Listener;

#[derive(Clone, Serialize, Deserialize)]
pub struct Lens {
    pub(super) device: usize,
    x: f64,
    y: f64,
    size: u8,
    border: u8,
    color: String,
    round: bool,
    turn: u8,
    mirror: bool,
}

fn color(s: &str) -> bool {
    s.len() == 7 && s.starts_with('#') && s.as_bytes()[1..].iter().all(u8::is_ascii_hexdigit)
}
#[derive(Clone, Serialize, Deserialize)]
pub struct Brush {
    tool: String,
    color: String,
    size: u8,
}
#[derive(Clone, Default, Serialize)]
pub(super) struct Stage {
    pub(super) scene: u64,
    lenses: Vec<Lens>,
    pub(super) brush: Option<Brush>,
    #[serde(skip)]
    opened: bool,
}

fn label(token: u64) -> String {
    format!("ink-{token}")
}

impl Stage {
    pub(super) fn new(scene: u64, lenses: Vec<Lens>) -> Result<Self> {
        if lenses.len() > 2
            || lenses.iter().any(|l| {
                !(0.0..=1.0).contains(&l.x)
                    || !(0.0..=1.0).contains(&l.y)
                    || !(10..=50).contains(&l.size)
                    || l.turn > 3
                    || l.border > 8
                    || !color(&l.color)
            })
        {
            return Err("摄像头布局无效".into());
        }
        Ok(Self {
            scene,
            lenses,
            ..Default::default()
        })
    }
    pub(super) fn open(&mut self, app: &AppHandle, token: u64, area: Rect) -> Result<View> {
        if let Some(w) = app.get_webview_window(&label(token)) {
            return Ok(w);
        }
        let w = tauri::WebviewWindowBuilder::new(app, label(token), tauri::WebviewUrl::default())
            .title("Az-Screen · 演示")
            .inner_size(320., 180.)
            .transparent(true)
            .always_on_top(true)
            .visible(false)
            .focused(false)
            .focusable(false)
            .resizable(false)
            .accept_first_mouse(true)
            .shadow(false)
            .skip_taskbar(true)
            .decorations(false)
            .visible_on_all_workspaces(true)
            .build()
            .map_err(|e| e.to_string())?;
        let setup = platform::place(&w, area);
        #[cfg(target_os = "macos")]
        let setup = setup.and_then(|_| platform::prepare_stage(&w));
        if let Err(err) = setup {
            let _ = w.destroy();
            return Err(err);
        }
        self.opened = true;
        Ok(w)
    }
    pub(super) fn close(&mut self, owner: &View, token: u64) {
        let app = owner.app_handle();
        if self.opened {
            if let Some(w) = app.get_webview_window(&label(token)) {
                let _ = w.set_ignore_cursor_events(true);
                let (tx, rx) = std::sync::mpsc::sync_channel(1);
                let listener = app.once(format!("ink-idle-{token}"), move |_| {
                    let _ = tx.try_send(());
                });
                let _ = w.emit_to(w.label(), "ink-stop", token);
                let _ = w.hide();
                // A pending lens request can be waiting for the recording
                // lock held by this caller. Let it reply before destroying
                // the WebView, without holding up stop or draft finalization.
                std::thread::spawn(move || {
                    let _ = rx.recv_timeout(std::time::Duration::from_secs(1));
                    w.app_handle().unlisten(listener);
                    let _ = w.destroy();
                });
            }
            self.opened = false;
        }
        app.state::<Status>()
            .cameras
            .lock()
            .unwrap()
            .release(self.scene)
    }
}

pub(super) fn active<'a>(
    slot: &'a mut Option<Run>,
    window: &View,
    token: u64,
) -> Result<&'a mut Run> {
    slot.as_mut()
        .filter(|r| {
            r.token == token
                && window.label() == label(token)
                && r.stage.opened
                && r.panel.is_some()
        })
        .ok_or("expired".into())
}

#[tauri::command]
pub async fn recording_stage(
    app: AppHandle,
    window: View,
    token: u64,
    kind: String,
) -> Result<serde_json::Value> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<Status>();
        let mut slot = state.recording.lock().unwrap();
        let run = active(&mut slot, &window, token)?;
        let dock = app.get_webview_window(&run.owner).ok_or("expired")?;
        match kind.as_str() {
            "load" => {
                window
                    .set_ignore_cursor_events(run.stage.brush.is_none())
                    .map_err(|e| e.to_string())?;
                window.show().map_err(|e| e.to_string())?;
                platform::place(&dock, platform::bounds(&dock)?)?;
                return serde_json::to_value(&run.stage).map_err(|e| e.to_string());
            }
            "ready" => {
                run.board.stage_ready.store(true, SeqCst);
            }
            "lost" => {
                let mut live = run.board.live.lock().unwrap();
                if !matches!(
                    live.info.phase,
                    "countdown" | "starting" | "recording" | "paused"
                ) {
                    return Ok(serde_json::Value::Null);
                }
                live.info.warning = "摄像头或演示画面中断，请检查设备后重试".into();
                live.info.options.quick = false;
                if matches!(live.info.phase, "recording" | "paused") {
                    live.clock.pause(std::time::Instant::now());
                    live.info.phase = "stopping";
                }
                run.board.stage_error.store(true, SeqCst);
            }
            "leave" => {
                window
                    .set_ignore_cursor_events(true)
                    .map_err(|e| e.to_string())?;
                run.stage.brush = None;
                let _ = dock.emit("ink-leave", token);
            }
            "stop" | "pause" => {
                let _ = dock.emit(
                    "record-control",
                    if kind == "pause" {
                        "record-pause"
                    } else {
                        "record-stop"
                    },
                );
            }
            _ => return Err("无效的演示操作".into()),
        }
        Ok(serde_json::Value::Null)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn recording_brush(
    app: AppHandle,
    window: View,
    token: u64,
    brush: Option<Brush>,
    action: String,
) -> Result<()> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<Status>();
        let mut slot = state.recording.lock().unwrap();
        let r = super::current(&mut slot, &window, token)?;
        let area = r.panel.ok_or("expired")?.0;
        if !matches!(r.board.snapshot().phase, "paused" | "recording")
            || !matches!(action.as_str(), "set" | "clear" | "undo" | "redo")
            || brush.as_ref().is_some_and(|b| {
                !matches!(
                    b.tool.as_str(),
                    "pen" | "highlighter" | "arrow" | "rect" | "ellipse" | "number" | "eraser"
                ) || !color(&b.color)
                    || !(1..=16).contains(&b.size)
            })
        {
            return Err("当前无法标注".into());
        }
        let layer = r.stage.open(&app, token, area)?;
        layer
            .set_ignore_cursor_events(brush.is_none())
            .map_err(|e| e.to_string())?;
        // Keep the dock above the stage even on full-screen selections.
        platform::place(&window, platform::bounds(&window)?)?;
        r.stage.brush = brush;
        layer
            .emit(
                "ink-command",
                serde_json::json!({"brush":&r.stage.brush,"action":action}),
            )
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[test]
fn camera_layout_bounds() {
    let lens = Lens {
        device: 1,
        x: 0.,
        y: 1.,
        size: 26,
        border: 3,
        color: "#f0aAbB".into(),
        round: true,
        turn: 0,
        mirror: true,
    };
    assert!(Stage::new(1, vec![lens.clone()]).is_ok());
    assert!(Stage::new(1, vec![lens.clone(); 3]).is_err());
    assert!(Stage::new(
        1,
        vec![Lens {
            size: 255,
            ..lens.clone()
        }]
    )
    .is_err());
    assert!(Stage::new(
        1,
        vec![Lens {
            y: f64::NAN,
            ..lens
        }]
    )
    .is_err());
}
