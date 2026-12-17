//! Opt-in, interactive Windows test. Surface compositing and exclusion need
//! a real compositor. Probe only a small synthetic window, never save pixels.
use super::*;
use std::borrow::Cow;
use tauri::utils::assets::{AssetKey, AssetsIter, CspHash};
use tauri::{WebviewUrl, WebviewWindowBuilder};

struct Assets(PathBuf);
impl tauri::Assets<tauri::Wry> for Assets {
    fn get(&self, key: &AssetKey) -> Option<Cow<'_, [u8]>> {
        let name = key.as_ref().trim_start_matches('/');
        if name == "sheet.html" {
            return Some(Cow::Borrowed(
                b"<!doctype html><body style='background:#1255aa'></body>",
            ));
        }
        if name == "dock.html" {
            return Some(Cow::Borrowed(
                b"<!doctype html><body style='background:#eeee00'></body>",
            ));
        }
        let file = self.0.join(name).canonicalize().ok()?;
        file.starts_with(&self.0)
            .then(|| fs::read(file).ok().map(Cow::Owned))?
    }
    fn iter(&self) -> Box<AssetsIter<'_>> {
        Box::new(std::iter::empty())
    }
    fn csp_hashes(&self, _: &AssetKey) -> Box<dyn Iterator<Item = CspHash<'_>> + '_> {
        Box::new(std::iter::empty())
    }
}

