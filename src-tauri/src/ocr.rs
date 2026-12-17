//! Only final, flattened PNGs cross this pipe. The child never opens a window or a database.
use crate::{io, Status, View};
use serde::{Deserialize, Serialize};
use std::{
    io::{Read, Write},
    process::{Child, ChildStdin, ChildStdout, Command, Stdio},
    sync::{
        mpsc::{self, SyncSender},
        OnceLock,
    },
    thread,
    time::Duration,
};

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct Line {
    pub text: String,
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
    #[serde(default)]
    pub confidence: Option<f32>,
}
type Answer = Result<Vec<Line>, String>;
const TIMEOUT: Duration = Duration::from_secs(18);
const IDLE: Duration = Duration::from_secs(120);
const MAX: usize = 96 * 1024 * 1024;
const FAILED: &str = "识字进程意外退出，请重试";
fn send(w: &mut impl Write, b: &[u8]) -> std::io::Result<()> {
    w.write_all(&(b.len() as u32).to_le_bytes())?;
    w.write_all(b)?;
    w.flush()
}
fn receive(r: &mut impl Read, limit: usize) -> std::io::Result<Vec<u8>> {
    let mut size = [0; 4];
    r.read_exact(&mut size)?;
    let n = u32::from_le_bytes(size) as usize;
    if n == 0 || n > limit {
        return Err(std::io::Error::other("内容超出限制"));
    }
    let mut b = vec![0; n];
    r.read_exact(&mut b)?;
    Ok(b)
}
pub fn serve() {
    let mut reader = std::io::stdin().lock();
    let mut writer = std::io::stdout().lock();
    while let Ok(bytes) = receive(&mut reader, MAX) {
        #[cfg(test)]
        if bytes == b"stop test worker" {
            std::process::exit(13);
        }
        let result = read_image(&bytes);
        let Ok(data) = serde_json::to_vec(&result) else {
            break;
        };
        if send(&mut writer, &data).is_err() {
            break;
        }
    }
}
fn read_image(bytes: &[u8]) -> Answer {
    let mut img = io::to_image(bytes)?;
    let (w, h) = img.dimensions();
    if w < 3 || h < 3 {
        return Ok(vec![]);
    }
    // Never recognize RGB hidden in transparent pixels.
    for px in img.pixels_mut().filter(|p| p[3] < 255) {
        let a = px[3] as u16;
        for c in &mut px.0[..3] {
            *c = (((*c as u16) * a) / 255 + 255 - a) as u8;
        }
        px[3] = 255;
    }
    let size = platform::limit();
    if w.max(h) > size {
        img = image::imageops::thumbnail(
            &img,
            ((w as u64 * size as u64 / w.max(h) as u64) as u32).max(1),
            ((h as u64 * size as u64 / w.max(h) as u64) as u32).max(1),
        );
    }
    let mut lines = platform::read(&img)?;
    lines.retain(|l| !l.text.trim().is_empty() && l.w > 0. && l.h > 0.);
    for l in &mut lines {
        l.x /= img.width() as f32;
        l.y /= img.height() as f32;
        l.w /= img.width() as f32;
        l.h /= img.height() as f32;
    }
    Ok(lines)
}

