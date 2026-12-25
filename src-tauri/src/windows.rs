use crate::geometry::{envelope, pixel_len, Rect, Tile};
use std::ptr::{null, null_mut};
use windows_sys::Win32::{
    Foundation::*,
    Graphics::{Dwm::*, Gdi::*},
    UI::WindowsAndMessaging::*,
};

fn rect(r: RECT) -> Rect {
    Rect {
        x: r.left,
        y: r.top,
        w: r.right - r.left,
        h: r.bottom - r.top,
    }
}
unsafe extern "system" fn enumerate_screens(_: HMONITOR, _: HDC, r: *mut RECT, p: LPARAM) -> i32 {
    let screens = &mut *(p as *mut Vec<Rect>);
    let b = rect(*r);
    if b.w > 0 && b.h > 0 && !screens.contains(&b) {
        screens.push(b)
    }
    1
}
pub fn displays() -> Vec<Rect> {
    let mut v: Vec<Rect> = Vec::new();
    unsafe {
        EnumDisplayMonitors(
            null_mut(),
            null(),
            Some(enumerate_screens),
            &mut v as *mut _ as isize,
        );
    }
    v.sort_by_key(|r| (r.x, r.y));
    v
}
pub fn cursor() -> [i32; 2] {
    let mut p = POINT::default();
    unsafe {
        GetCursorPos(&mut p);
    }
    [p.x, p.y]
}
struct Candidates {
    excluded: HWND,
    windows: Vec<Rect>,
}
unsafe extern "system" fn enum_window(hwnd: HWND, p: LPARAM) -> i32 {
    let list = &mut *(p as *mut Candidates);
    if hwnd == list.excluded
        || IsWindowVisible(hwnd) == 0
        || IsIconic(hwnd) != 0
        || hwnd == GetShellWindow()
    {
        return 1;
    }
    let style = GetWindowLongW(hwnd, GWL_EXSTYLE) as u32;
    if style & WS_EX_TRANSPARENT != 0 {
        return 1;
    }
    let mut cloaked: u32 = 0;
    DwmGetWindowAttribute(
        hwnd,
        DWMWA_CLOAKED as u32,
        (&mut cloaked as *mut u32).cast(),
        4,
    );
    if cloaked != 0 {
        return 1;
    }
    let mut r = RECT::default();
    if DwmGetWindowAttribute(
        hwnd,
        DWMWA_EXTENDED_FRAME_BOUNDS as u32,
        (&mut r as *mut RECT).cast(),
        size_of::<RECT>() as u32,
    ) != 0
        && GetWindowRect(hwnd, &mut r) == 0
    {
        return 1;
    }
    let b = rect(r);
    if b.w >= 28 && b.h >= 24 {
        list.windows.push(b)
    }
    1
}
struct Surface {
    screen: HDC,
    memory: HDC,
    bitmap: HBITMAP,
    previous: HGDIOBJ,
}
impl Drop for Surface {
    fn drop(&mut self) {
        unsafe {
            if !self.previous.is_null() {
                SelectObject(self.memory, self.previous);
            }
            if !self.bitmap.is_null() {
                DeleteObject(self.bitmap);
            }
            if !self.memory.is_null() {
                DeleteDC(self.memory);
            }
            if !self.screen.is_null() {
                ReleaseDC(null_mut(), self.screen);
            }
        }
    }
}
fn desktop(b: Rect, monitors: &[Rect]) -> Result<Tile, String> {
    let len = pixel_len(b.w as usize, b.h as usize)?;
    let mut bytes = Vec::with_capacity(len);
    unsafe {
        let mut dc = Surface {
            screen: GetDC(null_mut()),
            memory: null_mut(),
            bitmap: null_mut(),
            previous: null_mut(),
        };
        if dc.screen.is_null() {
            return Err("桌面暂不可访问".into());
        }
        dc.memory = CreateCompatibleDC(dc.screen);
        if dc.memory.is_null() {
            return Err("无法创建设备上下文".into());
        }
        let info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: b.w,
                biHeight: -b.h,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut bits = null_mut();
        dc.bitmap = CreateDIBSection(dc.screen, &info, DIB_RGB_COLORS, &mut bits, null_mut(), 0);
        if dc.bitmap.is_null() || bits.is_null() {
            return Err("无法分配截图缓冲区".into());
        }
        dc.previous = SelectObject(dc.memory, dc.bitmap);
        if dc.previous.is_null()
            || BitBlt(
                dc.memory,
                0,
                0,
                b.w,
                b.h,
                dc.screen,
                b.x,
                b.y,
                SRCCOPY | CAPTUREBLT,
            ) == 0
        {
            return Err("系统未能读取桌面画面".into());
        }
        GdiFlush();
        bytes.extend_from_slice(std::slice::from_raw_parts(bits.cast::<u8>(), len));
    }
    // Preserve transparent gaps in non-rectangular monitor arrangements.
    for px in bytes.chunks_exact_mut(4) {
        px.swap(0, 2);
        px[3] = 0;
    }
    for m in monitors {
        for y in m.y..m.y + m.h {
            let start = (((y - b.y) * b.w + m.x - b.x) * 4) as usize;
            for a in bytes[start + 3..start + (m.w * 4) as usize]
                .iter_mut()
                .step_by(4)
            {
                *a = 255
            }
        }
    }
    Tile::new(b, b.w as usize, b.h as usize, bytes)
}
// Keep the focused WebView alive for F5 key-up. An empty region exposes
// the desktop to the compositor, without sending key repeats to the app below.
pub fn peek(w: &crate::View, active: bool) -> Result<(), String> {
    let hwnd = w.hwnd().map_err(|e| e.to_string())?.0 as HWND;
    let b = if active { Rect::default() } else { bounds(w)? };
    unsafe {
        let region = CreateRectRgn(0, 0, b.w, b.h);
        if region.is_null() {
            return Err("无法调整截图层".into());
        }
        if SetWindowRgn(hwnd, region, 1) == 0 {
            DeleteObject(region);
            return Err("无法调整截图层".into());
        }
        // Clearing an empty region directly can leave WebView2 with a
        // NULLREGION. Expand it first, then remove the explicit size limit.
        if !active {
            reset_scroll(w, b)?;
        }
        DwmFlush();
    }
    Ok(())
}
pub fn grab(exclude: Option<&crate::View>) -> Result<crate::geometry::Capture, String> {
    let excluded = match exclude {
        Some(w) => w.hwnd().map_err(|e| e.to_string())?.0 as HWND,
        None => null_mut(),
    };
    for _ in 0..2 {
        let screens = displays();
        let b = envelope(&screens)?;
        let mut candidates = Candidates {
            excluded,
            windows: Vec::new(),
        };
        unsafe {
            EnumWindows(Some(enum_window), &mut candidates as *mut _ as isize);
        }
        let tile = desktop(b, &screens)?;
        if displays() == screens {
            return Ok((
                screens,
                candidates
                    .windows
                    .into_iter()
                    .filter_map(|w| w.intersection(b))
                    .collect(),
                vec![tile],
            ));
        }
    }
    Err("显示器布局发生变化，请重新截图".into())
}
pub fn place(w: &tauri::WebviewWindow, r: Rect) -> Result<(), String> {
    let hwnd = w.hwnd().map_err(|e| e.to_string())?.0 as HWND;
    unsafe {
        if SetWindowPos(hwnd, HWND_TOPMOST, r.x, r.y, r.w, r.h, SWP_NOACTIVATE) == 0 {
            return Err("无法定位窗口".into());
        }
    }
    Ok(())
}
pub fn bounds(w: &tauri::WebviewWindow) -> Result<Rect, String> {
    let mut r = RECT::default();
    if unsafe { GetWindowRect(w.hwnd().map_err(|e| e.to_string())?.0 as HWND, &mut r) } == 0 {
        return Err("无法读取窗口位置".into());
    }
    Ok(rect(r))
}
pub fn foreground() -> usize {
    unsafe { GetForegroundWindow() as usize }
}

