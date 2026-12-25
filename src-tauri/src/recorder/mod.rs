//! A single explicitly started take owns the capture worker and its media.
//! The webview issues transport commands, never polls for raw video frames.
pub mod camera;
mod drafts;
mod encode;
pub mod keys;
pub mod media;
mod sound;
mod space;
pub mod stage;
#[cfg(all(test, windows, feature = "smoke"))]
mod stage_test;
use crate::{hide_other_shots, is_shot, platform, Rect, Status, View};
use encode::{Edit, CHANNELS, PREVIEW, VIDEO};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering::SeqCst},
        Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager};
type Result<T> = std::result::Result<T, String>;
const META: &str = "az-take-v1.json";
const MAX_MS: u64 = 4 * 60 * 60 * 1000;
#[derive(Debug, Serialize, Deserialize, Clone, Copy)]
pub struct Options {
    fps: u32,
    delay: u32,
    cursor: bool,
    audio: [bool; 2],
    quick: bool,
    #[serde(default)]
    keys: bool,
}
impl Options {
    fn validate(self) -> Result<Self> {
        if ![5, 16, 24, 30, 60].contains(&self.fps) || ![0, 1, 2, 3, 5, 10].contains(&self.delay) {
            Err("帧率或录制延迟无效".into())
        } else {
            Ok(self)
        }
    }
}
#[derive(Serialize, Clone)]
pub struct Info {
    token: u64,
    phase: &'static str,
    ms: u64,
    remaining: u32,
    width: usize,
    height: usize,
    progress: u64,
    options: Options,
    hints_enabled: bool,
    hint: Option<String>,
    warning: String,
}
#[derive(Default)]
struct Clock {
    total: Duration,
    started: Option<Instant>,
}
impl Clock {
    fn elapsed(&self, now: Instant) -> Duration {
        self.total
            + self
                .started
                .map_or(Duration::ZERO, |at| now.saturating_duration_since(at))
    }
    fn pause(&mut self, now: Instant) {
        self.total = self.elapsed(now);
        self.started = None
    }
    fn play(&mut self, now: Instant) {
        self.started.get_or_insert(now);
    }
}
struct Live {
    info: Info,
    clock: Clock,
    hints: keys::Timeline,
}
struct Board {
    live: Mutex<Live>,
    abort: AtomicBool,
    stage_ready: AtomicBool,
    stage_error: AtomicBool,
    progress: AtomicU64,
}
impl Board {
    fn new(token: u64, options: Options) -> Self {
        let info = Info {
            token,
            phase: if options.delay > 0 {
                "countdown"
            } else {
                "starting"
            },
            remaining: options.delay,
            options,
            hints_enabled: options.keys,
            hint: None,
            ms: 0,
            width: 0,
            height: 0,
            progress: 0,
            warning: String::new(),
        };
        Self {
            live: Mutex::new(Live {
                info,
                clock: Clock::default(),
                hints: keys::Timeline::default(),
            }),
            abort: AtomicBool::new(false),
            stage_ready: AtomicBool::new(true),
            stage_error: AtomicBool::new(false),
            progress: AtomicU64::new(0),
        }
    }
    fn snapshot(&self) -> Info {
        let live = self.live.lock().unwrap();
        let mut info = live.info.clone();
        if matches!(info.phase, "recording" | "paused" | "stopping") {
            info.ms = live.clock.elapsed(Instant::now()).as_millis() as u64;
        }
        if info.hints_enabled && info.phase == "recording" {
            info.hint = live.hints.latest(info.ms)
        }
        info.progress = self.progress.load(SeqCst);
        info
    }
    fn sample_time(&self) -> Option<u64> {
        let live = self.live.lock().unwrap();
        (live.info.phase == "recording")
            .then(|| (live.clock.elapsed(Instant::now()).as_micros() * 48 / 1000) as u64)
    }
    fn audio_window(&self, rate: u32) -> Option<(u64, usize)> {
        let live = self.live.lock().unwrap();
        if live.info.phase != "recording" {
            return None;
        }
        let now = Instant::now();
        let since = now.saturating_duration_since(live.clock.started?);
        let frames = (since.as_nanos() * rate as u128 / 1_000_000_000) as usize;
        Some((
            (live.clock.elapsed(now).as_micros() * 48 / 1000) as u64,
            frames,
        ))
    }
    fn transport(&self, kind: &str) -> Result<()> {
        let mut live = self.live.lock().unwrap();
        let now = Instant::now();
        match (kind, live.info.phase) {
            ("pause", "recording") => {
                live.hints.reset();
                live.clock.pause(now);
                live.info.phase = "paused";
            }
            ("resume", "paused") => {
                live.clock.play(now);
                live.info.phase = "recording";
            }
            ("stop", "recording" | "paused") => {
                live.clock.pause(now);
                live.info.phase = "stopping";
            }
            ("cancel", "exporting") => {
                self.abort.store(true, SeqCst);
            }
            ("toggle-keys", "recording" | "paused") if live.info.options.keys => {
                live.info.hints_enabled = !live.info.hints_enabled;
                live.hints.reset();
            }
            ("status", _) => {}
            _ => return Err("录制状态已改变，请重试".into()),
        }
        Ok(())
    }
}
pub struct Run {
    owner: String,
    token: u64,
    dir: PathBuf,
    panel: Option<(Rect, Rect)>,
    stage: stage::Stage,
    board: Arc<Board>,
    worker: Option<thread::JoinHandle<()>>,
}
fn root(app: &AppHandle) -> Result<PathBuf> {
    app.path()
        .app_local_data_dir()
        .map(|d| d.join("recordings"))
        .map_err(|e| e.to_string())
}
fn remove(dir: &Path) -> Result<()> {
    // Never traverse a directory or delete an unknown file during recovery.
    for file in [
        VIDEO,
        PREVIEW,
        CHANNELS[0],
        CHANNELS[1],
        keys::CAPTIONS,
        META,
    ] {
        match fs::remove_file(dir.join(file)) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.to_string()),
            _ => {}
        }
    }
    let _ = fs::remove_dir(dir);
    Ok(())
}
#[tauri::command]
pub async fn recording_drafts(app: AppHandle, window: View) -> Result<Vec<drafts::Draft>> {
    if window.label() != "main" {
        return Err("只能在工作台查看录制".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let st = app.state::<Status>();
        if st.recording.lock().unwrap().is_some() {
            return Ok(vec![]);
        }
        let drafts = drafts::list(&root(&app)?)?;
        if st.recording.lock().unwrap().is_some() {
            return Ok(vec![]);
        }
        Ok(drafts)
    })
    .await
    .map_err(|e| e.to_string())?
}
fn review(dir: &Path, board: &Board) -> Result<()> {
    let ms = encode::preview(dir)?;
    prepare_review(dir, board, ms)
}
// An existing preview is already a complete remux. A kept draft can use it
// directly even if the cache disk no longer has room for another full copy.
fn prepare_review(dir: &Path, board: &Board, ms: u64) -> Result<()> {
    let mut live = board.live.lock().unwrap();
    for (i, name) in CHANNELS.iter().enumerate() {
        if live.info.options.audio[i] && sound::seal(&dir.join(name), ms).is_err() {
            live.info.options.audio[i] = false;
            live.info.warning = "部分音轨无法读取，请检查回放后再保存".into();
        }
    }
    live.info.ms = ms;
    live.info.phase = "review";
    Ok(())
}