#[cfg(test)]
static TEST_PID: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
struct ChildOcr {
    child: Child,
    pipe: Option<(ChildStdin, ChildStdout)>,
}
impl Drop for ChildOcr {
    fn drop(&mut self) {
        self.pipe.take();
        let _ = self.child.kill();
        let _ = self.child.wait();
        #[cfg(test)]
        TEST_PID.store(0, std::sync::atomic::Ordering::SeqCst);
    }
}
impl ChildOcr {
    fn launch() -> std::io::Result<Self> {
        let mut cmd = Command::new(std::env::current_exe()?);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
        }
        #[cfg(not(test))]
        cmd.arg("--ocr-worker");
        #[cfg(test)]
        cmd.args(["--exact", "ocr::tests::worker_entry", "--nocapture"])
            .env("AZ_TEST_PIPE", "1");
        let mut child = cmd
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()?;
        #[cfg(test)]
        {
            // The libtest runner writes its banner before the binary protocol starts.
            let stdout = child.stdout.as_mut().unwrap();
            let mut byte = [0u8; 1];
            while byte[0] != 0x1e {
                stdout.read_exact(&mut byte)?;
            }
        }
        #[cfg(test)]
        TEST_PID.store(child.id(), std::sync::atomic::Ordering::SeqCst);
        let pipe = Some((child.stdin.take().unwrap(), child.stdout.take().unwrap()));
        Ok(Self { child, pipe })
    }
    fn run(&mut self, bytes: Vec<u8>) -> Result<Answer, String> {
        let (mut input, mut output) = self.pipe.take().ok_or(FAILED)?;
        let (tx, rx) = mpsc::sync_channel(1);
        thread::spawn(move || {
            let data = send(&mut input, &bytes).and_then(|_| receive(&mut output, 8 * 1024 * 1024));
            let _ = tx.send(((input, output), data));
        });
        let (pipe, data) = rx
            .recv_timeout(TIMEOUT)
            .map_err(|_| "识字超时，请缩小范围后重试")?;
        self.pipe = Some(pipe);
        serde_json::from_slice(&data.map_err(|_| FAILED)?).map_err(|_| FAILED.into())
    }
}
struct Job {
    png: Vec<u8>,
    reply: SyncSender<Answer>,
    deadline: std::time::Instant,
    interactive: bool,
}
static PIPE: OnceLock<SyncSender<Job>> = OnceLock::new();
pub fn process(png: Vec<u8>, interactive: bool) -> Answer {
    if png.len() > MAX {
        return Err("图像过大，请缩小识字范围".into());
    }
    let sender = PIPE.get_or_init(|| {
        let (tx, rx) = mpsc::sync_channel::<Job>(4);
        thread::spawn(move || {
            let mut child = None;
            let mut todo = std::collections::VecDeque::new();
            loop {
                if todo.is_empty() {
                    match rx.recv_timeout(IDLE) {
                        Ok(job) => todo.push_back(job),
                        Err(mpsc::RecvTimeoutError::Timeout) => {
                            child = None;
                            continue;
                        }
                        Err(_) => break,
                    }
                }
                while todo.len() < 5 {
                    if let Ok(next) = rx.try_recv() {
                        todo.push_back(next)
                    } else {
                        break;
                    }
                }
                let k = todo.iter().position(|j| j.interactive).unwrap_or(0);
                let job = todo.remove(k).unwrap();
                if job.deadline <= std::time::Instant::now() {
                    continue;
                }
                if child.is_none() {
                    child = ChildOcr::launch().ok()
                }
                let answer = match child.as_mut() {
                    None => Err("无法启动本地识字进程".into()),
                    Some(c) => match c.run(job.png) {
                        Ok(a) => a,
                        Err(e) => {
                            child = None;
                            Err(e)
                        }
                    },
                };
                let _ = job.reply.send(answer);
            }
        });
        tx
    });
    let (tx, rx) = mpsc::sync_channel(1);
    sender
        .try_send(Job {
            png,
            reply: tx,
            interactive,
            deadline: std::time::Instant::now() + TIMEOUT,
        })
        .map_err(|_| "识字队列已满，请稍后重试")?;
    rx.recv_timeout(TIMEOUT + Duration::from_secs(3))
        .map_err(|_| "识字超时，请重试")?
}

#[tauri::command]
pub async fn recognize(
    window: View,
    app: tauri::AppHandle,
    state: tauri::State<'_, Status>,
    request: tauri::ipc::Request<'_>,
) -> Answer {
    let tauri::ipc::InvokeBody::Raw(raw) = request.body() else {
        return Err("识字范围无效".into());
    };
    let (meta, png) = io::packet(raw)?;
    state.check(&window, meta.id)?;
    let png = png.to_vec();
    let record = meta.action == "record" && window.label().starts_with("pin-");
    let result = tauri::async_runtime::spawn_blocking(move || {
        if record {
            crate::archive::read_new_pin(&app, png)
        } else {
            process(png, true)
        }
    })
    .await
    .map_err(|_| FAILED)?;
    state.check(&window, meta.id)?;
    result
}

