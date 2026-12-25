//! A presentation aid. Sample an allowlist only while the take is running.
//! Never translate text, use the clipboard, install hooks or save an input log.
use super::{Board, Result, Status, View};
use serde::{Deserialize, Serialize};
use std::{io::Write, path::Path, time::Instant};

// Reserved within a private take so recovery can also clean up an export
// interrupted between creation and the NamedTempFile destructor.
pub(super) const CAPTIONS: &str = "az-shortcut-captions.ass";
#[derive(Clone, Serialize, Debug, PartialEq)]
pub struct Hint {
    at: u64,
    label: String,
    shortcut: bool,
}

#[derive(Clone, Copy, Deserialize, Debug)]
pub struct Style {
    shortcuts: bool,
    navigation: bool,
    top: bool,
    light: bool,
    size: u16,
    hold: u64,
}

#[cfg(windows)]
pub fn access(_prompt: bool) -> bool {
    true
}
#[cfg(target_os = "macos")]
pub fn access(prompt: bool) -> bool {
    extern "C" {
        fn CGPreflightListenEventAccess() -> bool;
        fn CGRequestListenEventAccess() -> bool;
    }
    unsafe { CGPreflightListenEventAccess() || (prompt && CGRequestListenEventAccess()) }
}
#[tauri::command]
pub async fn recording_key_access(window: View) -> Result<bool> {
    if !crate::is_shot(window.label()) {
        return Err("expired".into());
    }
    Ok(access(true))
}

#[cfg(windows)]
fn pressed(win: i32, _mac: u16) -> bool {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::GetAsyncKeyState;
    unsafe { GetAsyncKeyState(win) < 0 }
}
#[cfg(target_os = "macos")]
fn pressed(_win: i32, mac: u16) -> bool {
    extern "C" {
        fn CGEventSourceKeyState(state: i32, key: u16) -> bool;
    }
    unsafe { CGEventSourceKeyState(0, mac) }
}

// Windows virtual keys and macOS physical shortcut positions (ANSI).
const NAV: &[(i32, u16, &str)] = &[
    (0x1b, 53, "Esc"),
    (9, 48, "Tab"),
    (13, 36, "Enter"),
    (32, 49, "Space"),
    (8, 51, "Backspace"),
    (46, 117, "Delete"),
    (36, 115, "Home"),
    (35, 119, "End"),
    (33, 116, "Page Up"),
    (34, 121, "Page Down"),
    (37, 123, "Left"),
    (38, 126, "Up"),
    (39, 124, "Right"),
    (40, 125, "Down"),
    (112, 122, "F1"),
    (113, 120, "F2"),
    (114, 99, "F3"),
    (115, 118, "F4"),
    (116, 96, "F5"),
    (117, 97, "F6"),
    (118, 98, "F7"),
    (119, 100, "F8"),
    (120, 101, "F9"),
    (121, 109, "F10"),
    (122, 103, "F11"),
    (123, 111, "F12"),
];
const LETTERS: &[u16; 36] = &[
    0, 11, 8, 2, 14, 3, 5, 4, 34, 38, 40, 37, 46, 45, 31, 35, 12, 15, 1, 17, 32, 9, 13, 7, 16, 6,
    29, 18, 19, 20, 21, 23, 22, 26, 28, 25,
];

fn chord(down: impl Fn(i32, u16) -> bool) -> Option<(i32, String, bool)> {
    let ctrl = down(162, 59) || down(163, 62);
    let alt = down(164, 58) || down(165, 61);
    let meta = down(91, 55) || down(92, 54);
    let shift = down(160, 56) || down(161, 60);
    let mut parts = Vec::with_capacity(5);
    if ctrl {
        parts.push("Ctrl")
    }
    if alt {
        parts.push(if cfg!(windows) { "Alt" } else { "Option" })
    }
    if shift {
        parts.push("Shift")
    }
    if meta {
        parts.push(if cfg!(windows) { "Win" } else { "Cmd" })
    }
    for &(win, mac, name) in NAV {
        if down(win, mac) {
            let shortcut = !parts.is_empty();
            parts.push(name);
            return Some((win, parts.join(" + "), shortcut));
        }
    }
    // AltGr and Option can type ordinary characters. Skip them, along with
    // letters, numbers and punctuation typed without a shortcut modifier.
    if meta || (ctrl && !alt) || (cfg!(windows) && alt && !ctrl) {
        for (key, mac) in b"ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789".iter().zip(LETTERS) {
            if down(*key as i32, *mac) {
                return Some((
                    *key as i32,
                    format!("{} + {}", parts.join(" + "), *key as char),
                    true,
                ));
            }
        }
    }
    None
}

