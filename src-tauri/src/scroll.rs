//! Session-scoped scroll capture. The webview awaits each operation, so the
//! desktop can never build a queue of stale input or unprocessed frames.
use crate::{
    hide_other_shots, io, is_shot,
    platform::{self, ScrollSource},
    stitch::{Frame, Sheet},
    Rect, Status, View,
};
use serde_json::{json, Value};
use std::{
    fs::File,
    io::Write,
    path::PathBuf,
    sync::Arc,
    time::{Duration, Instant},
};
use tauri::{ipc::Response, AppHandle, Manager};
type Result<T> = std::result::Result<T, String>;

struct Export {
    prompted: bool,
    writer: png::StreamWriter<'static, File>,
    temp: tempfile::NamedTempFile,
    path: PathBuf,
    replace: bool,
    width: usize,
    height: usize,
    next: usize,
}
impl Export {
    fn open(path: PathBuf, replace: bool, (width, height): (usize, usize)) -> Result<Self> {
        let dir = path.parent().ok_or("无效目录")?;
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        let temp = tempfile::NamedTempFile::new_in(dir).map_err(|e| e.to_string())?;
        let file = temp.reopen().map_err(|e| e.to_string())?;
        let mut enc = png::Encoder::new(file, width as u32, height as u32);
        enc.set_color(png::ColorType::Rgba);
        enc.set_depth(png::BitDepth::Eight);
        enc.set_compression(png::Compression::Fast);
        let writer = enc
            .write_header()
            .and_then(|w| w.into_stream_writer())
            .map_err(|e| e.to_string())?;
        Ok(Self {
            writer,
            temp,
            path,
            replace,
            width,
            height,
            next: 0,
            prompted: false,
        })
    }
    fn write(&mut self, y: usize, rows: &[u8]) -> Result<()> {
        let stride = self.width * 4;
        if self.next != y
            || rows.is_empty()
            || !rows.len().is_multiple_of(stride)
            || y + rows.len() / stride > self.height
        {
            return Err("长图分段顺序或尺寸有误".into());
        }
        self.writer.write_all(rows).map_err(|e| e.to_string())?;
        self.next += rows.len() / stride;
        Ok(())
    }
    fn finish(self) -> Result<String> {
        if self.next != self.height {
            return Err("长图数据尚未写完".into());
        }
        self.writer.finish().map_err(|e| e.to_string())?;
        self.temp.as_file().sync_all().map_err(|e| e.to_string())?;
        if self.replace {
            self.temp.persist(&self.path)
        } else {
            self.temp.persist_noclobber(&self.path)
        }
        .map_err(|e| e.to_string())?;
        Ok(self.path.display().to_string())
    }
}
#[derive(Default)]
struct Auto {
    on: bool,
    armed: bool,
    waiting: bool,
    stalled: u8,
}
impl Auto {
    fn start(&mut self) {
        *self = Self {
            on: true,
            ..Default::default()
        }
    }
    fn stop(&mut self) {
        *self = Self::default()
    }
    fn advanced(&mut self, d: i32) -> Option<&'static str> {
        if !self.on {
            return None;
        }
        if d < 0 {
            self.stop();
            return Some("检测到反向滚动，已停止自动滚动");
        }
        if self.waiting && d == 0 {
            self.stalled += 1
        }
        if d > 0 {
            self.stalled = 0
        }
        self.waiting = false;
        if self.stalled >= 3 {
            self.stop();
            return Some("连续三次未移动，可能已到底。可手动继续或完成");
        }
        None
    }
}
pub struct Run {
    owner: String,
    id: u64,
    token: u64,
    full: Rect,
    area: Rect,
    displays: Vec<Rect>,
    source: Option<ScrollSource>,
    sheet: Sheet,
    previous: Option<Frame>,
    unstable: Option<Instant>,
    auto: Auto,
    sent: Instant,
    paused: bool,
    matched: bool,
    hint: String,
    export: Option<Export>,
}
fn grab(source: &ScrollSource, horizontal: bool) -> Result<Frame> {
    source.check()?;
    let tile = source.sample()?;
    Frame::new(
        tile.width,
        tile.height,
        Arc::unwrap_or_clone(tile.rgba),
        horizontal,
    )
}
impl Run {
    fn status(&self) -> Value {
        let s = &self.sheet;
        let (w, h) = s.size();
        json!({"token":self.token,"w":w,"h":h,"pos":s.pos(),"viewport":s.viewport(),
        "horizontal":s.horizontal,"revision":s.revision,"confidence":s.confidence,
        "finished":self.source.is_none(),"undo":s.can_undo(),"auto":self.auto.on,"paused":self.paused,"matched":self.matched,
        "hint":self.hint,"docked":cfg!(target_os="macos")})
    }
    fn pause(&mut self, hint: &str) {
        self.auto.stop();
        self.paused = true;
        self.previous = None;
        self.unstable = None;
        self.hint = hint.into();
    }
    fn tick(&mut self, st: &Status) -> Result<()> {
        if self.paused {
            return Ok(());
        }
        let current_displays = platform::displays();
        if !self.displays.iter().all(|d| current_displays.contains(d)) {
            return Err("显示器布局已改变，请保存已拼接部分或重新框选".into());
        }
        let source = self.source.as_ref().ok_or("采集已结束")?;
        let [x, y] = platform::cursor();
        if self.auto.on && self.auto.armed && !self.area.contains(x, y) {
            self.auto.stop();
            self.hint = "鼠标已移出选区，已停止自动滚动".into();
        }
        let next = grab(source, self.sheet.horizontal)?;
        let stable = self.previous.as_ref().is_some_and(|p| p.stable(&next));
        self.previous = Some(next.clone());
        if !stable {
            if self.unstable.get_or_insert_with(Instant::now).elapsed()
                > Duration::from_millis(2200)
            {
                return Err("画面持续变化，请等内容稳定后继续".into());
            }
            return Ok(());
        }
        self.unstable = None;
        if self.auto.waiting && self.sent.elapsed() < Duration::from_millis(320) {
            return Ok(());
        }
        let delta = self.sheet.push(next)?;
        self.matched = true;
        if delta != 0 {
            self.hint.clear()
        }
        if let Some(text) = self.auto.advanced(delta) {
            self.hint = text.into()
        }
        if self.auto.on {
            let [x, y] = platform::cursor();
            if !self.area.contains(x, y) {
                self.hint = "将鼠标移到选区内开始自动滚动".into();
                if self.sent.elapsed() > Duration::from_secs(8) {
                    self.auto.stop();
                    self.hint = "等待超时，已停止自动滚动".into()
                }
                return Ok(());
            }
            if st.active.load(std::sync::atomic::Ordering::SeqCst) != self.id
                || st.scroll_stop.load(std::sync::atomic::Ordering::SeqCst)
            {
                self.auto.stop();
                return Ok(());
            }
            source.wheel(x, y, self.sheet.horizontal)?;
            self.auto.armed = true;
            self.auto.waiting = true;
            self.sent = Instant::now();
            self.previous = None;
            self.hint.clear()
        }
        Ok(())
    }
    // The command can arrive between wheel delivery and the next poll. Wait
    // for a final stable pair without ever sending another input event.
    fn settle(&mut self) -> Result<()> {
        let waiting = self.auto.waiting;
        self.auto.stop();
        if self.paused {
            return Ok(());
        }
        let current_displays = platform::displays();
        if !self.displays.iter().all(|d| current_displays.contains(d)) {
            return Err("显示器布局已改变".into());
        }
        let source = self.source.as_ref().ok_or("采集已结束")?;
        let since = Instant::now();
        let mut prev = grab(source, self.sheet.horizontal)?;
        while since.elapsed() < Duration::from_millis(650) {
            std::thread::sleep(Duration::from_millis(68));
            let current = grab(source, self.sheet.horizontal)?;
            if (!waiting || self.sent.elapsed() >= Duration::from_millis(320))
                && prev.stable(&current)
            {
                self.sheet.push(current.clone())?;
                self.previous = Some(current);
                self.unstable = None;
                self.matched = true;
                return Ok(());
            }
            prev = current;
        }
        Err("画面仍在变化".into())
    }
    fn op(&mut self, kind: &str, edges: [usize; 2], st: &Status, window: &View) -> Result<()> {
        if self.source.is_none() {
            return Err("采集已结束".into());
        }
        if matches!(kind, "finish" | "start" | "end") {
            if let Err(reason) = self.settle() {
                self.matched = false;
                self.pause(&format!("{reason}。按 L 重试，或完成已拼接部分"));
                return Ok(());
            }
        }
        match kind {
            "sample" => {
                if let Err(err) = self.tick(st) {
                    self.matched = false;
                    self.pause(&err)
                }
            }
            "auto" => {
                if self.auto.on {
                    self.auto.stop();
                    self.hint.clear()
                } else {
                    self.paused = false;
                    self.sent = Instant::now();
                    self.previous = None;
                    self.auto.start();
                    st.scroll_stop
                        .store(false, std::sync::atomic::Ordering::SeqCst);
                    self.hint = "将鼠标移到选区内开始自动滚动".into()
                }
            }
            "pause" => {
                if self.paused {
                    self.paused = false;
                    self.hint.clear();
                    self.previous = None;
                } else {
                    self.pause("已暂停，按 L 继续")
                }
            }
            "undo" => {
                self.sheet.undo()?;
                self.matched = false;
                self.pause("已撤销一段。滚回上一屏后按 L 继续")
            }
            "start" | "end" => {
                if !self.matched {
                    return Err("请先恢复到已匹配的位置".into());
                }
                self.auto.stop();
                self.sheet.trim(kind == "start")?;
                self.hint = "已按当前视口裁剪".into()
            }
            "vertical" | "horizontal" => {
                self.auto.stop();
                let horizontal = kind == "horizontal";
                let frame = grab(self.source.as_ref().unwrap(), horizontal)?;
                let mut fresh = Sheet::new(frame, horizontal)?;
                fresh.revision = self.sheet.revision + 1;
                self.sheet = fresh;
                self.paused = false;
                self.matched = true;
                self.previous = None;
                self.unstable = None;
                self.hint.clear();
            }
            "finish" => {
                self.auto.stop();
                self.previous = None;
                let [first, last] = edges;
                if first.saturating_add(last) > self.sheet.viewport().saturating_sub(32) {
                    return Err("裁剪后请至少保留 32 像素的正文".into());
                }
                platform::reset_scroll(window, self.full)?;
                self.sheet.finish(first, last);
                self.source = None;
                let _ = window.set_focus();
            }
            _ => return Err("无效的长截图操作".into()),
        }
        Ok(())
    }
}
pub fn clear(app: &AppHandle, st: &Status) -> Result<()> {
    st.scroll_stop
        .store(true, std::sync::atomic::Ordering::SeqCst);
    let mut guard = st.scroll.lock().unwrap();
    if let Some(r) = guard.as_ref() {
        if r.source.is_some() {
            if let Some(w) = app.get_webview_window(&r.owner) {
                platform::reset_scroll(&w, r.full)?
            }
        }
    }
    *guard = None;
    Ok(())
}
fn with_run<T>(
    st: &Status,
    w: &View,
    id: u64,
    token: u64,
    op: impl FnOnce(&mut Run) -> Result<T>,
) -> Result<T> {
    st.check(w, id)?;
    let mut guard = st.scroll.lock().unwrap();
    let run = guard
        .as_mut()
        .filter(|s| s.id == id && s.token == token)
        .ok_or("expired")?;
    op(run)
}

