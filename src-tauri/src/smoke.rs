//! Explicit, hidden test build. Only timing, dimensions and error status reach stdout.
//! The test never sends a frame to the clipboard or filesystem.
use super::*;
use std::time::Instant;
static BEGIN: Mutex<Option<Instant>> = Mutex::new(None);
static RUNS: AtomicUsize = AtomicUsize::new(0);
pub fn on() -> bool {
    std::env::var("AZ_SCREEN_SMOKE").as_deref() == Ok("1")
}
pub fn fail(msg: &str) -> ! {
    eprintln!("SMOKE ERROR {msg}");
    std::process::exit(1)
}
fn trigger(app: AppHandle) {
    *BEGIN.lock().unwrap() = Some(Instant::now());
    launch(&app, "capture".into());
}
pub fn start(app: &AppHandle) -> tauri::Result<()> {
    use tauri_plugin_global_shortcut::GlobalShortcutExt;
    settings::init(app);
    let registered = app.state::<Status>().prefs.lock().unwrap().clone();
    println!(
        "HOTKEYS active={} fallback_notices={}",
        registered.keys.iter().filter(|k| !k.is_empty()).count(),
        registered.notices.len()
    );
    app.global_shortcut()
        .unregister_all()
        .expect("unable to release temporary test shortcuts");
    tray(app)?;
    drop(app.remove_tray_by_id("azscreen"));
    println!("TRAY READY");
    let w = overlay(app, "shot", false)?;
    w.eval("window.addEventListener('error', e => console.error(e.message))")?;
    let app = app.clone();
    thread::spawn(move || {
        thread::sleep(Duration::from_millis(1400));
        trigger(app)
    });
    thread::spawn(|| {
        thread::sleep(Duration::from_secs(120));
        fail("timeout")
    });
    Ok(())
}
pub fn ready(w: &View, id: u64, pin: bool) -> Result<(), String> {
    let app = w.app_handle().clone();
    if pin {
        println!("PIN READY");
        w.eval("window.dispatchEvent(new KeyboardEvent('keydown',{key:'c',ctrlKey:true}))")
            .map_err(|e| e.to_string())?;
    } else {
        let elapsed = BEGIN.lock().unwrap().unwrap().elapsed().as_millis();
        let scene = app
            .state::<Status>()
            .scenes
            .lock()
            .unwrap()
            .get("shot")
            .cloned()
            .unwrap();
        println!(
            "SHOT id={id} {}x{} grab={}ms editor={}ms",
            scene.bounds.w, scene.bounds.h, scene.capture_ms, elapsed
        );
        if RUNS.fetch_add(1, SeqCst) < 100 {
            w.eval("window.dispatchEvent(new KeyboardEvent('keydown',{key:'a',ctrlKey:true}));window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}));").map_err(|e|e.to_string())?;
            thread::spawn(move || {
                for _ in 0..500 {
                    thread::sleep(Duration::from_millis(5));
                    if !app
                        .state::<Status>()
                        .scenes
                        .lock()
                        .unwrap()
                        .contains_key("shot")
                    {
                        trigger(app);
                        return;
                    }
                }
                fail("dismiss timeout");
            });
        } else {
            w.eval("window.dispatchEvent(new KeyboardEvent('keydown',{key:'a',ctrlKey:true}));window.dispatchEvent(new KeyboardEvent('keydown',{key:'t',ctrlKey:true}));").map_err(|e|e.to_string())?;
        }
    }
    Ok(())
}
pub fn copied(img: &image::RgbaImage) -> ! {
    if img.width() == 0 || img.height() == 0 {
        fail("empty image")
    }
    println!(
        "PASS native capture -> editor -> pin -> copy decoder ({}x{})",
        img.width(),
        img.height()
    );
    std::process::exit(0)
}