// WebView2 maps the buffer into this window only. It is released immediately
// after putImageData. Older runtimes fall back to the raw Tauri frame command.
pub fn share(
    view: tauri::webview::PlatformWebview,
    id: u64,
    index: usize,
    data: &[u8],
) -> windows_core::Result<()> {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2Environment12, ICoreWebView2_17, COREWEBVIEW2_SHARED_BUFFER_ACCESS_READ_ONLY,
    };
    use windows_core::{Interface, HSTRING};
    unsafe {
        let web: ICoreWebView2_17 = view.controller().CoreWebView2()?.cast()?;
        let env: ICoreWebView2Environment12 = view.environment().cast()?;
        let buffer = env.CreateSharedBuffer(data.len() as u64)?;
        let mut start = std::ptr::null_mut();
        buffer.Buffer(&mut start)?;
        if start.is_null() {
            return Err(windows_core::Error::empty());
        }
        std::ptr::copy_nonoverlapping(data.as_ptr(), start, data.len());
        let info = HSTRING::from(serde_json::json!({"id":id,"index":index}).to_string());
        web.PostSharedBufferToScript(&buffer, COREWEBVIEW2_SHARED_BUFFER_ACCESS_READ_ONLY, &info)?;
        Ok(())
    }
}
pub fn scale_at(_x: i32, _y: i32) -> f64 {
    1.0
}
pub fn prepare_overlay(_w: &tauri::WebviewWindow) -> Result<(), String> {
    Ok(())
}
pub fn show_overlay(w: &tauri::WebviewWindow, focus: bool) -> Result<(), String> {
    w.show().map_err(|e| e.to_string())?;
    if focus {
        w.set_focus().map_err(|e| e.to_string())?;
    }
    Ok(())
}
pub fn activate_main(w: &tauri::WebviewWindow) {
    let _ = w.set_focus();
}
pub fn restore_level(w: &tauri::WebviewWindow) {
    let _ = w.set_always_on_top(true);
}
pub fn clipboard_write_image(
    _png: &[u8],
    image: &image::RgbaImage,
    _scale: f64,
) -> Result<String, String> {
    for delay in [0, 25, 60, 120] {
        std::thread::sleep(std::time::Duration::from_millis(delay));
        if arboard::Clipboard::new()
            .and_then(|mut clip| {
                clip.set_image(arboard::ImageData {
                    width: image.width() as usize,
                    height: image.height() as usize,
                    bytes: std::borrow::Cow::Borrowed(image.as_raw()),
                })
            })
            .is_ok()
        {
            return Ok("已复制".into());
        }
    }
    Err("剪贴板正被占用，请稍后重试".into())
}
pub fn clipboard_read_image() -> Option<Result<image::RgbaImage, String>> {
    let mut clipboard = arboard::Clipboard::new().ok()?;
    if let Ok(img) = clipboard.get_image() {
        return Some(
            image::RgbaImage::from_raw(img.width as u32, img.height as u32, img.bytes.into_owned())
                .ok_or_else(|| "剪贴板图像尺寸无效".into()),
        );
    }
    if let Ok(files) = clipboard.get().file_list() {
        for path in files {
            let ext = path
                .extension()
                .and_then(|s| s.to_str())
                .map(str::to_ascii_lowercase);
            if matches!(
                ext.as_deref(),
                Some("png" | "jpg" | "jpeg" | "webp" | "gif" | "bmp" | "tif" | "tiff")
            ) && path.metadata().is_ok_and(|m| m.len() > 0 && m.len() <= 64 * 1024 * 1024)
            {
                return Some(
                    image::open(&path)
                        .map(|v| v.into_rgba8())
                        .map_err(|_| "无法读取剪贴板中的图片文件".into()),
                );
            }
        }
    }
    None
}
pub fn clipboard_write_text(text: &str) -> Result<(), String> {
    arboard::Clipboard::new()
        .and_then(|mut c| c.set_text(text))
        .map_err(|_| "暂时无法复制文字".to_string())
}
pub fn system_proxy() -> Option<String> {
    None
}
pub fn open_url(url: &str) -> Result<(), String> {
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return Err("仅支持打开 http/https 链接".into());
    }
    std::process::Command::new("rundll32")
        .args(["url.dll,FileProtocolHandler", url])
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("无法打开链接 · {e}"))
}
pub fn restore(hwnd: usize) {
    unsafe {
        let f = GetForegroundWindow();
        let mut pid = 0;
        GetWindowThreadProcessId(f, &mut pid);
        if hwnd != 0 && (f.is_null() || pid == std::process::id()) && IsWindow(hwnd as HWND) != 0 {
            SetForegroundWindow(hwnd as HWND);
        }
    }
}

