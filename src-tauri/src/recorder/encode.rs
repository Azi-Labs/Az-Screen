//! Local, argument-only FFmpeg invocation. The webview never supplies paths,
//! codec switches or filter text. Fragmented input survives a missing trailer.
use super::{Board, Options, Result};
use serde::Deserialize;
use std::{
    fs::File,
    io::{BufRead, BufReader, Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::atomic::Ordering::SeqCst,
    thread,
    time::{Duration, Instant},
};
pub const VIDEO: &str = "capture.mp4";
pub const PREVIEW: &str = "preview.mp4";
pub const CHANNELS: [&str; 2] = ["system.wav", "mic.wav"];

pub(super) fn encoder() -> Result<Command> {
    let path = if cfg!(test) {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../node_modules/ffmpeg-static/ffmpeg")
            .with_extension(std::env::consts::EXE_EXTENSION)
    } else {
        std::env::current_exe()
            .map_err(|e| e.to_string())?
            .with_file_name(format!("az-ffmpeg{}", std::env::consts::EXE_SUFFIX))
    };
    if !path.is_file() {
        return Err("未找到本地 FFmpeg 录屏组件，请修复安装后重试".into());
    }
    let mut cmd = Command::new(path);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    cmd.args(["-nostdin", "-hide_banner", "-loglevel", "error", "-y"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    Ok(cmd)
}
pub struct Writer(Child);
impl Writer {
    pub fn open(dir: &Path, w: usize, h: usize, fps: u32) -> Result<Self> {
        let child = encoder()?
            .args([
                "-f",
                "rawvideo",
                "-pix_fmt",
                "bgra",
                "-s",
                &format!("{w}x{h}"),
                "-framerate",
                &fps.to_string(),
                "-i",
                "pipe:0",
                "-an",
                "-vf",
                "pad=ceil(iw/2)*2:ceil(ih/2)*2",
                "-pix_fmt",
                "yuv420p",
                "-c:v",
                "libx264",
                "-preset",
                "ultrafast",
                "-tune",
                "zerolatency",
                "-crf",
                "16",
                "-g",
                &fps.to_string(),
                "-bf",
                "0",
                "-movflags",
                "+frag_keyframe+empty_moov+default_base_moof",
                "-flush_packets",
                "1",
            ])
            .arg(dir.join(VIDEO))
            .stdin(Stdio::piped())
            .spawn()
            .map_err(|e| format!("无法启动本地编码器 · {e}"))?;
        Ok(Self(child))
    }
    pub fn frame(&mut self, data: &[u8]) -> Result<()> {
        self.0
            .stdin
            .as_mut()
            .ok_or("录制已结束")?
            .write_all(data)
            .map_err(|_| "写入视频失败，请检查磁盘空间和画面尺寸".into())
    }
    pub fn end(mut self) -> Result<()> {
        drop(self.0.stdin.take());
        let start = Instant::now();
        while start.elapsed() < Duration::from_secs(15) {
            if let Some(s) = self.0.try_wait().map_err(|e| e.to_string())? {
                return if s.success() {
                    Ok(())
                } else {
                    Err("录制中断，将尝试恢复已有画面".into())
                };
            }
            thread::sleep(Duration::from_millis(25))
        }
        Err("录制收尾超时，将尝试恢复已有画面".into())
    }
}
impl Drop for Writer {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

pub fn preview(dir: &Path) -> Result<u64> {
    super::space::preview(dir)?;
    let dest = dir.join(PREVIEW);
    let tmp = tempfile::Builder::new()
        .prefix("preview-")
        .suffix(".mp4")
        .tempfile_in(dir)
        .map_err(|e| e.to_string())?;
    let mut child = encoder()?
        .args(["-protocol_whitelist", "file", "-i"])
        .arg(dir.join(VIDEO))
        .args(["-map", "0:v:0", "-c:v", "copy", "-movflags", "+faststart"])
        .arg(tmp.path())
        .spawn()
        .map_err(|e| e.to_string())?;
    let start = Instant::now();
    loop {
        if let Some(status) = child.try_wait().map_err(|e| e.to_string())? {
            if !status.success() {
                return Err("无法整理录制，请检查剩余空间或完整的视频分片".into());
            }
            break;
        }
        if start.elapsed() > Duration::from_secs(90) {
            let _ = child.kill();
            let _ = child.wait();
            return Err("整理录制内容超时，请重试".into());
        }
        thread::sleep(Duration::from_millis(30));
    }
    let ms = duration(tmp.path())?;
    tmp.persist(dest).map_err(|e| e.to_string())?;
    Ok(ms)
}
pub(super) fn duration(dest: &Path) -> Result<u64> {
    // Our faststart output always places moov/mvhd directly after ftyp.
    let mut header = [0u8; 256];
    let mut input = File::open(dest).map_err(|_| "没有可回放的完整片段")?;
    input
        .read_exact(&mut header)
        .map_err(|_| "没有可回放的完整片段")?;
    // faststart puts the index first. A partial/truncated file can still have
    // mvhd, so also verify the media box actually fits on disk.
    let len = input.metadata().map_err(|e| e.to_string())?.len();
    let mut pos = 0u64;
    let mut complete = false;
    for _ in 0..16 {
        let mut buf = [0u8; 8];
        if input
            .seek(SeekFrom::Start(pos))
            .and_then(|_| input.read_exact(&mut buf))
            .is_err()
        {
            break;
        }
        let mut span = u32::from_be_bytes(buf[..4].try_into().unwrap()) as u64;
        let mut prefix = 8;
        if span == 1 {
            let mut big = [0; 8];
            if input.read_exact(&mut big).is_err() {
                break;
            }
            span = u64::from_be_bytes(big);
            prefix = 16;
        }
        if span < prefix || span > len.saturating_sub(pos) {
            break;
        }
        if &buf[4..] == b"mdat" {
            complete = span > prefix;
            break;
        }
        pos += span;
    }
    if !complete {
        return Err("回放文件不完整，请从原始片段恢复".into());
    }
    let i = header
        .windows(4)
        .position(|w| w == b"mvhd")
        .filter(|i| *i < 210)
        .ok_or("录制索引不完整")?;
    let v1 = header[i + 4] == 1;
    let p = i + if v1 { 24 } else { 16 };
    let rate = u32::from_be_bytes(header[p..p + 4].try_into().unwrap()) as u64;
    let length = if v1 {
        u64::from_be_bytes(header[p + 4..p + 12].try_into().unwrap())
    } else {
        u32::from_be_bytes(header[p + 4..p + 8].try_into().unwrap()) as u64
    };
    let ms = length
        .saturating_mul(1000)
        .checked_div(rate)
        .unwrap_or_default();
    if ms == 0 || ms > 4 * 3600 * 1000 + 2000 {
        return Err("录制时长无效或没有完整帧".into());
    }
    Ok(ms)
}

#[derive(Deserialize, Debug)]
pub struct Edit {
    pub format: String,
    pub quality: u8,
    pub start: u64,
    pub end: u64,
    pub speed: f64,
    pub volume: [u8; 2],
    pub hints: Option<super::keys::Style>,
}
impl Edit {
    pub fn validate(&self, duration: u64) -> Result<()> {
        if !matches!(self.format.as_str(), "mp4" | "gif" | "webp")
            || self.quality > 2
            || ![0.5, 0.75, 1., 1.25, 1.5, 2.].contains(&self.speed)
            || self.volume.iter().any(|v| *v > 100)
            || self.start >= self.end
            || self.end > duration
        {
            return Err("导出范围或画质选项不正确".into());
        }
        Ok(())
    }
}
fn run(cmd: &mut Command, board: &Board, total: f64) -> Result<()> {
    let mut child = cmd
        .stdout(Stdio::piped())
        .spawn()
        .map_err(|e| e.to_string())?;
    let reader = BufReader::new(child.stdout.take().unwrap());
    let (tx, rx) = std::sync::mpsc::channel();
    thread::spawn(move || {
        for line in reader.lines().map_while(std::result::Result::ok) {
            if let Some(n) = line
                .strip_prefix("out_time_us=")
                .and_then(|s| s.parse::<f64>().ok())
            {
                if tx.send(n).is_err() {
                    break;
                }
            }
        }
    });
    let mut last = Instant::now();
    loop {
        for n in rx.try_iter() {
            last = Instant::now();
            board
                .progress
                .store((n / total / 10_000.).clamp(1., 99.) as u64, SeqCst);
        }
        if board.abort.load(SeqCst) || last.elapsed() > Duration::from_secs(120) {
            let _ = child.kill();
            let _ = child.wait();
            return Err(if board.abort.load(SeqCst) {
                "已取消导出"
            } else {
                "编码无响应，请缩短片段后重试"
            }
            .into());
        }
        if let Some(s) = child.try_wait().map_err(|e| e.to_string())? {
            if !s.success() {
                return Err("编码失败，请检查可用空间，或降低画质后重试".into());
            }
            return Ok(());
        }
        thread::sleep(Duration::from_millis(50));
    }
}
pub fn export(
    dir: &Path,
    dest: &Path,
    replace: bool,
    options: &Options,
    edit: &Edit,
    board: &Board,
) -> Result<()> {
    let duration = board.snapshot().ms;
    edit.validate(duration)?;
    let folder = dest.parent().ok_or("保存位置不可用")?;
    std::fs::create_dir_all(folder).map_err(|e| e.to_string())?;
    let tmp = tempfile::NamedTempFile::new_in(folder).map_err(|e| e.to_string())?;
    let from = edit.start as f64 / 1000.;
    let seconds = (edit.end - edit.start) as f64 / 1000.;
    let length = seconds / edit.speed;
    let quality = edit.quality as usize;
    let mut cmd = encoder()?;
    cmd.args(["-progress", "pipe:1", "-nostats"]);
    let mut input = |file: &str| {
        cmd.args([
            "-ss",
            &from.to_string(),
            "-t",
            &seconds.to_string(),
            "-protocol_whitelist",
            "file",
            "-i",
        ])
        .arg(dir.join(file));
    };
    input(PREVIEW);
    let mut tracks = vec![];
    if edit.format == "mp4" {
        for (i, path) in CHANNELS.iter().enumerate() {
            if options.audio[i] && edit.volume[i] > 0 {
                input(path);
                tracks.push(edit.volume[i] as f64 / 100.);
            }
        }
    }
    let mut filters = String::new();
    if !tracks.is_empty() {
        for (i, gain) in tracks.iter().enumerate() {
            filters.push_str(&format!("[{}:a]asetpts=PTS-STARTPTS,volume={gain},atempo={},apad,atrim=duration={length}[a{i}];",i+1,edit.speed))
        }
        if tracks.len() == 2 {
            filters
                .push_str("[a0][a1]amix=inputs=2:normalize=0,alimiter=limit=0.96:latency=1[out];")
        }
    }
    let captions = super::keys::captions(dir, board, edit)?;
    let copy = captions.is_none()
        && edit.format == "mp4"
        && edit.start == 0
        && edit.end == duration
        && edit.speed == 1.
        && quality == 2;
    let preview = dir.join(PREVIEW);
    super::space::output(folder, copy.then_some(preview.as_path()))?;
    if !copy {
        let fps = if edit.format == "mp4" {
            options.fps
        } else {
            options.fps.min([10, 16, 24][quality])
        };
        let width = if edit.format == "mp4" {
            [1280, 1920, 8192][quality]
        } else {
            [540, 960, 1600][quality]
        };
        filters.push_str("[0:v]setpts=PTS-STARTPTS,");
        if let Some(file) = &captions {
            // Relative ASCII name avoids treating a drive letter, quote or
            // comma in the user profile as part of FFmpeg's filter grammar.
            cmd.current_dir(dir);
            filters.push_str(&format!(
                "ass={},",
                file.path().file_name().unwrap().to_string_lossy()
            ));
        }
        filters.push_str(&format!("setpts=PTS/{},fps=fps={fps}:round=up,scale=w='min(iw,{width})':h='min(ih,{width})':force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos",edit.speed));
        if edit.format == "gif" {
            // A per-frame palette keeps memory bounded on long selections.
            filters.push_str(",split[x][y];[x]palettegen=stats_mode=single[p];[y][p]paletteuse=new=1:dither=bayer[v]");
        } else {
            filters.push_str("[v]")
        }
    }
    if !filters.is_empty() {
        cmd.args(["-filter_complex", filters.trim_end_matches(';')]);
    }
    cmd.args(["-map", if copy { "0:v:0" } else { "[v]" }]);
    if !tracks.is_empty() {
        cmd.args([
            "-map",
            if tracks.len() == 1 { "[a0]" } else { "[out]" },
            "-c:a",
            "aac",
            "-b:a",
            "160k",
        ]);
    } else {
        cmd.arg("-an");
    }
    match edit.format.as_str() {
        "mp4" => {
            if copy {
                cmd.args(["-c:v", "copy"]);
            } else {
                cmd.args([
                    "-c:v",
                    "libx264",
                    "-preset",
                    "veryfast",
                    "-crf",
                    ["27", "21", "16"][quality],
                    "-pix_fmt",
                    "yuv420p",
                ]);
            }
            cmd.args(["-movflags", "+faststart"]);
        }
        "gif" => {
            cmd.args(["-loop", "0"]);
        }
        _ => {
            cmd.args([
                "-c:v",
                "libwebp_anim",
                "-quality",
                ["56", "76", "92"][quality],
                "-loop",
                "0",
            ]);
        }
    }
    cmd.args(["-t", &length.to_string(), "-f", &edit.format])
        .arg(tmp.path());
    run(&mut cmd, board, length)?;
    if tmp.as_file().metadata().map_err(|e| e.to_string())?.len() < 32 {
        return Err("没有生成可用的媒体文件".into());
    }
    tmp.as_file().sync_all().map_err(|e| e.to_string())?;
    if replace {
        tmp.persist(dest)
    } else {
        tmp.persist_noclobber(dest)
    }
    .map_err(|e| format!("无法保存文件 · {e}"))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::recorder::{review, sound, Clock};
    fn setup() -> Options {
        Options {
            fps: 24,
            delay: 0,
            cursor: true,
            audio: [true, true],
            quick: false,
            keys: false,
        }
    }
    #[test]
    fn clock_and_transport() {
        let t = Instant::now();
        let mut c = Clock::default();
        c.play(t);
        c.pause(t + Duration::from_secs(2));
        assert_eq!(
            c.elapsed(t + Duration::from_secs(8)),
            Duration::from_secs(2)
        );
        c.play(t + Duration::from_secs(12));
        assert_eq!(
            c.elapsed(t + Duration::from_secs(13)),
            Duration::from_secs(3)
        );
        let b = Board::new(7, setup());
        assert!(b.transport("pause").is_err());
        b.live.lock().unwrap().info.phase = "recording";
        b.transport("pause").unwrap();
        assert!(b.sample_time().is_none());
        b.transport("resume").unwrap();
        assert!(b.sample_time().is_some());
        b.transport("stop").unwrap();
        assert_eq!(b.snapshot().phase, "stopping");
        assert!(b.transport("resume").is_err());
        let mut opts = setup();
        opts.fps = 29;
        assert!(opts.validate().is_err());
        let bad = Edit {
            format: "mp4".into(),
            quality: 1,
            start: 23,
            end: 17,
            speed: 1.,
            volume: [80, 100],
            hints: None,
        };
        assert!(bad.validate(500).is_err());
    }
    #[test]
    #[ignore = "local FFmpeg, synthetic frames and two tones, no capture devices"]
    fn recording_roundtrip() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let mut w = Writer::open(dir, 321, 181, 24).unwrap();
        for n in 0..72 {
            let mut pixels = [10, 30, if n < 24 { 200 } else { 60 }, 255].repeat(321 * 181);
            for y in 20..150 {
                for x in n * 4..n * 4 + 12 {
                    let p = (y * 321 + x) * 4;
                    pixels[p..p + 4].copy_from_slice(&[255, 230, 12, 255]);
                }
            }
            w.frame(&pixels).unwrap();
        }
        w.end().unwrap();
        for (i, file) in CHANNELS.iter().enumerate() {
            let mut wav = vec![0; 44];
            for n in 0..144000 {
                let v = ((n as f64 * (440. + i as f64 * 220.) * std::f64::consts::TAU / 48000.)
                    .sin()
                    * 8000.) as i16;
                wav.extend_from_slice(&v.to_le_bytes().repeat(2));
            }
            std::fs::write(dir.join(file), wav).unwrap();
        }
        let opts = setup();
        let b = Board::new(2, opts);
        review(dir, &b).unwrap();
        let ms = b.snapshot().ms;
        assert!(ms.abs_diff(3000) < 50, "time {ms}");
        assert_eq!(crate::recorder::drafts::cached_preview(dir), Some(ms));
        let samples = |path: &Path| {
            encoder()
                .unwrap()
                .arg("-i")
                .arg(path)
                .args(["-vn", "-ac", "1", "-ar", "48000", "-f", "s16le", "pipe:1"])
                .stdout(Stdio::piped())
                .output()
                .unwrap()
                .stdout
        };
        for (name, kind, speed, quality) in [
            ("quick", "mp4", 1., 2),
            ("cut", "mp4", 2., 1),
            ("edge", "mp4", 1., 1),
            ("anim", "gif", 1., 0),
            ("loop", "webp", 1., 1),
        ] {
            let (start, end) = if name == "quick" {
                (0, ms)
            } else if name == "edge" {
                (1200, 1300)
            } else {
                (1000, 2600)
            };
            let edit = Edit {
                format: kind.into(),
                quality,
                start,
                end,
                speed,
                volume: if name == "cut" { [100, 0] } else { [65, 60] },
                hints: None,
            };
            let dest = dir.join(format!("{name}.{kind}"));
            export(dir, &dest, false, &opts, &edit, &b).unwrap();
            let bytes = std::fs::read(&dest).unwrap();
            eprintln!("{name} {kind}: {} bytes", bytes.len());
            match kind {
                "gif" => assert!(
                    bytes.starts_with(b"GIF89a")
                        && bytes.windows(3).filter(|w| *w == [33, 249, 4]).count() >= 8
                ),
                "webp" => assert!(
                    bytes.get(8..12) == Some(b"WEBP")
                        && bytes.windows(4).filter(|w| *w == b"ANMF").count() >= 8
                ),
                _ => {
                    let data = samples(&dest);
                    let seconds = (end - start) as f64 / 1000. / speed;
                    assert!(
                        (data.len() as f64 / 96000. - seconds).abs() < 0.07,
                        "expected {seconds}, got {} samples",
                        data.len() / 2
                    );
                    let energy = |hz: f64| {
                        let mut c = 0.;
                        let mut s = 0.;
                        for (i, pair) in data.chunks_exact(2).enumerate() {
                            let sample = i16::from_le_bytes([pair[0], pair[1]]) as f64;
                            let angle = hz * std::f64::consts::TAU * i as f64 / 48000.;
                            c += sample * angle.cos();
                            s += sample * angle.sin();
                        }
                        c.hypot(s) / (data.len() as f64)
                    };
                    assert!(energy(440.) > 250.);
                    if name == "cut" {
                        assert!(energy(660.) < 80.)
                    } else {
                        assert!(energy(660.) > 200.)
                    }
                    let frame = encoder()
                        .unwrap()
                        .arg("-i")
                        .arg(&dest)
                        .args([
                            "-frames:v",
                            "1",
                            "-f",
                            "rawvideo",
                            "-pix_fmt",
                            "rgb24",
                            "pipe:1",
                        ])
                        .stdout(Stdio::piped())
                        .output()
                        .unwrap()
                        .stdout;
                    assert_eq!(frame.len(), 322 * 182 * 3);
                    assert_eq!(frame[0] > 130, name == "quick");
                }
            }
        }
        let path = dir.join("untouched.mp4");
        std::fs::write(&path, b"existing").unwrap();
        let edit = Edit {
            format: "mp4".into(),
            quality: 0,
            start: 0,
            end: ms,
            speed: 1.,
            volume: [0, 0],
            hints: None,
        };
        b.abort.store(true, SeqCst);
        assert!(export(dir, &path, true, &opts, &edit, &b).is_err());
        assert_eq!(std::fs::read(&path).unwrap(), b"existing");
        // Simulate a crash before the next fragment and before the final index.
        let raw = std::fs::read(dir.join(VIDEO)).unwrap();
        // A failed repair must not replace an already playable preview.
        let previous = std::fs::read(dir.join(PREVIEW)).unwrap();
        let broken = dir.join("broken.mp4");
        std::fs::write(&broken, &previous[..previous.len() - 1]).unwrap();
        assert!(duration(&broken).is_err());
        std::fs::write(dir.join(VIDEO), b"incomplete").unwrap();
        assert!(review(dir, &b).is_err());
        assert_eq!(std::fs::read(dir.join(PREVIEW)).unwrap(), previous);
        let last = raw.windows(4).rposition(|w| w == b"moof").unwrap();
        std::fs::write(dir.join(VIDEO), &raw[..last - 4]).unwrap();
        review(dir, &b).unwrap();
        assert!(b.snapshot().ms.abs_diff(2000) < 50);
        sound::seal(&dir.join(CHANNELS[0]), b.snapshot().ms).unwrap();
        assert_eq!(
            std::fs::metadata(dir.join(CHANNELS[0])).unwrap().len(),
            44 + b.snapshot().ms * 192
        );
    }
}
