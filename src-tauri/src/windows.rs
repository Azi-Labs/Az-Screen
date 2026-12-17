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
unsafe extern "system" fn enum_window(hwnd: HWND, p: LPARAM) -> i32 {
    if IsWindowVisible(hwnd) == 0 || IsIconic(hwnd) != 0 || hwnd == GetShellWindow() {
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
        (*(p as *mut Vec<Rect>)).push(b)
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
pub fn grab() -> Result<crate::geometry::Capture, String> {
    for _ in 0..2 {
        let screens = displays();
        let b = envelope(&screens)?;
        let mut candidates: Vec<Rect> = Vec::new();
        unsafe {
            EnumWindows(Some(enum_window), &mut candidates as *mut _ as isize);
        }
        let tile = desktop(b, &screens)?;
        if displays() == screens {
            return Ok((
                screens,
                candidates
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