// Cut a physical hole in the existing window. Nothing from the toolbar or the
// frozen frame can cover this rectangle, and the OS routes manual gestures.
pub struct ScrollSource {
    area: Rect,
    shot: usize,
    target: usize,
    pid: u32,
    initial: Rect,
}
fn target_bounds(target: usize) -> Result<Rect, String> {
    let mut bounds = RECT::default();
    if unsafe { GetWindowRect(target as HWND, &mut bounds) } == 0 {
        return Err("目标窗口不可用".into());
    }
    Ok(rect(bounds))
}
fn root_at(x: i32, y: i32) -> usize {
    unsafe { GetAncestor(WindowFromPoint(POINT { x, y }), GA_ROOT) as usize }
}
fn reveal_region(shot: HWND, full: Rect, area: Rect) -> Result<(), String> {
    let x = area.x - full.x;
    let y = area.y - full.y;
    unsafe {
        let outer = CreateRectRgn(0, 0, full.w, full.h);
        let hole = CreateRectRgn(x, y, x + area.w, y + area.h);
        let valid =
            !outer.is_null() && !hole.is_null() && CombineRgn(outer, outer, hole, RGN_DIFF) > 1;
        if !hole.is_null() {
            DeleteObject(hole);
        }
        if !valid || SetWindowRgn(shot, outer, 1) == 0 {
            if !outer.is_null() {
                DeleteObject(outer);
            }
            return Err("无法移开截图层，请调整选区后重试".into());
        }
        DwmFlush();
    }
    Ok(())
}
fn post_wheel(child: HWND, x: i32, y: i32, horizontal: bool) -> Result<(), String> {
    unsafe {
        let (msg, delta) = if horizontal {
            (WM_MOUSEHWHEEL, 120i16)
        } else {
            (WM_MOUSEWHEEL, -120i16)
        };
        let pos = ((x as u16 as usize) | ((y as u16 as usize) << 16)) as isize;
        if PostMessageW(child, msg, (delta as u16 as usize) << 16, pos) == 0 {
            return Err("目标未接受滚轮消息，请手动滚动".into());
        }
    }
    Ok(())
}
impl ScrollSource {
    pub fn open(w: &crate::View, full: Rect, area: Rect, _dock: Rect) -> Result<Self, String> {
        let shot = w.hwnd().map_err(|e| e.to_string())?.0 as HWND;
        reveal_region(shot, full, area)?;
        let target = root_at(area.x + area.w / 2, area.y + area.h / 2);
        let mut pid = 0;
        unsafe {
            GetWindowThreadProcessId(target as HWND, &mut pid);
        }
        if target == 0 || pid == 0 || pid == std::process::id() {
            return Err("请框选其他窗口中的滚动内容".into());
        }
        Ok(Self {
            area,
            shot: shot as usize,
            target,
            pid,
            initial: target_bounds(target)?,
        })
    }
    pub fn check(&self) -> Result<(), String> {
        let r = self.area;
        let mut pid = 0;
        unsafe {
            GetWindowThreadProcessId(self.target as HWND, &mut pid);
        }
        if pid != self.pid
            || root_at(r.x + r.w / 2, r.y + r.h / 2) != self.target
            || target_bounds(self.target)? != self.initial
        {
            return Err("原窗口已移动或被遮挡，请恢复窗口后继续".into());
        }
        Ok(())
    }
    pub fn sample(&self) -> Result<Tile, String> {
        desktop(self.area, &[self.area])
    }
    pub fn wheel(&self, x: i32, y: i32, horizontal: bool) -> Result<(), String> {
        self.check()?;
        let fg = foreground();
        if !self.area.contains(x, y)
            || root_at(x, y) != self.target
            || !(fg == self.target || fg == self.shot)
        {
            return Err("焦点或鼠标已离开目标，自动滚动已停止".into());
        }
        unsafe {
            let child = WindowFromPoint(POINT { x, y });
            if GetAncestor(child, GA_ROOT) as usize != self.target {
                return Err("鼠标已离开目标".into());
            }
            post_wheel(child, x, y, horizontal)?;
        }
        Ok(())
    }
}
pub fn reset_scroll(w: &crate::View, _full: Rect) -> Result<(), String> {
    let shot = w.hwnd().map_err(|e| e.to_string())?.0 as HWND;
    if unsafe { SetWindowRgn(shot, null_mut(), 1) } == 0 {
        return Err("无法恢复截图层，请重新截图".into());
    }
    Ok(())
}