#[derive(Default)]
pub(super) struct Timeline {
    previous: Option<i32>,
    events: Vec<Hint>,
    armed: bool,
    first: usize,
}

impl Timeline {
    pub(super) fn reset(&mut self) {
        self.previous = None;
        self.armed = false;
        self.first = self.events.len();
    }
    pub(super) fn latest(&self, now: u64) -> Option<String> {
        self.events[self.first..]
            .last()
            .filter(|e| now.saturating_sub(e.at) < 1400)
            .map(|e| e.label.clone())
    }
    fn update(&mut self, at: u64, next: Option<(i32, String, bool)>) {
        let code = next.as_ref().map(|c| c.0);
        if self.armed && code != self.previous && self.events.len() < 32_768 {
            if let Some((_, label, shortcut)) = next {
                self.events.push(Hint {
                    at,
                    label,
                    shortcut,
                })
            }
        }
        self.previous = code;
        if code.is_none() {
            self.armed = true
        }
    }
}

pub(super) fn sample(board: &Board) {
    let mut live = board.live.lock().unwrap();
    if live.info.phase != "recording" || !live.info.options.keys || !live.info.hints_enabled {
        return;
    }
    let now = Instant::now();
    let at = live.clock.elapsed(now).as_millis() as u64;
    live.hints.update(at, chord(pressed))
}
#[tauri::command]
pub async fn recording_hints(
    window: View,
    state: tauri::State<'_, Status>,
    token: u64,
) -> Result<Vec<Hint>> {
    let mut slot = state.recording.lock().unwrap();
    let r = super::current(&mut slot, &window, token)?;
    let live = r.board.live.lock().unwrap();
    if live.info.phase != "review" {
        return Err("expired".into());
    }
    Ok(live.hints.events.clone())
}

