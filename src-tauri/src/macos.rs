use crate::geometry::{pixel_len, Rect, Tile};
use std::ffi::c_void;
type Windows = extern "C" fn(*mut c_void, Rect);
type Pixels = extern "C" fn(*mut c_void, Rect, usize, usize, *const u8) -> bool;
extern "C" {
    fn az_displays(ctx: *mut c_void, add: Windows);
    fn az_grab(ctx: *mut c_void, add: Windows, pixels: Pixels) -> i32;
    fn az_position(handle: *mut c_void, rect: Rect, set: bool) -> Rect;
    fn az_prepare_overlay(handle: *mut c_void);
    fn az_show_overlay(handle: *mut c_void, focus: bool);
    fn az_activate_main(handle: *mut c_void);
    fn az_restore_level(handle: *mut c_void);
    fn az_display_scale(x: i32, y: i32) -> f64;
    fn az_clipboard_write_image(
        png: *const u8,
        len: usize,
        width: usize,
        height: usize,
        scale: f64,
    ) -> bool;
    fn az_clipboard_read_image(
        ctx: *mut c_void,
        emit: extern "C" fn(*mut c_void, *const u8, usize),
    ) -> bool;
    fn az_clipboard_write_text(utf8: *const std::ffi::c_char) -> bool;
    fn az_system_proxy(buf: *mut u8, cap: usize) -> usize;
    fn az_peek(handle: *mut c_void, active: bool);
    fn az_cursor() -> Rect;
    fn az_foreground() -> usize;
    fn az_restore(pid: usize);
}
pub fn scale_at(x: i32, y: i32) -> f64 {
    unsafe { az_display_scale(x, y) }.max(1.0)
}
pub fn prepare_overlay(w: &tauri::WebviewWindow) -> Result<(), String> {
    let h = w.ns_window().map_err(|e| e.to_string())?;
    unsafe { az_prepare_overlay(h) };
    Ok(())
}
pub fn show_overlay(w: &tauri::WebviewWindow, focus: bool) -> Result<(), String> {
    let h = w.ns_window().map_err(|e| e.to_string())?;
    unsafe { az_show_overlay(h, focus) };
    Ok(())
}
pub fn activate_main(w: &tauri::WebviewWindow) {
    if let Ok(h) = w.ns_window() {
        unsafe { az_activate_main(h) };
    }
}
pub fn restore_level(w: &tauri::WebviewWindow) {
    if let Ok(h) = w.ns_window() {
        unsafe { az_restore_level(h) };
    }
}
pub fn clipboard_write_image(
    png: &[u8],
    image: &image::RgbaImage,
    scale: f64,
) -> Result<String, String> {
    if unsafe {
        az_clipboard_write_image(
            png.as_ptr(),
            png.len(),
            image.width() as usize,
            image.height() as usize,
            scale,
        )
    } {
        Ok("已复制".into())
    } else {
        Err("剪贴板正被占用，请稍后重试".into())
    }
}
extern "C" fn collect_bytes(ctx: *mut c_void, p: *const u8, len: usize) {
    if !p.is_null() && len > 0 {
        let buf = unsafe { &mut *(ctx.cast::<Vec<u8>>()) };
        buf.extend_from_slice(unsafe { std::slice::from_raw_parts(p, len) });
    }
}
pub fn clipboard_read_image() -> Option<Result<image::RgbaImage, String>> {
    let mut raw = Vec::new();
    let ok = unsafe { az_clipboard_read_image((&mut raw as *mut Vec<u8>).cast(), collect_bytes) };
    if !ok || raw.is_empty() {
        return None;
    }
    Some(
        image::load_from_memory(&raw)
            .map(|v| v.into_rgba8())
            .map_err(|_| "剪贴板图片格式不受支持".into()),
    )
}
pub fn clipboard_write_text(text: &str) -> Result<(), String> {
    let c = std::ffi::CString::new(text).map_err(|_| "文字包含无效空字符".to_string())?;
    if unsafe { az_clipboard_write_text(c.as_ptr()) } {
        Ok(())
    } else {
        Err("暂时无法复制文字".into())
    }
}
pub fn system_proxy() -> Option<String> {
    let mut buf = [0u8; 512];
    let n = unsafe { az_system_proxy(buf.as_mut_ptr(), buf.len()) };
    if n == 0 || n >= buf.len() {
        return None;
    }
    std::str::from_utf8(&buf[..n]).ok().map(str::to_owned)
}
pub fn open_url(url: &str) -> Result<(), String> {
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return Err("仅支持打开 http/https 链接".into());
    }
    std::process::Command::new("open")
        .arg(url)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("无法打开链接 · {e}"))
}
pub fn cursor() -> [i32; 2] {
    let p = unsafe { az_cursor() };
    [p.x, p.y]
}
pub fn foreground() -> usize {
    unsafe { az_foreground() }
}
pub fn restore(pid: usize) {
    unsafe { az_restore(pid) }
}
pub fn bounds(w: &tauri::WebviewWindow) -> Result<Rect, String> {
    let h = w.ns_window().map_err(|e| e.to_string())?;
    Ok(unsafe { az_position(h, Rect::default(), false) })
}
pub fn place(w: &tauri::WebviewWindow, r: Rect) -> Result<(), String> {
    let h = w.ns_window().map_err(|e| e.to_string())?;
    unsafe {
        az_position(h, r, true);
    }
    Ok(())
}
#[derive(Default)]
struct Buffer {
    windows: Vec<Rect>,
    frames: Vec<Tile>,
}
extern "C" fn add(ctx: *mut c_void, r: Rect) {
    unsafe { (*ctx.cast::<Buffer>()).windows.push(r) }
}
extern "C" fn pixels(ctx: *mut c_void, r: Rect, w: usize, h: usize, p: *const u8) -> bool {
    let Ok(n) = pixel_len(w, h) else { return false };
    if p.is_null() {
        return false;
    }
    let bytes = unsafe { std::slice::from_raw_parts(p, n) }.to_vec();
    if let Ok(t) = Tile::new(r, w, h, bytes) {
        unsafe { (*ctx.cast::<Buffer>()).frames.push(t) };
        return true;
    }
    false
}
pub fn displays() -> Vec<Rect> {
    let mut b = Buffer::default();
    unsafe { az_displays((&mut b as *mut Buffer).cast(), add) }
    b.windows.sort_by_key(|r| (r.x, r.y));
    b.windows
}
pub fn peek(w: &crate::View, active: bool) -> Result<(), String> {
    let h = w.ns_window().map_err(|e| e.to_string())?;
    unsafe { az_peek(h, active) }
    Ok(())
}
// The editor is above the normal window layer used for snap candidates.
pub fn grab(_exclude: Option<&crate::View>) -> Result<crate::geometry::Capture, String> {
    let mut b = Buffer::default();
    let error = unsafe { az_grab((&mut b as *mut Buffer).cast(), add, pixels) };
    match error {
        0 if !b.frames.is_empty() => {
            let mut screens: Vec<_> = b.frames.iter().map(|f| f.bounds).collect();
            screens.sort_by_key(|r| (r.x, r.y));
            Ok((screens, b.windows, b.frames))
        }
        1 => Err("请在系统设置的隐私与安全性中允许 Az-Screen 录制屏幕，按提示重新打开应用".into()),
        3 => Err("屏幕图像超出内存预算".into()),
        _ => Err("系统未及时返回画面，请重新截图".into()),
    }
}