#[cfg(windows)]
mod platform {
    use super::{Answer, Line};
    use windows::{
        Graphics::Imaging::{BitmapPixelFormat, SoftwareBitmap},
        Media::Ocr::OcrEngine,
        Storage::Streams::DataWriter,
        Win32::System::WinRT::{RoInitialize, RoUninitialize, RO_INIT_MULTITHREADED},
    };
    struct Apartment;
    impl Drop for Apartment {
        fn drop(&mut self) {
            unsafe { RoUninitialize() }
        }
    }
    pub fn limit() -> u32 {
        4096
    }
    pub fn read(image: &image::RgbaImage) -> Answer {
        unsafe { RoInitialize(RO_INIT_MULTITHREADED) }.map_err(|_| "无法初始化系统识字服务")?;
        let _context = Apartment;
        let langs =
            OcrEngine::AvailableRecognizerLanguages().map_err(|_| "无法读取系统 OCR 语言")?;
        let lang = langs
            .into_iter()
            .filter_map(|l| {
                let name = l.LanguageTag().ok()?.to_string().to_lowercase();
                let priority = if name.starts_with("zh-hans") || name == "zh-cn" {
                    0
                } else if name.starts_with("zh") {
                    1
                } else if name.starts_with("en") {
                    2
                } else {
                    return None;
                };
                Some((priority, l))
            })
            .min_by_key(|v| v.0)
            .ok_or("请在 Windows 语言设置中安装简体中文或英文的 OCR 功能")?
            .1;
        let engine = OcrEngine::TryCreateFromLanguage(&lang)
            .map_err(|_| "请检查 Windows 语言包中的光学字符识别组件")?;
        recognize(&engine, image)
            .map_err(|e| format!("系统识字失败（{}），请检查语言包后重试", e.code().0))
    }
    fn recognize(engine: &OcrEngine, image: &image::RgbaImage) -> windows::core::Result<Vec<Line>> {
        let writer = DataWriter::new()?;
        writer.WriteBytes(image.as_raw())?;
        let bitmap = SoftwareBitmap::CreateCopyFromBuffer(
            &writer.DetachBuffer()?,
            BitmapPixelFormat::Rgba8,
            image.width() as i32,
            image.height() as i32,
        )?;
        let result = engine.RecognizeAsync(&bitmap)?.join()?;
        let mut lines = Vec::new();
        for line in result.Lines()? {
            let (mut x, mut y, mut right, mut bottom) = (f32::MAX, f32::MAX, 0f32, 0f32);
            for word in line.Words()? {
                let r = word.BoundingRect()?;
                x = x.min(r.X);
                y = y.min(r.Y);
                right = right.max(r.X + r.Width);
                bottom = bottom.max(r.Y + r.Height);
            }
            if right > x && bottom > y {
                lines.push(Line {
                    text: join_chinese(&line.Text()?.to_string()),
                    x,
                    y,
                    w: right - x,
                    h: bottom - y,
                    confidence: None,
                })
            }
        }
        Ok(lines)
    }
    // The Chinese system engine separates adjacent ideographs with ASCII spaces.
    fn join_chinese(s: &str) -> String {
        let mut chars = s.chars().peekable();
        let mut result = String::new();
        let mut previous = None;
        let cjk = |c: char| ('\u{3400}'..='\u{9fff}').contains(&c);
        while let Some(c) = chars.next() {
            if c == ' ' && previous.is_some_and(cjk) && chars.peek().copied().is_some_and(cjk) {
                continue;
            }
            result.push(c);
            previous = Some(c)
        }
        result
    }
}