#[tauri::command]
pub async fn scroll_start(
    window: View,
    app: AppHandle,
    id: u64,
    area: Rect,
    dock: Rect,
    horizontal: bool,
) -> Result<Value> {
    tauri::async_runtime::spawn_blocking(move || {
        let st = app.state::<Status>();
        let label = window.label().to_owned();
        if !is_shot(&label) {
            return Err("请从截图选区开始".into());
        }
        st.check(&window, id)?;
        if st.recording.lock().unwrap().is_some() {
            return Err("请先结束当前录屏".into());
        }
        let mut guard = st.scroll.lock().unwrap();
        if guard.is_some() {
            return Err("已有进行中的长截图".into());
        }
        let (full, displays) = {
            let scenes = st.scenes.lock().unwrap();
            let scene = scenes.get(&label).filter(|s| s.id == id).ok_or("expired")?;
            (scene.bounds, scene.displays.clone())
        };
        if !displays.iter().any(|d| d.intersection(area) == Some(area))
            || area.w < 48
            || area.h < 48
        {
            return Err("请在同一块显示器内框选至少 48 × 48 的滚动区域".into());
        }
        if dock.intersection(area).is_some()
            || full.intersection(dock) != Some(dock)
            || dock.w < 1
            || dock.h < 1
        {
            return Err("请在选区旁留出工具栏位置".into());
        }
        let current_displays = platform::displays();
        if !displays.iter().all(|d| current_displays.contains(d)) {
            return Err("显示器布局已变化，请重新截图".into());
        }
        hide_other_shots(&app, &label);
        let init = (|| {
            let source = ScrollSource::open(&window, full, area, dock)?;
            let first = grab(&source, horizontal)?;
            let sheet = Sheet::new(first, horizontal)?;
            st.check(&window, id)?;
            Ok::<_, String>((source, sheet))
        })();
        let (source, sheet) = match init {
            Ok(v) => v,
            Err(e) => {
                platform::reset_scroll(&window, full)?;
                return Err(e);
            }
        };
        let run = Run {
            owner: label,
            id,
            token: st.next(),
            full,
            displays,
            area,
            source: Some(source),
            sheet,
            auto: Auto::default(),
            sent: Instant::now(),
            paused: false,
            matched: true,
            hint: String::new(),
            previous: None,
            unstable: None,
            export: None,
        };
        let report = run.status();
        *guard = Some(run);
        Ok(report)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn scroll_op(
    window: View,
    app: AppHandle,
    id: u64,
    token: u64,
    kind: String,
    edges: Option<[usize; 2]>,
) -> Result<Value> {
    let st = app.state::<Status>();
    st.check(&window, id)?;
    if kind != "sample" {
        st.scroll_stop
            .store(true, std::sync::atomic::Ordering::SeqCst)
    }
    tauri::async_runtime::spawn_blocking(move || {
        let st = app.state::<Status>();
        let mut guard = st.scroll.lock().unwrap();
        let r = guard
            .as_mut()
            .filter(|r| r.id == id && r.token == token)
            .ok_or("expired")?;
        if kind == "cancel" {
            if r.source.is_some() {
                platform::reset_scroll(&window, r.full)?
            }
            *guard = None;
            let _ = window.set_focus();
            return Ok(Value::Null);
        }
        r.op(&kind, edges.unwrap_or_default(), &st, &window)?;
        if kind == "finish" && r.source.is_none() {
            st.remember_area(window.label(), id, r.area);
        }
        Ok(r.status())
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn scroll_preview(window: View, app: AppHandle, id: u64, token: u64) -> Result<Response> {
    tauri::async_runtime::spawn_blocking(move || {
        with_run(&app.state::<Status>(), &window, id, token, |r| {
            r.sheet.preview().map(Response::new)
        })
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn scroll_pixels(
    window: View,
    app: AppHandle,
    id: u64,
    token: u64,
    rect: Rect,
) -> Result<Response> {
    tauri::async_runtime::spawn_blocking(move || {
        with_run(&app.state::<Status>(), &window, id, token, |r| {
            if r.source.is_some() {
                return Err("请先停止采集".into());
            }
            r.sheet.rect(rect).map(Response::new)
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn scroll_save(
    window: View,
    app: AppHandle,
    id: u64,
    token: u64,
    kind: String,
) -> Result<String> {
    tauri::async_runtime::spawn_blocking(move || {
        let st = app.state::<Status>();
        if kind == "finish" || kind == "abort" {
            return with_run(&st, &window, id, token, |r| {
                let job = r.export.take();
                if kind == "abort" {
                    return Ok(String::new());
                }
                let job = job.ok_or("没有正在保存的长图")?;
                let prompted = job.prompted;
                let result = job.finish()?;
                if prompted {
                    *st.last_dir.lock().unwrap() = std::path::Path::new(&result)
                        .parent()
                        .map(std::path::Path::to_path_buf)
                }
                Ok(result)
            });
        }
        let prompt = kind == "save";
        with_run(&st, &window, id, token, |r| {
            if r.source.is_none() {
                Ok(())
            } else {
                Err("请先停止采集".into())
            }
        })?;
        if prompt {
            let _ = window.set_always_on_top(false);
        }
        let path = io::save_path(&app, prompt);
        if prompt {
            platform::restore_level(&window);
        }
        let Some((path, replace)) = path? else {
            return Ok(String::new());
        };
        with_run(&st, &window, id, token, |r| {
            let mut export = Export::open(path, replace, r.sheet.size())?;
            export.prompted = prompt;
            r.export = Some(export);
            Ok("ready".into())
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn scroll_write(
    window: View,
    app: AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<()> {
    let tauri::ipc::InvokeBody::Raw(raw) = request.body() else {
        return Err("无效的分段".into());
    };
    if raw.len() < 24 {
        return Err("分段数据不完整".into());
    }
    let field = |i| u64::from_le_bytes(raw[i..i + 8].try_into().unwrap());
    let (id, token, y) = (field(0), field(8), field(16) as usize);
    let bytes = raw[24..].to_vec();
    tauri::async_runtime::spawn_blocking(move || {
        with_run(&app.state::<Status>(), &window, id, token, |r| {
            let writer = r.export.as_mut().ok_or("没有正在保存的长图")?;
            if bytes.is_empty() {
                let n = (r.sheet.size().1.saturating_sub(y))
                    .min(256)
                    .min(4 * 1024 * 1024 / writer.width);
                writer.write(y, &r.sheet.band(y, n)?)
            } else {
                writer.write(y, &bytes)
            }
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn auto_stops_after_three_or_reversal() {
        let mut a = Auto::default();
        a.start();
        for i in 0..3 {
            a.waiting = true;
            assert_eq!(a.advanced(0).is_some(), i == 2)
        }
        assert!(!a.on);
        a.start();
        a.waiting = true;
        assert!(a.advanced(-20).is_some());
        assert!(!a.on)
    }
    #[test]
    #[ignore = "full 1440 x 50000 lossless replay and streamed PNG decode"]
    fn tall_png() {
        const W: usize = 1440;
        let stripe = |y: usize| ((y as u32).wrapping_mul(2654435761) | 0xff000000).to_le_bytes();
        let frame = |offset: usize| {
            let mut bytes = Vec::with_capacity(W * 800 * 4);
            for y in offset..offset + 800 {
                bytes.extend_from_slice(&stripe(y).repeat(W));
            }
            Frame::new(W, 800, bytes, false).unwrap()
        };
        let mut doc = Sheet::new(frame(0), false).unwrap();
        let mut times = vec![];
        for y in (400..=49200).step_by(400) {
            let v = frame(y);
            let start = Instant::now();
            assert_eq!(doc.push(v).unwrap(), 400);
            times.push(start.elapsed());
        }
        times.sort();
        eprintln!(
            "1440x800, {} steps, debug p95 {:?}",
            times.len(),
            times[times.len() * 95 / 100]
        );
        assert_eq!(doc.size(), (W, 50000));
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("long.png");
        // The UI fixture supplies the first two actual edited stripes and an
        // independent single-canvas rendering. Leave the remaining rows native.
        let edited = std::env::var_os("AZ_OCR_TEST").map(|p| {
            let file = PathBuf::from(p);
            let read = |name: &str| image::open(file.with_file_name(name)).unwrap().into_rgba8();
            let a = read("stripe-rendered.png");
            let b = read("stripe-reference.png");
            assert_eq!(a.dimensions(), (1440, 512));
            assert_eq!(b.dimensions(), a.dimensions());
            (a.into_raw(), b.into_raw())
        });
        let mut export = Export::open(path.clone(), false, doc.size()).unwrap();
        for y in (0..50000).step_by(256) {
            if let Some((pixels, _)) = edited.as_ref().filter(|_| y < 512) {
                export
                    .write(y, &pixels[y * W * 4..(y + 256) * W * 4])
                    .unwrap();
            } else {
                export
                    .write(y, &doc.band(y, (50000 - y).min(256)).unwrap())
                    .unwrap();
            }
        }
        export.finish().unwrap();
        let mut reader = png::Decoder::new(std::io::BufReader::new(File::open(path).unwrap()))
            .read_info()
            .unwrap();
        assert_eq!((reader.info().width, reader.info().height), (1440, 50000));
        for y in 0..50000 {
            let row = reader.next_row().unwrap().unwrap();
            if let Some((_, preview)) = edited.as_ref().filter(|_| y < 512) {
                assert!(
                    row.data() == &preview[y * W * 4..(y + 1) * W * 4],
                    "marked row {y}"
                );
            } else {
                assert!(row.data() == stripe(y).repeat(W), "row {y}");
            }
        }
        assert!(reader.next_row().unwrap().is_none());
    }
    #[test]
    fn incomplete_stripe_does_not_replace_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.png");
        std::fs::write(&path, b"original").unwrap();
        let mut w = Export::open(path.clone(), true, (4, 5)).unwrap();
        assert!(w.write(1, &[0; 16]).is_err());
        w.write(0, &[0; 16]).unwrap();
        assert!(w.finish().is_err());
        assert_eq!(std::fs::read(&path).unwrap(), b"original");
        let mut w = Export::open(path.clone(), true, (4, 5)).unwrap();
        w.write(0, &[121; 32]).unwrap();
        w.write(2, &[22; 48]).unwrap();
        w.finish().unwrap();
        let decoded = image::open(path).unwrap().into_rgba8();
        assert_eq!(decoded.get_pixel(2, 1).0, [121; 4]);
        assert_eq!(decoded.get_pixel(2, 2).0, [22; 4]);
    }
}