extern "C" {
    fn az_stream_start(area: Rect, fps: u32, cursor: bool, audio: bool) -> *mut c_void;
    fn az_stream_video(
        h: *mut c_void,
        ctx: *mut c_void,
        emit: extern "C" fn(*mut c_void, usize, usize, usize, *const u8) -> bool,
    ) -> bool;
    fn az_stream_audio(h: *mut c_void, out: *mut i16, cap: usize) -> usize;
    fn az_microphone_access() -> bool;
    fn az_record_outline(area: Rect, active: bool);
    fn az_scroll_check(handle: *mut c_void) -> bool;
    fn az_scroll_read(handle: *mut c_void, ctx: *mut c_void, emit: Pixels) -> bool;
    fn az_scroll_wheel(handle: *mut c_void, x: i32, y: i32, horizontal: bool) -> bool;
    fn az_scroll_stop(handle: *mut c_void);
}
// Owned retained Objective-C stream. Access is serialized by the session lock.
pub struct ScrollSource(usize);
impl Drop for ScrollSource {
    fn drop(&mut self) {
        unsafe { az_scroll_stop(self.0 as *mut c_void) }
    }
}
impl ScrollSource {
    pub fn open(w: &crate::View, _full: Rect, area: Rect, dock: Rect) -> Result<Self, String> {
        place(w, dock)?;
        let handle = unsafe { az_stream_start(area, 0, false, false) };
        if handle.is_null() {
            return Err("无法启动滚动采集，请检查屏幕录制权限和选区".into());
        }
        Ok(Self(handle as usize))
    }
    pub fn check(&self) -> Result<(), String> {
        if unsafe { az_scroll_check(self.0 as *mut c_void) } {
            Ok(())
        } else {
            Err("原窗口已移动或被遮挡，请恢复窗口后继续".into())
        }
    }
    pub fn sample(&self) -> Result<Tile, String> {
        let mut b = Buffer::default();
        if !unsafe {
            az_scroll_read(
                self.0 as *mut c_void,
                (&mut b as *mut Buffer).cast(),
                pixels,
            )
        } {
            return Err("滚动画面暂不可用，请重试".into());
        }
        b.frames.pop().ok_or_else(|| "没有新的滚动画面".into())
    }
    pub fn wheel(&self, x: i32, y: i32, horizontal: bool) -> Result<(), String> {
        if unsafe { az_scroll_wheel(self.0 as *mut c_void, x, y, horizontal) } {
            Ok(())
        } else {
            Err("请保持目标窗口在前台，并在设置里允许辅助功能。也可手动滚动".into())
        }
    }
}
pub fn reset_scroll(w: &crate::View, full: Rect) -> Result<(), String> {
    place(w, full)
}