#[test]
#[ignore = "Windows region and wheel routing on a private hidden test window"]
fn native_scroll_window() {
    use windows::core::w;
    unsafe {
        let full = Rect {
            x: -28000,
            y: -28000,
            w: 900,
            h: 670,
        };
        let area = Rect {
            x: full.x + 55,
            y: full.y + 44,
            w: 610,
            h: 420,
        };
        let hwnd = CreateWindowExW(
            WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW,
            w!("STATIC").as_ptr(),
            w!("Az scroll test").as_ptr(),
            WS_POPUP,
            full.x,
            full.y,
            full.w,
            full.h,
            null_mut(),
            null_mut(),
            null_mut(),
            null(),
        );
        assert!(!hwnd.is_null());
        reveal_region(hwnd, full, area).unwrap();
        let r = CreateRectRgn(0, 0, 0, 0);
        assert!(!r.is_null());
        assert!(GetWindowRgn(hwnd, r) > 1);
        for (x, y) in [
            (54, 44),
            (55, 43),
            (55, 44),
            (664, 463),
            (665, 463),
            (664, 464),
        ] {
            assert_eq!(
                PtInRegion(r, x, y) == 0,
                area.contains(full.x + x, full.y + y)
            );
        }
        DeleteObject(r);
        assert_ne!(SetWindowRgn(hwnd, null_mut(), 1), 0);
        for (horizontal, msg, delta) in
            [(false, WM_MOUSEWHEEL, -120i16), (true, WM_MOUSEHWHEEL, 120)]
        {
            post_wheel(hwnd, area.x, area.y, horizontal).unwrap();
            let mut received = MSG::default();
            assert_ne!(PeekMessageW(&mut received, hwnd, msg, msg, PM_REMOVE), 0);
            assert_eq!(received.hwnd, hwnd);
            assert_eq!((received.wParam >> 16) as i16, delta);
            assert_eq!(received.lParam as i16 as i32, area.x);
            assert_eq!((received.lParam >> 16) as i16 as i32, area.y);
        }
        DestroyWindow(hwnd);
    }
}

