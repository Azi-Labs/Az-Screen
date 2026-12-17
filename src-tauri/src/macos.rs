use crate::geometry::{pixel_len, Rect, Tile};
use std::ffi::c_void;
type Windows = extern "C" fn(*mut c_void, Rect);
type Pixels = extern "C" fn(*mut c_void, Rect, usize, usize, *const u8) -> bool;
extern "C" {
    fn az_displays(ctx: *mut c_void, add: Windows);
    fn az_grab(ctx: *mut c_void, add: Windows, pixels: Pixels) -> i32;
    fn az_position(handle: *mut c_void, rect: Rect, set: bool) -> Rect;
    fn az_cursor() -> Rect;
    fn az_foreground() -> usize;
    fn az_restore(pid: usize);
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
pub fn grab() -> Result<crate::geometry::Capture, String> {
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