fn probe(app: &AppHandle) -> Result<()> {
    let st = app.state::<Status>();
    // Bind detached native menu items. No tray icon, shortcuts or input devices.
    let item = |id: &str| {
        tauri::menu::MenuItem::with_id(app, id, id, false, None::<&str>).map_err(|e| e.to_string())
    };
    app.manage(crate::RecordingMenu {
        pause: item("record-pause")?,
        stop: item("record-stop")?,
        mode: Default::default(),
    });
    let verify_menu = |expected: (&str, bool, &str, bool)| -> Result<()> {
        let items = app.state::<crate::RecordingMenu>();
        let start = Instant::now();
        loop {
            let valid = items.pause.text().ok().as_deref() == Some(expected.0)
                && items.pause.is_enabled().ok() == Some(expected.1)
                && items.stop.text().ok().as_deref() == Some(expected.2)
                && items.stop.is_enabled().ok() == Some(expected.3);
            if valid {
                return Ok(());
            }
            if start.elapsed() > Duration::from_secs(2) {
                return Err(format!("Unexpected native controls: {expected:?}"));
            }
            thread::sleep(Duration::from_millis(25));
        }
    };
    crate::sync_record_menu(app, "countdown");
    verify_menu(("暂停录屏", false, "取消录屏", true))?;
    let screen = platform::displays()
        .into_iter()
        .find(|d| d.x == 0 && d.y == 0)
        .ok_or("display")?;
    let area = Rect {
        x: screen.w - 384,
        y: 64,
        w: 320,
        h: 180,
    };
    let make = |label: &str, url: &str| {
        WebviewWindowBuilder::new(app, label, WebviewUrl::App(url.into()))
            .visible(false)
            .always_on_top(true)
            .focused(false)
            .focusable(false)
            .decorations(false)
            .shadow(false)
            .resizable(false)
            .skip_taskbar(true)
            .build()
            .map_err(|e| e.to_string())
    };
    let hits = |view: &View| {
        use windows_sys::Win32::{
            Foundation::POINT,
            UI::WindowsAndMessaging::{GetAncestor, WindowFromPoint, GA_ROOT},
        };
        let pt = POINT {
            x: area.x + 66,
            y: area.y + 112,
        };
        unsafe {
            std::ptr::eq(
                GetAncestor(WindowFromPoint(pt), GA_ROOT),
                view.hwnd().unwrap().0,
            )
        }
    };
    let sheet = make("pin-61", "sheet.html")?;
    let dock = make("shot", "dock.html")?;
    platform::place(&sheet, area)?;
    {
        use crate::{pinboard, Scene};
        use tauri::async_runtime::block_on;
        app.manage(pinboard::Menu(item("toggle-pins")?));
        st.scenes
            .lock()
            .unwrap()
            .insert("pin-61".into(), Scene::card(61, area, "test".into()));
        pinboard::present(&sheet, &st, 61)?;
        let option = |kind: &str, value, dx, dy| {
            block_on(pinboard::pin_option(
                sheet.clone(),
                app.state::<Status>(),
                kind.into(),
                value,
                dx,
                dy,
            ))
        };
        let verify_pin = |label: &str, visible: bool, interactive: bool| -> Result<()> {
            let start = Instant::now();
            loop {
                if app.state::<pinboard::Menu>().0.text().ok().as_deref() == Some(label)
                    && sheet.is_visible().ok() == Some(visible)
                    && hits(&sheet) == interactive
                {
                    return Ok(());
                }
                if start.elapsed() > Duration::from_secs(2) {
                    return Err(format!(
                        "Unexpected pin: {label} / {visible} / {interactive}"
                    ));
                }
                thread::sleep(Duration::from_millis(20));
            }
        };
        verify_pin("隐藏所有贴图", true, true)?;
        option("nudge", 0., -10., 1.)?;
        if platform::bounds(&sheet)?
            != (Rect {
                x: area.x - 10,
                y: area.y + 1,
                ..area
            })
        {
            return Err("pin nudge".into());
        }
        option("nudge", 0., 10., -1.)?;
        block_on(pinboard::manage_pin(app.clone(), 61, "hide".into()))?;
        verify_pin("显示所有贴图", false, false)?;
        pinboard::toggle(app, false)?;
        verify_pin("隐藏所有贴图", true, true)?;
        option("pass", 1., 0., 0.)?;
        verify_pin("隐藏所有贴图", true, false)?;
        pinboard::toggle(app, false)?;
        verify_pin("恢复刚隐藏的贴图", false, false)?;
        pinboard::toggle(app, false)?;
        verify_pin("隐藏所有贴图", true, false)?;
        pinboard::toggle(app, true)?;
        verify_pin("隐藏所有贴图", true, true)?;
        pinboard::forget(app, 61);
        st.scenes.lock().unwrap().remove("pin-61");
        eprintln!("native pin: nudge, individual hide, group restore, passthrough, rescue");
    }
    // F5 must reveal the window behind without destroying the webview.
    platform::place(&dock, area)?;
    dock.show().map_err(|e| e.to_string())?;
    {
        let mut source = platform::RecordSource::new(area, 24, false, false)?;
        let mut verify = |preview: bool| -> Result<()> {
            let start = Instant::now();
            loop {
                let top = if preview { &sheet } else { &dock };
                if hits(top) && platform::bounds(top)? == area {
                    let (w, _, pixels) = source.frame()?;
                    let n = 4 * (w * 112 + 66);
                    let p = &pixels[n..n + 3];
                    let blue = p[0] > 140 && p[1] < 115 && p[2] < 60;
                    let yellow = p[0] < 60 && p[1] > 210 && p[2] > 210;
                    if if preview { blue } else { yellow } {
                        return Ok(());
                    }
                }
                if start.elapsed() > Duration::from_secs(2) {
                    return Err(format!("refresh hit or color mismatch, preview={preview}"));
                }
                thread::sleep(Duration::from_millis(20));
            }
        };
        verify(false)?;
        for _ in 0..3 {
            platform::peek(&dock, true)?;
            verify(true)?;
            platform::peek(&dock, false)?;
            verify(false)?;
        }
        eprintln!("native refresh: 3 preview/restore cycles, both pixels and hit testing");
    }
    let toolbar = Rect {
        x: area.x,
        y: area.y,
        w: 128,
        h: 60,
    };
    platform::record_panel(&dock, area, toolbar, true)?;
    dock.show().map_err(|e| e.to_string())?;
    *st.cameras.lock().unwrap() = camera::synthetic(1)?;
    let opts = Options {
        fps: 24,
        delay: 0,
        cursor: false,
        quick: false,
        audio: [false; 2],
        keys: false,
    };
    let board = Arc::new(Board::new(2, opts));
    board.stage_ready.store(false, SeqCst);
    let lens=serde_json::from_value(serde_json::json!({
       "x":1,"y":1,"size":30,"round":true,"border":2,"color":"#ffffff","device":0,"turn":0,"mirror":true
    })).unwrap();
    let surface = {
        let mut slot = st.recording.lock().unwrap();
        let mut stage = stage::Stage::new(1, vec![lens])?;
        let surface = stage.open(app, 2, area)?;
        *slot = Some(Run {
            owner: "shot".into(),
            token: 2,
            board: board.clone(),
            panel: Some((area, area)),
            stage,
            dir: PathBuf::new(),
            worker: None,
        });
        surface
    };
    let start = Instant::now();
    while !board.stage_ready.load(SeqCst) {
        if board.stage_error.load(SeqCst) || start.elapsed() > Duration::from_secs(8) {
            return Err("preview not ready".into());
        }
        thread::sleep(Duration::from_millis(25))
    }

    let initial = hits(&sheet);
    board.live.lock().unwrap().info.phase = "recording";
    let command = |kind: &str| {
        tauri::async_runtime::block_on(recording_op(app.clone(), dock.clone(), 2, kind.into()))
    };
    command("status")?;
    verify_menu(("暂停录屏", true, "停止录屏", true))?;
    command("pause")?;
    verify_menu(("继续录屏", true, "停止录屏", true))?;
    command("resume")?;
    verify_menu(("暂停录屏", true, "停止录屏", true))?;
    eprintln!("native controls: countdown / recording / paused / resumed");
    let brush =
        serde_json::from_value(serde_json::json!({"tool":"rect","color":"#00ff00","size":4}))
            .unwrap();
    tauri::async_runtime::block_on(stage::recording_brush(
        app.clone(),
        dock.clone(),
        2,
        Some(brush),
        "set".into(),
    ))?;
    thread::sleep(Duration::from_millis(160));
    // Synthetic DOM pixels depend on a successful IPC switch to writing mode.
    surface.eval(r#"const canvas=document.querySelector('.rec-stage[data-writing="true"]>canvas');
    if (canvas) { const ctx=canvas.getContext("2d"); ctx.fillStyle='#00ff00'; ctx.fillRect(canvas.width*.4,canvas.height*.4,canvas.width*.2,canvas.height*.2); }"#).map_err(|e|e.to_string())?;
    thread::sleep(Duration::from_millis(350));
    if platform::bounds(&sheet)? != area || !sheet.is_visible().unwrap_or(false) {
        return Err("test sheet unavailable".into());
    }
    let writing = hits(&surface);
    let mut source = platform::RecordSource::new(area, 24, false, false)?;
    let (w, _, pixels) = source.frame()?;
    let pixel = |x: usize, y: usize| &pixels[4 * (w * y + x)..4 * (w * y + x) + 3];
    let blue = |p: &[u8]| p[0] > 140 && p[1] < 115 && p[2] < 60;
    let camera = pixel(272, 132);
    let ink = pixel(160, 90);
    let visible = camera[2] > 200 && camera[1] < 80 && camera[0] < 80;
    let marked = ink[1] > 205 && ink[0] < 55 && ink[2] < 55;
    let excluded = blue(pixel(44, 35));
    let clean = blue(pixel(51, 148));
    eprintln!("GDI camera={visible} ink={marked} toolbar_excluded={excluded} background={clean}");
    surface.eval(r#"document.querySelector('.rec-stage>canvas').dispatchEvent(new PointerEvent('pointerdown',{button:2,bubbles:true}))"#).map_err(|e|e.to_string())?;
    thread::sleep(Duration::from_millis(180));
    let restored = hits(&sheet);
    eprintln!("pointer passthrough={initial} drawing={writing} restored={restored}");
    let (tx, rx) = std::sync::mpsc::sync_channel(1);
    tauri::Listener::once(app, "ink-idle-2", move |_| {
        let _ = tx.try_send(());
    });
    let mut slot = st.recording.lock().unwrap();
    let run = slot.as_mut().unwrap();
    run.stage.close(&dock, 2);
    platform::record_panel(&dock, area, toolbar, false)?;
    if run.stage.brush.is_some() {
        return Err("right-click did not leave drawing".into());
    }
    if !initial || !writing || !restored {
        return Err("hit testing failed".into());
    }
    if !visible || !marked || !excluded || !clean {
        return Err("unexpected composition".into());
    }
    // Keep through the native command without depending on a final UI status.
    // Only synthetic video in this isolated directory can become a draft.
    let base = tempfile::tempdir().map_err(|e| e.to_string())?;
    let dir = base.path().join("take-synthetic");
    fs::create_dir(&dir).map_err(|e| e.to_string())?;
    fs::write(dir.join(META), serde_json::to_vec(&opts).unwrap()).map_err(|e| e.to_string())?;
    let mut writer = encode::Writer::open(&dir, 64, 64, 24)?;
    for _ in 0..12 {
        writer.frame(&[30, 40, 220, 255].repeat(64 * 64))?;
    }
    let b = board.clone();
    let temp = dir.clone();
    run.dir = dir.clone();
    run.worker = Some(thread::spawn(move || {
        let deadline = Instant::now() + Duration::from_secs(4);
        while b.snapshot().phase != "stopping" {
            if Instant::now() > deadline || b.abort.load(SeqCst) {
                return;
            }
            thread::sleep(Duration::from_millis(5));
        }
        writer.end().unwrap();
        review(&temp, &b).unwrap();
    }));
    drop(slot);
    command("keep")?;
    rx.recv_timeout(Duration::from_secs(2))
        .map_err(|_| "no stage shutdown acknowledgment")?;
    let start = Instant::now();
    while app.get_webview_window("ink-2").is_some() {
        if start.elapsed() > Duration::from_secs(2) {
            return Err("retired stage still present".into());
        }
        thread::sleep(Duration::from_millis(20));
    }
    eprintln!("native stage: stopped frame requests and retired the window");
    verify_menu(("暂停录屏", false, "停止录屏", false))?;
    if st.recording.lock().unwrap().is_some()
        || drafts::list(base.path())?.len() != 1
        || !drafts::cached_preview(&dir).is_some_and(|ms| ms.abs_diff(500) < 45)
    {
        return Err("draft was not finalized on keep".into());
    }
    eprintln!("native keep: encoder flushed and 500ms playable draft recovered");
    Ok(())
}

#[test]
#[ignore = "briefly shows generated color patches in a 320 x 180 test window"]
fn native_stage() {
    let path =
        std::env::var_os("AZ_UI_ROOT").expect("Set AZ_UI_ROOT to the absolute UI test directory");
    let mut context = tauri::generate_context!();
    context.config_mut().build.dev_url = None;
    context.config_mut().identifier = "com.azi36.azscreen.stage-test".into();
    context.set_assets(Box::new(Assets(
        PathBuf::from(path).canonicalize().unwrap(),
    )));
    let app = tauri::Builder::default()
        .any_thread()
        .manage(Status::default())
        .invoke_handler(tauri::generate_handler![
            stage::recording_stage,
            camera::recording_lens
        ])
        .setup(|app| {
            let app = app.handle().clone();
            thread::spawn(move || {
                let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| probe(&app)));
                if let Ok(Err(ref msg)) = result {
                    eprintln!("{msg}")
                }
                app.exit(if matches!(result, Ok(Ok(()))) { 0 } else { 1 });
            });
            Ok(())
        })
        .build(context)
        .unwrap();
    assert_eq!(app.run_return(|_, _| {}), 0)
}