#[cfg(target_os = "macos")]
mod platform {
    use super::*;
    use std::ffi::{c_char, c_void, CStr};
    pub fn limit() -> u32 {
        4096
    }
    extern "C" {
        fn az_vision(
            ctx: *mut c_void,
            bytes: *const u8,
            w: usize,
            h: usize,
            emit: extern "C" fn(*mut c_void, *const c_char, f32, f32, f32, f32, f32),
        ) -> bool;
    }
    extern "C" fn add(
        ctx: *mut c_void,
        text: *const c_char,
        x: f32,
        y: f32,
        w: f32,
        h: f32,
        confidence: f32,
    ) {
        if text.is_null() {
            return;
        }
        unsafe {
            (*ctx.cast::<Vec<Line>>()).push(Line {
                text: CStr::from_ptr(text).to_string_lossy().into_owned(),
                x,
                y,
                w,
                h,
                confidence: Some(confidence),
            })
        }
    }
    pub fn read(image: &image::RgbaImage) -> Answer {
        let mut lines = Vec::<Line>::new();
        if unsafe {
            az_vision(
                (&mut lines as *mut Vec<Line>).cast(),
                image.as_ptr(),
                image.width() as usize,
                image.height() as usize,
                add,
            )
        } {
            Ok(lines)
        } else {
            Err("系统文字识别暂不可用，请重试".into())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn truncated_and_oversize_frames_fail() {
        assert!(receive(&mut &b"\xff\xff\xff\xff"[..], MAX).is_err());
        assert!(receive(&mut &b"\x05\0\0\0x"[..], MAX).is_err());
    }
    #[test]
    fn worker_entry() {
        if std::env::var_os("AZ_TEST_PIPE").is_none() {
            return;
        }
        std::io::stdout().write_all(&[0x1e]).unwrap();
        std::io::stdout().flush().unwrap();
        serve()
    }
    #[test]
    fn worker_recovers_after_forced_stop() {
        assert!(process(vec![1, 2, 3], true).is_err());
        assert_eq!(
            process(b"stop test worker".to_vec(), true).unwrap_err(),
            FAILED
        );
        let mut out = std::io::Cursor::new(Vec::new());
        image::RgbaImage::new(1, 1)
            .write_to(&mut out, image::ImageFormat::Png)
            .unwrap();
        assert!(process(out.into_inner(), true).unwrap().is_empty());
    }
    #[test]
    #[ignore = "requires installed system Chinese OCR and synthetic image"]
    fn native_ocr() {
        let input = std::fs::read(std::env::var("AZ_OCR_TEST").unwrap()).unwrap();
        for _ in 0..2 {
            let t = std::time::Instant::now();
            let r = process(input.clone(), true).unwrap();
            let text = r
                .iter()
                .map(|v| v.text.as_str())
                .collect::<String>()
                .replace(' ', "");
            eprintln!(
                "synthetic OCR via child in {:?}, {} lines",
                t.elapsed(),
                r.len()
            );
            assert!(text.contains("截图") && text.contains("Screen") && text.contains("123"));
            assert!(r
                .iter()
                .all(|l| l.x >= 0. && l.y >= 0. && l.x + l.w <= 1.001 && l.y + l.h <= 1.001));
        }
        let mut covered = io::to_image(&input).unwrap();
        covered
            .pixels_mut()
            .for_each(|p| *p = image::Rgba([21, 35, 62, 255]));
        let mut out = std::io::Cursor::new(Vec::new());
        covered.write_to(&mut out, image::ImageFormat::Png).unwrap();
        assert!(process(out.into_inner(), true).unwrap().is_empty());
        if std::env::var_os("AZ_OCR_IDLE_CHECK").is_some() {
            use std::sync::atomic::Ordering::SeqCst;
            assert_ne!(TEST_PID.load(SeqCst), 0);
            thread::sleep(IDLE + Duration::from_secs(2));
            assert_eq!(TEST_PID.load(SeqCst), 0);
            assert!(!process(input, true).unwrap().is_empty());
            assert_ne!(TEST_PID.load(SeqCst), 0);
        }
    }
}