// A hollow native popup paints only *outside* the recording. It never
// receives focus or pointer input. Create/destroy it on the event loop.
fn outline(owner: usize, r: Rect, active: bool) {
    use windows::core::w;
    thread_local! {static BORDER:std::cell::Cell<HWND>=const{std::cell::Cell::new(null_mut())};}
    BORDER.with(|slot| unsafe {
        let old = slot.replace(null_mut());
        if !old.is_null() {
            DestroyWindow(old);
        }
        if !active {
            return;
        }
        let module = GetWindowLongPtrW(owner as HWND, GWLP_HINSTANCE) as HINSTANCE;
        let class = w!("AzScreen.RecordOutline").as_ptr();
        static CLASS: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
        if !*CLASS.get_or_init(|| {
            let brush = CreateSolidBrush(0x00504aea);
            let wc = WNDCLASSW {
                lpfnWndProc: Some(DefWindowProcW),
                hInstance: module,
                hbrBackground: brush,
                lpszClassName: class,
                ..Default::default()
            };
            if RegisterClassW(&wc) == 0 {
                DeleteObject(brush);
                return false;
            }
            true
        }) {
            return;
        }
        let full = Rect {
            x: r.x - 2,
            y: r.y - 2,
            w: r.w + 4,
            h: r.h + 4,
        };
        let border = CreateWindowExW(
            WS_EX_TOOLWINDOW | WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_NOACTIVATE,
            class,
            null(),
            WS_POPUP,
            full.x,
            full.y,
            full.w,
            full.h,
            owner as HWND,
            null_mut(),
            module,
            null(),
        );
        if border.is_null() {
            return;
        }
        if SetLayeredWindowAttributes(border, 0, 220, LWA_ALPHA) == 0
            || reveal_region(border, full, r).is_err()
        {
            DestroyWindow(border);
            return;
        }
        SetWindowPos(
            border,
            HWND_TOPMOST,
            0,
            0,
            0,
            0,
            SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE | SWP_SHOWWINDOW,
        );
        slot.set(border);
    })
}
// The floating controls stay interactive while GDI copies the live region.
pub fn record_panel(w: &crate::View, area: Rect, dock: Rect, active: bool) -> Result<(), String> {
    let hwnd = w.hwnd().map_err(|e| e.to_string())?.0 as HWND;
    unsafe {
        if active {
            if SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE) == 0
                && area.intersection(dock).is_some()
            {
                return Err("当前桌面无法隐藏录屏工具栏，请在选区上下留出位置".into());
            }
        } else {
            SetWindowDisplayAffinity(hwnd, WDA_NONE);
        }
    }
    let owner = hwnd as usize;
    w.run_on_main_thread(move || outline(owner, area, active))
        .map_err(|e| e.to_string())?;
    place(w, dock)?;
    unsafe {
        DwmFlush();
    }
    Ok(())
}
pub struct RecordSource {
    dc: Surface,
    bits: *const u8,
    area: Rect,
    cursor: bool,
}
impl RecordSource {
    pub fn new(area: Rect, _fps: u32, cursor: bool, _audio: bool) -> Result<Self, String> {
        pixel_len(area.w as usize, area.h as usize)?;
        unsafe {
            let mut dc = Surface {
                screen: GetDC(null_mut()),
                memory: null_mut(),
                bitmap: null_mut(),
                previous: null_mut(),
            };
            if dc.screen.is_null() {
                return Err("无法访问录屏桌面".into());
            }
            dc.memory = CreateCompatibleDC(dc.screen);
            if dc.memory.is_null() {
                return Err("录屏设备不可用".into());
            }
            let info = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER {
                    biSize: size_of::<BITMAPINFOHEADER>() as u32,
                    biWidth: area.w,
                    biHeight: -area.h,
                    biPlanes: 1,
                    biBitCount: 32,
                    biCompression: BI_RGB,
                    ..Default::default()
                },
                ..Default::default()
            };
            let mut bits = null_mut();
            dc.bitmap =
                CreateDIBSection(dc.screen, &info, DIB_RGB_COLORS, &mut bits, null_mut(), 0);
            if dc.bitmap.is_null() || bits.is_null() {
                return Err("无法分配录屏缓冲区".into());
            }
            dc.previous = SelectObject(dc.memory, dc.bitmap);
            if dc.previous.is_null() {
                return Err("无法准备录屏画面".into());
            }
            Ok(Self {
                dc,
                bits: bits.cast(),
                area,
                cursor,
            })
        }
    }
    pub fn frame(&mut self) -> Result<(usize, usize, &[u8]), String> {
        self.copy_from(self.dc.screen)
    }
    fn copy_from(&mut self, source: HDC) -> Result<(usize, usize, &[u8]), String> {
        let r = self.area;
        let (w, h) = (r.w as usize, r.h as usize);
        unsafe {
            if BitBlt(
                self.dc.memory,
                0,
                0,
                r.w,
                r.h,
                source,
                r.x,
                r.y,
                SRCCOPY | CAPTUREBLT,
            ) == 0
            {
                return Err("录屏画面读取失败".into());
            }
            if self.cursor {
                let mut info = CURSORINFO {
                    cbSize: size_of::<CURSORINFO>() as u32,
                    ..Default::default()
                };
                if GetCursorInfo(&mut info) != 0 && info.flags == CURSOR_SHOWING {
                    let mut icon = ICONINFO::default();
                    if GetIconInfo(info.hCursor, &mut icon) != 0 {
                        DrawIconEx(
                            self.dc.memory,
                            info.ptScreenPos.x - r.x - icon.xHotspot as i32,
                            info.ptScreenPos.y - r.y - icon.yHotspot as i32,
                            info.hCursor,
                            0,
                            0,
                            0,
                            null_mut(),
                            DI_NORMAL,
                        );
                        if !icon.hbmMask.is_null() {
                            DeleteObject(icon.hbmMask);
                        }
                        if !icon.hbmColor.is_null() {
                            DeleteObject(icon.hbmColor);
                        }
                    }
                }
            }
            GdiFlush();
            Ok((w, h, std::slice::from_raw_parts(self.bits, w * h * 4)))
        }
    }
}