fn capture(dir: &Path, area: Rect, displays: &[Rect], board: &Arc<Board>) -> Result<()> {
    let opts = board.snapshot().options;
    #[cfg(target_os = "macos")]
    if opts.audio[1] && !platform::request_mic() {
        return Err("请在系统设置中允许麦克风，或关闭麦克风录制".into());
    }
    if board.abort.load(SeqCst) {
        return Ok(());
    }
    let mut audio: [Option<sound::Audio>; 2] = [None, None];
    for (i, track) in audio.iter_mut().enumerate() {
        if opts.audio[i] {
            *track = Some(sound::Audio::new(dir, i, board.clone())?);
        }
    }
    if board.abort.load(SeqCst) {
        return Ok(());
    }
    let source = platform::RecordSource::new(area, opts.fps, opts.cursor, opts.audio[0])?;
    record_frames(dir, source, audio, board, || {
        let current = platform::displays();
        displays.iter().all(|d| current.contains(d))
    })
}
trait FrameStream {
    fn read(&mut self) -> Result<(usize, usize, &[u8])>;
    #[cfg(target_os = "macos")]
    fn sound(&self) -> Vec<i16> {
        vec![]
    }
}
impl FrameStream for platform::RecordSource {
    fn read(&mut self) -> Result<(usize, usize, &[u8])> {
        self.frame()
    }
    #[cfg(target_os = "macos")]
    fn sound(&self) -> Vec<i16> {
        self.audio()
    }
}
fn record_frames(
    dir: &Path,
    mut source: impl FrameStream,
    mut audio: [Option<sound::Audio>; 2],
    board: &Board,
    layout_ok: impl Fn() -> bool,
) -> Result<()> {
    let opts = board.snapshot().options;
    let (w, h, _) = source.read()?;
    if w.max(h) > 8192 || w * h > 16 * 1024 * 1024 {
        return Err("录制画面过大，请缩小选区".into());
    }
    let mut writer = encode::Writer::open(dir, w, h, opts.fps)?;
    let mut next_check = Instant::now();
    let mut next_space = next_check + Duration::from_secs(2);
    let mut frames = 0u64;
    let mut next_keys = Instant::now();
    #[cfg(target_os = "macos")]
    if opts.audio[0] {
        let _ = source.sound();
    }
    {
        let mut live = board.live.lock().unwrap();
        if board.abort.load(SeqCst) {
            return Ok(());
        }
        if board.stage_error.load(SeqCst) {
            return Err("演示画面已中断".into());
        }
        live.info.width = w;
        live.info.height = h;
        live.info.phase = "recording";
        live.clock.play(Instant::now());
    }
    let result = (|| {
        loop {
            if board.abort.load(SeqCst) {
                return Ok(());
            }
            let now = Instant::now();
            if now >= next_check {
                if !layout_ok() {
                    return Err("显示器布局改变，已中断录制".into());
                }
                next_check = now + Duration::from_millis(500);
            }
            if now >= next_space {
                space::recording(dir)?;
                next_space = now + Duration::from_secs(2);
            }
            let (phase, elapsed) = {
                let live = board.live.lock().unwrap();
                (live.info.phase, live.clock.elapsed(now))
            };
            #[cfg(target_os = "macos")]
            if let Some(t) = audio[0].as_mut() {
                let data = source.sound();
                if let Some((at, n)) = board.audio_window(48_000) {
                    let start = data.len().saturating_sub(n * 2);
                    t.system(data[start..].to_vec(), at)?
                }
            }
            for t in audio.iter_mut().flatten() {
                t.drain()?
            }
            if phase == "stopping" {
                break;
            }
            if phase == "paused" {
                thread::sleep(Duration::from_millis(16));
                continue;
            }
            if elapsed.as_millis() >= MAX_MS as u128 {
                return Err("单次录制达到四小时，已停止".into());
            }
            if opts.keys && now >= next_keys {
                keys::sample(board);
                next_keys = now + Duration::from_millis(12);
            }
            let due = (elapsed.as_nanos() * opts.fps as u128 / 1_000_000_000) as u64 + 1;
            if due <= frames {
                thread::sleep(Duration::from_millis(3));
                continue;
            }
            if due - frames > 2 * opts.fps as u64 + 2 {
                return Err("设备无法跟上所选帧率，已停止。请降低帧率或缩小选区".into());
            }
            let (width, height, pixels) = source.read()?;
            if width != w || height != h {
                return Err("画面尺寸改变，已停止录制".into());
            }
            if board.sample_time().is_none() {
                continue;
            }
            // Capture follows the unpaused monotonic clock. If a frame is
            // late, repeat a sample without growing an in-memory frame queue.
            while frames < due {
                writer.frame(pixels)?;
                frames += 1;
            }
        }
        Ok(())
    })();
    drop(audio);
    drop(source);
    if board.abort.load(SeqCst) {
        return Ok(());
    }
    let end = writer.end();
    result.and(end)
}
fn work(dir: &Path, area: Rect, displays: &[Rect], board: &Arc<Board>) -> Result<()> {
    let loading = Instant::now();
    while !board.stage_ready.load(SeqCst) {
        if board.abort.load(SeqCst) {
            return Ok(());
        }
        if board.stage_error.load(SeqCst) || loading.elapsed() > Duration::from_secs(10) {
            return Err("摄像头预览未就绪，请重新选择设备".into());
        }
        thread::sleep(Duration::from_millis(20));
    }
    let until = Instant::now() + Duration::from_secs(board.snapshot().options.delay as u64);
    while Instant::now() < until {
        if board.abort.load(SeqCst) {
            return Ok(());
        }
        board.live.lock().unwrap().info.remaining =
            until.saturating_duration_since(Instant::now()).as_secs() as u32 + 1;
        thread::sleep(Duration::from_millis(40));
    }
    if board.abort.load(SeqCst) {
        return Ok(());
    }
    board.live.lock().unwrap().info.phase = "starting";
    if board.stage_error.load(SeqCst) {
        return Err("摄像头已断开".into());
    }
    let result = capture(dir, area, displays, board);
    if board.abort.load(SeqCst) {
        return Ok(());
    }
    {
        let mut live = board.live.lock().unwrap();
        live.clock.pause(Instant::now());
        live.info.phase = "stopping";
        if let Err(e) = result {
            if !dir.join(VIDEO).is_file() {
                return Err(e);
            }
            live.info.warning = e;
            live.info.options.quick = false;
        }
    }
    review(dir, board)
}
fn fail(board: &Board, message: String) {
    let mut live = board.live.lock().unwrap();
    if live.info.warning.is_empty() {
        live.info.warning = message
    }
    live.info.phase = "failed";
}
impl Run {
    fn restore(&mut self, w: &View) -> Result<()> {
        if let Some((area, full)) = self.panel {
            self.stage.close(w, self.token);
            platform::record_panel(w, area, full, false)?;
            let _ = w.set_focus();
            self.panel = None;
        }
        Ok(())
    }
}
pub fn route(app: &AppHandle, kind: &str) -> bool {
    if !matches!(
        kind,
        "capture" | "delay" | "repeat" | "quit" | "record-stop" | "record-pause"
    ) {
        return false;
    }
    let st = app.state::<Status>();
    // Menu and shortcut callbacks run on the UI thread. Never block it behind
    // native window restoration, and don't swallow a click during a status read.
    let guard = match st.recording.try_lock() {
        Ok(g) => g,
        Err(std::sync::TryLockError::WouldBlock) => {
            let app = app.clone();
            let action = kind.to_owned();
            thread::spawn(move || {
                let state = app.state::<Status>();
                let guard = state.recording.lock().unwrap();
                if let Some(r) = guard.as_ref() {
                    let owner = r.owner.clone();
                    let phase = r.board.snapshot().phase;
                    drop(guard);
                    send_control(&app, &owner, phase, &action);
                } else if action == "quit" {
                    drop(guard);
                    app.exit(0);
                }
            });
            return true;
        }
        Err(_) => return false,
    };
    let Some(run) = guard.as_ref() else {
        return false;
    };
    let phase = run.board.snapshot().phase;
    let owner = run.owner.clone();
    drop(guard);
    send_control(app, &owner, phase, kind);
    true
}
fn send_control(app: &AppHandle, owner: &str, phase: &str, kind: &str) {
    if kind == "record-pause" && !matches!(phase, "recording" | "paused") {
        return;
    }
    if let Some(w) = app.get_webview_window(owner) {
        if phase == "review" || phase == "failed" || kind == "quit" {
            let _ = w.show();
            let _ = w.set_focus();
        }
        let _ = w.emit("record-control", kind);
    }
}
fn current<'a>(slot: &'a mut Option<Run>, window: &View, token: u64) -> Result<&'a mut Run> {
    slot.as_mut()
        .filter(|r| r.token == token && r.owner == window.label())
        .ok_or("expired".into())
}