pub fn record_panel(w: &crate::View, area: Rect, dock: Rect, active: bool) -> Result<(), String> {
    unsafe {
        az_record_outline(area, active);
    }
    place(w, dock)
}
pub fn prepare_stage(w: &crate::View) -> Result<(), String> {
    extern "C" {
        fn az_stage_window(handle: *mut c_void);
    }
    unsafe { az_stage_window(w.ns_window().map_err(|e| e.to_string())?) }
    Ok(())
}
pub fn request_mic() -> bool {
    unsafe { az_microphone_access() }
}
pub struct RecordSource {
    stream: ScrollSource,
    bytes: Vec<u8>,
    width: usize,
    height: usize,
}
extern "C" fn bgra(ctx: *mut c_void, w: usize, h: usize, stride: usize, p: *const u8) -> bool {
    if p.is_null() || pixel_len(w, h).is_err() || stride < w * 4 {
        return false;
    }
    let v = unsafe { &mut *(ctx.cast::<RecordSource>()) };
    v.width = w;
    v.height = h;
    v.bytes.resize(w * h * 4, 0);
    for (i, row) in v.bytes.chunks_exact_mut(w * 4).enumerate() {
        row.copy_from_slice(unsafe { std::slice::from_raw_parts(p.add(i * stride), w * 4) });
    }
    true
}
impl RecordSource {
    pub fn new(area: Rect, fps: u32, cursor: bool, audio: bool) -> Result<Self, String> {
        let handle = unsafe { az_stream_start(area, fps, cursor, audio) };
        if handle.is_null() {
            return Err("无法启动录制，请检查屏幕与音频录制权限和选区尺寸".into());
        }
        Ok(Self {
            stream: ScrollSource(handle as usize),
            bytes: vec![],
            width: 0,
            height: 0,
        })
    }
    pub fn frame(&mut self) -> Result<(usize, usize, &[u8]), String> {
        if !unsafe {
            az_stream_video(
                self.stream.0 as *mut c_void,
                (self as *mut Self).cast(),
                bgra,
            )
        } {
            return Err("录屏画面已中断".into());
        }
        Ok((self.width, self.height, &self.bytes))
    }
    pub fn audio(&self) -> Vec<i16> {
        let mut data = Vec::with_capacity(192000);
        let n = unsafe {
            az_stream_audio(
                self.stream.0 as *mut c_void,
                data.as_mut_ptr(),
                data.capacity(),
            )
        };
        unsafe { data.set_len(n) };
        data
    }
}