#[test]
#[ignore = "Windows GDI capture from a synthetic memory DC only"]
fn recording_region_bgra() {
    let canvas = RecordSource::new(
        Rect {
            x: 0,
            y: 0,
            w: 450,
            h: 290,
        },
        24,
        false,
        false,
    )
    .unwrap();
    let mut region = RecordSource::new(
        Rect {
            x: 13,
            y: 21,
            w: 321,
            h: 181,
        },
        24,
        false,
        false,
    )
    .unwrap();
    let input = canvas.dc.memory;
    unsafe {
        assert_ne!(PatBlt(input, 0, 0, 450, 290, WHITENESS), 0);
        assert_ne!(SetPixelV(input, 13, 21, 0x00093177), 0);
        assert_ne!(SetPixelV(input, 333, 201, 0x00d64428), 0);
    }
    let (width, height, raw) = region.copy_from(input).unwrap();
    assert_eq!((width, height, raw.len()), (321, 181, 321 * 181 * 4));
    assert_eq!(&raw[..3], &[9, 49, 119]);
    assert_eq!(&raw[4..7], &[255, 255, 255]);
    assert_eq!(&raw[raw.len() - 4..raw.len() - 1], &[214, 68, 40]);
    let address = raw.as_ptr();
    unsafe {
        assert_ne!(PatBlt(input, 13, 21, 321, 181, BLACKNESS), 0);
    }
    let (_, _, next) = region.copy_from(input).unwrap();
    assert_eq!(next.as_ptr(), address);
    assert_eq!(&next[..3], &[0, 0, 0]);
}