#[tauri::command]
pub async fn recording_begin(
    app: AppHandle,
    window: View,
    id: u64,
    area: Rect,
    dock: Rect,
    options: Options,
    lenses: Option<Vec<stage::Lens>>,
) -> Result<Info> {
    tauri::async_runtime::spawn_blocking(move || {
        let st = app.state::<Status>();
        let label = window.label().to_owned();
        if !is_shot(&label) {
            return Err("请先框选录屏区域".into());
        }
        if st.scroll.lock().unwrap().is_some() {
            return Err("请先结束当前长截图".into());
        }
        let mut slot = st.recording.lock().unwrap();
        if slot.is_some() {
            return Err("已有录制正在处理".into());
        }
        st.check(&window, id)?;
        let options = options.validate()?;
        if options.keys && !keys::access(false) {
            return Err("请在系统设置中允许输入监控，或关闭按键显示".into());
        }
        let (full, displays) = {
            let scenes = st.scenes.lock().unwrap();
            let s = scenes.get(&label).filter(|s| s.id == id).ok_or("expired")?;
            (s.bounds, s.displays.clone())
        };
        let current_displays = platform::displays();
        if area.w < 32
            || area.h < 32
            || !displays
                .iter()
                .any(|d| d.intersection(area) == Some(area) && d.intersection(dock) == Some(dock))
            || dock.w < 100
            || dock.h < 32
            || dock.h > 400
            || !displays.iter().all(|d| current_displays.contains(d))
        {
            return Err("请在同一显示器内框选至少 32 × 32 的区域".into());
        }
        hide_other_shots(&app, &label);
        let lenses = lenses.unwrap_or_default();
        let ids: Vec<_> = lenses.iter().map(|l| l.device).collect();
        let mut stage = stage::Stage::new(id, lenses)?;
        st.cameras.lock().unwrap().check(id, &ids)?;
        let base = root(&app)?;
        fs::create_dir_all(&base).map_err(|e| e.to_string())?;
        space::before_start(&base, &options)?;
        let temp = tempfile::Builder::new()
            .prefix("take-")
            .tempdir_in(base)
            .map_err(|e| e.to_string())?;
        fs::write(
            temp.path().join(META),
            serde_json::to_vec(&options).map_err(|e| e.to_string())?,
        )
        .map_err(|e| e.to_string())?;
        if let Err(e) = platform::record_panel(&window, area, dock, true) {
            let _ = platform::record_panel(&window, area, full, false);
            return Err(e);
        }
        let token = st.next();
        let board = Arc::new(Board::new(token, options));
        if !ids.is_empty() {
            board.stage_ready.store(false, SeqCst);
            if let Err(e) = stage.open(&app, token, area) {
                let _ = platform::record_panel(&window, area, full, false);
                return Err(e);
            }
        }
        let dir = temp.keep();
        let (b, p) = (board.clone(), dir.clone());
        let app = app.clone();
        let worker = thread::spawn(move || {
            match std::panic::catch_unwind(|| work(&p, area, &displays, &b)) {
                Ok(Err(e)) => fail(&b, e),
                Err(_) => fail(&b, "录制意外中断，请尝试从工作台恢复已录内容".into()),
                Ok(Ok(())) => {}
            }
            app.state::<Status>().cameras.lock().unwrap().release(id);
        });
        let info = board.snapshot();
        st.remember_area(&label, id, area);
        crate::sync_record_menu(window.app_handle(), info.phase);
        *slot = Some(Run {
            owner: label,
            token,
            dir,
            panel: Some((area, full)),
            stage,
            board,
            worker: Some(worker),
        });
        Ok(info)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn recording_op(
    app: AppHandle,
    window: View,
    token: u64,
    kind: String,
) -> Result<Option<Info>> {
    tauri::async_runtime::spawn_blocking(move || {
        let st = app.state::<Status>();
        let mut slot = st.recording.lock().unwrap();
        let r = current(&mut slot, &window, token)?;
        let quit = matches!(kind.as_str(), "keep-quit" | "close-quit");
        let keep = matches!(kind.as_str(), "keep" | "keep-quit");
        if keep || matches!(kind.as_str(), "close" | "close-quit") {
            if r.board.snapshot().phase == "exporting" {
                return Err("请等待导出结束或取消导出".into());
            }
            // A kept recording must flush the encoder just like a normal stop.
            if keep {
                let mut live = r.board.live.lock().unwrap();
                if matches!(live.info.phase, "recording" | "paused") {
                    live.clock.pause(Instant::now());
                    live.info.phase = "stopping";
                } else if matches!(live.info.phase, "starting" | "countdown") {
                    return Err("录制还未开始，请重试或取消录制".into());
                }
            } else {
                r.board.abort.store(true, SeqCst);
            }
            if let Some(worker) = r.worker.take() {
                let _ = worker.join();
            }
            r.restore(&window)?;
            if !keep {
                remove(&r.dir)?;
            } else if !r.dir.join(VIDEO).metadata().is_ok_and(|m| m.len() > 0) {
                return Err("没有可保留的画面，请选择放弃并返回".into());
            }
            *slot = None;
            crate::sync_record_menu(&app, "closed");
            drop(slot);
            if quit {
                app.exit(0);
            }
            return Ok(None);
        }
        r.board.transport(&kind)?;
        let info = r.board.snapshot();
        crate::sync_record_menu(&app, info.phase);
        if info.phase == "stopping" {
            r.stage.close(&window, r.token)
        }
        if matches!(info.phase, "review" | "failed") {
            r.restore(&window)?;
        }
        Ok(Some(info))
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn recording_recover(
    app: AppHandle,
    window: View,
    kind: String,
    id: String,
) -> Result<Option<Info>> {
    tauri::async_runtime::spawn_blocking(move || {
        if window.label() != "main" {
            return Err("只能在工作台恢复录制".into());
        }
        let st = app.state::<Status>();
        let mut slot = st.recording.lock().unwrap();
        if slot.is_some() {
            return Err("请先处理当前录制".into());
        }
        let (dir, mut opts) = drafts::resolve(&root(&app)?, &id)?;
        match kind.as_str() {
            "discard" => {
                remove(&dir)?;
                return Ok(None);
            }
            "open" => {}
            _ => return Err("无效的恢复操作".into()),
        }
        let _ = fs::remove_file(dir.join(keys::CAPTIONS));
        opts.quick = false;
        opts.keys = false;
        let token = st.next();
        let board = Arc::new(Board::new(token, opts));
        if let Some(ms) = drafts::cached_preview(&dir) {
            prepare_review(&dir, &board, ms)?;
        } else {
            review(&dir, &board)?;
        }
        let info = board.snapshot();
        *slot = Some(Run {
            owner: "main".into(),
            token,
            dir,
            panel: None,
            stage: stage::Stage::default(),
            board,
            worker: None,
        });
        Ok(Some(info))
    })
    .await
    .map_err(|e| e.to_string())?
}
fn output_path(folder: &Path, format: &str, mode: &str) -> Result<Option<(PathBuf, bool)>> {
    let now = time::OffsetDateTime::now_local().unwrap_or_else(|_| time::OffsetDateTime::now_utc());
    let name = format!(
        "Az-Screen-{:04}{:02}{:02}-{:02}{:02}{:02}",
        now.year(),
        now.month() as u8,
        now.day(),
        now.hour(),
        now.minute(),
        now.second()
    );
    if mode == "save" {
        let Some(mut path) = rfd::FileDialog::new()
            .set_title("保存录屏")
            .add_filter(format.to_uppercase(), &[format])
            .set_directory(folder)
            .set_file_name(format!("{name}.{format}"))
            .save_file()
        else {
            return Ok(None);
        };
        let explicit = path.extension().is_some();
        if !explicit {
            path.set_extension(format);
        }
        if !path
            .extension()
            .is_some_and(|s| s.eq_ignore_ascii_case(format))
        {
            return Err(format!("请选择 .{format} 文件"));
        }
        return Ok(Some((path, explicit)));
    }
    for i in 0..1000 {
        let suffix = if i > 0 {
            format!("-{i}")
        } else {
            String::new()
        };
        let path = folder.join(format!("{name}{suffix}.{format}"));
        if !path.exists() {
            return Ok(Some((path, false)));
        }
    }
    Err("文件重名，请另存为".into())
}

#[tauri::command]
pub async fn recording_export(
    app: AppHandle,
    window: View,
    token: u64,
    mode: String,
    edit: Edit,
    ticket: Option<u64>,
) -> Result<serde_json::Value> {
    tauri::async_runtime::spawn_blocking(move || {
        if !matches!(mode.as_str(), "save" | "quick" | "copy") {
            return Err("未知的导出操作".into());
        }
        let st = app.state::<Status>();
        let (dir, board, info) = {
            let mut slot = st.recording.lock().unwrap();
            let r = current(&mut slot, &window, token)?;
            let info = r.board.snapshot();
            if info.phase != "review" {
                return Err("录制尚未就绪".into());
            }
            edit.validate(info.ms)?;
            r.board.abort.store(false, SeqCst);
            r.board.progress.store(0, SeqCst);
            r.board.live.lock().unwrap().info.phase = "exporting";
            (r.dir.clone(), r.board.clone(), info)
        };
        let result = (|| {
            let folder = PathBuf::from(&st.prefs.lock().unwrap().folder);
            let top = is_shot(window.label()) && mode == "save";
            if top {
                let _ = window.set_always_on_top(false);
            }
            let path = output_path(&folder, &edit.format, &mode);
            if top {
                platform::restore_level(&window);
            }
            let Some((path, replace)) = path? else {
                return Ok(serde_json::Value::Null);
            };
            if path.starts_with(&dir) {
                return Err("请选择录制缓存以外的位置".into());
            }
            encode::export(&dir, &path, replace, &info.options, &edit, &board)?;
            let message = if mode == "copy" {
                match st.clipboard.claim(ticket.unwrap_or_default()) {
                    Ok(_guard) => match arboard::Clipboard::new()
                        .and_then(|mut c| c.set().file_list(&[&path]))
                    {
                        Ok(()) => "已复制文件",
                        Err(_) => "已保存，剪贴板暂不可用",
                    },
                    Err(e) if e == "expired" => "已保存，已保留较新的复制内容",
                    Err(_) => "已保存，未能复制",
                }
            } else {
                "已保存"
            };
            Ok(serde_json::json!({"path":path.display().to_string(),"message":message}))
        })();
        board.live.lock().unwrap().info.phase = "review";
        result
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;
    struct Pattern {
        count: Arc<AtomicUsize>,
        data: Vec<u8>,
    }
    impl FrameStream for Pattern {
        fn read(&mut self) -> Result<(usize, usize, &[u8])> {
            self.count.fetch_add(1, SeqCst);
            self.data[2] = self.data[2].wrapping_add(1);
            Ok((320, 180, &self.data))
        }
    }
    #[test]
    #[ignore = "end-to-end FFmpeg clock with synthetic pixels"]
    fn capture_loop_excludes_pause() {
        let dir = tempfile::tempdir().unwrap();
        let board = Arc::new(Board::new(
            1,
            Options {
                fps: 24,
                audio: [false, false],
                cursor: true,
                delay: 0,
                quick: false,
                keys: false,
            },
        ));
        let reads = Arc::new(AtomicUsize::new(0));
        let source = Pattern {
            count: reads.clone(),
            data: [120, 90, 64, 255].repeat(320 * 180),
        };
        let (b, d) = (board.clone(), dir.path().to_owned());
        let worker = thread::spawn(move || record_frames(&d, source, [None, None], &b, || true));
        let t = Instant::now();
        while reads.load(SeqCst) < 9 {
            if t.elapsed() > Duration::from_secs(6) {
                board.abort.store(true, SeqCst);
                panic!("frame clock did not start")
            }
            thread::sleep(Duration::from_millis(10));
        }
        board.transport("pause").unwrap();
        let frozen = board.snapshot().ms;
        thread::sleep(Duration::from_millis(40));
        let before = reads.load(SeqCst);
        thread::sleep(Duration::from_millis(300));
        assert_eq!(before, reads.load(SeqCst));
        assert_eq!(frozen, board.snapshot().ms);
        board.transport("resume").unwrap();
        thread::sleep(Duration::from_millis(450));
        board.transport("stop").unwrap();
        let expected = board.snapshot().ms;
        worker.join().unwrap().unwrap();
        review(dir.path(), &board).unwrap();
        let ms = board.snapshot().ms;
        eprintln!("paused 340ms, active {expected}ms, encoded {ms}ms");
        assert!(expected.abs_diff(ms) < 90);
        assert!(!dir.path().join(CHANNELS[0]).exists() && !dir.path().join(CHANNELS[1]).exists());
    }
    #[test]
    fn cleanup_keeps_unrelated_files() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path();
        for name in [
            META,
            VIDEO,
            PREVIEW,
            CHANNELS[0],
            CHANNELS[1],
            keys::CAPTIONS,
            "notes.txt",
        ] {
            fs::write(p.join(name), b"fixture").unwrap();
        }
        remove(p).unwrap();
        assert_eq!(fs::read(p.join("notes.txt")).unwrap(), b"fixture");
        assert!(!p.join(VIDEO).exists());
        assert!(!p.join(keys::CAPTIONS).exists());
    }
}