fn stamp(ms: u64) -> String {
    format!(
        "{}:{:02}:{:02}.{:02}",
        ms / 3600000,
        ms / 60000 % 60,
        ms / 1000 % 60,
        ms % 1000 / 10
    )
}
fn script(
    events: &[Hint],
    style: Style,
    range: std::ops::Range<u64>,
    w: usize,
    h: usize,
) -> Result<Option<String>> {
    if !(24..=80).contains(&style.size) || !(500..=3000).contains(&style.hold) {
        return Err("按键样式无效".into());
    }
    let mut items = events
        .iter()
        .filter(|e| {
            if e.shortcut {
                style.shortcuts
            } else {
                style.navigation
            }
        })
        .peekable();
    let mut rows = String::new();
    while let Some(e) = items.next() {
        let stop = (e.at + style.hold)
            .min(range.end)
            .min(items.peek().map_or(u64::MAX, |n| n.at));
        let start = e.at.max(range.start);
        if stop <= start {
            continue;
        }
        rows.push_str(&format!(
            "Dialogue: 0,{},{},Key,,0,0,0,,{}\n",
            stamp(start - range.start),
            stamp(stop - range.start),
            e.label
        ));
    }
    if rows.is_empty() {
        return Ok(None);
    }
    let x = (w * 1080 / h.max(1)).max(1);
    let (fg, bg) = if style.light {
        ("001B1420", "10FFFAF6")
    } else {
        ("00FFFFFF", "25271A10")
    };
    let size = style.size.min((x / 15).clamp(1, 80) as u16);
    let align = if style.top { 8 } else { 2 };
    let edge = (size / 4).max(1);
    Ok(Some(format!("[Script Info]
ScriptType: v4.00+
PlayResX: {x}
PlayResY: 1080
ScaledBorderAndShadow: yes
WrapStyle: 2
[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Key,Arial,{size},&H{fg},&H{fg},&H{bg},&H{bg},-1,0,0,0,100,100,0,0,3,{edge},0,{align},0,0,64,1
[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
{rows}")))
}
// Only the selected, visible shortcut captions go to libass. Filenames and
// text are generated here. No filter strings or event labels come from JS.
pub(super) fn captions(
    dir: &Path,
    board: &Board,
    edit: &super::Edit,
) -> Result<Option<tempfile::NamedTempFile>> {
    let Some(style) = edit.hints else {
        return Ok(None);
    };
    let body = {
        let live = board.live.lock().unwrap();
        script(
            &live.hints.events,
            style,
            edit.start..edit.end,
            live.info.width,
            live.info.height,
        )?
    };
    let Some(body) = body else { return Ok(None) };
    let mut f = tempfile::Builder::new()
        .prefix(CAPTIONS)
        .rand_bytes(0)
        .tempfile_in(dir)
        .map_err(|e| e.to_string())?;
    f.write_all(body.as_bytes()).map_err(|e| e.to_string())?;
    Ok(Some(f))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[ignore = "decode a synthetic shortcut with the local FFmpeg"]
    fn export_captions() {
        use super::super::{encode, review, Edit, Options};
        use std::process::Stdio;
        let tmp = tempfile::Builder::new()
            .prefix("屏幕 'a,b")
            .tempdir()
            .unwrap();
        let dir = tmp.path();
        let opts = Options {
            fps: 16,
            delay: 0,
            cursor: false,
            audio: [false; 2],
            quick: false,
            keys: true,
        };
        let board = Board::new(1, opts);
        let mut w = encode::Writer::open(dir, 640, 360, 16).unwrap();
        let frame = vec![0; 640 * 360 * 4];
        for _ in 0..32 {
            w.frame(&frame).unwrap()
        }
        w.end().unwrap();
        review(dir, &board).unwrap();
        {
            let mut live = board.live.lock().unwrap();
            live.info.width = 640;
            live.info.height = 360;
            live.hints.update(0, None);
            live.hints.update(50, chord(|k, _| [162, 83].contains(&k)));
        }
        for (format, visible) in [("mp4", true), ("mp4", false), ("gif", true), ("webp", true)] {
            let ed = Edit {
                format: format.into(),
                quality: 2,
                start: 250,
                end: 1800,
                speed: 1.5,
                volume: [0, 0],
                hints: Some(Style {
                    shortcuts: visible,
                    navigation: true,
                    light: false,
                    top: false,
                    size: 60,
                    hold: 1100,
                }),
            };
            let dest = dir.join(format!("{visible}.{format}"));
            encode::export(dir, &dest, false, &opts, &ed, &board).unwrap();
            assert!(!dir.join(CAPTIONS).exists());
            if format == "webp" {
                let data = std::fs::read(&dest).unwrap();
                assert!(
                    data.get(8..12) == Some(b"WEBP")
                        && data.windows(4).filter(|w| *w == b"ANMF").count() >= 2
                );
                continue;
            }
            let mut cmd = encode::encoder().unwrap();
            let frames = cmd
                .arg("-i")
                .arg(&dest)
                .args([
                    "-vf",
                    "crop=320:108:160:252",
                    "-pix_fmt",
                    "gray",
                    "-f",
                    "rawvideo",
                    "pipe:1",
                ])
                .stdout(Stdio::piped())
                .output()
                .unwrap()
                .stdout;
            let n = 320 * 108;
            assert!(frames.len() > n * 10, "{format}: {}", frames.len());
            assert_eq!(
                frames[0..n].iter().filter(|b| **b > 140).count() > 50,
                visible
            );
            assert!(frames[frames.len() - n..].iter().all(|b| *b < 64));
        }
        assert!(!std::fs::read_dir(dir)
            .unwrap()
            .flatten()
            .any(|e| e.path().extension().is_some_and(|v| v == "ass")));
    }
    #[test]
    fn ordinary_text_is_never_sampled() {
        for mods in [&[][..], &[160], &[162, 165]] {
            assert_eq!(
                chord(|k, _| {
                    assert!(!(48..=90).contains(&k));
                    mods.contains(&k)
                }),
                None
            );
        }
        assert_eq!(
            chord(|k, _| [162, 160, 83].contains(&k)),
            Some((83, "Ctrl + Shift + S".into(), true))
        );
        assert_eq!(chord(|k, _| k == 37), Some((37, "Left".into(), false)));
    }
    #[test]
    fn edges_pause_and_clipped_captions() {
        let mut t = Timeline::default();
        let s = || chord(|k, _| [162, 83].contains(&k));
        t.update(0, s());
        t.update(2, None);
        t.update(45, s());
        t.update(60, s());
        t.reset();
        t.update(90, s());
        t.update(92, None);
        t.update(530, chord(|k, _| k == 37));
        assert_eq!(t.events.len(), 2);
        let mut style = Style {
            shortcuts: true,
            navigation: true,
            light: false,
            top: false,
            size: 48,
            hold: 1200,
        };
        let body = script(&t.events, style, 200..920, 800, 600)
            .unwrap()
            .unwrap();
        assert!(body.contains("0:00:00.00,0:00:00.33") && body.contains("0:00:00.33,0:00:00.72"));
        style.navigation = false;
        let body = script(&t.events, style, 200..920, 800, 600)
            .unwrap()
            .unwrap();
        assert!(!body.contains("Left") && body.contains("Ctrl + S"));
        style.shortcuts = false;
        assert!(script(&t.events, style, 200..920, 800, 600)
            .unwrap()
            .is_none())
    }
}
