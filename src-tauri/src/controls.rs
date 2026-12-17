//! Query only the frontmost window underneath our frozen overlay.
use crate::{Rect, Status, View};
use std::sync::atomic::{AtomicBool, Ordering};
static RUNNING: AtomicBool = AtomicBool::new(false);
struct Release;
impl Drop for Release {
    fn drop(&mut self) {
        RUNNING.store(false, Ordering::Release)
    }
}
#[tauri::command]
pub async fn snap_controls(
    window: View,
    state: tauri::State<'_, Status>,
    id: u64,
    x: i32,
    y: i32,
) -> Result<Vec<Rect>, String> {
    state.check(&window, id)?;
    let root = state
        .scenes
        .lock()
        .unwrap()
        .get(window.label())
        .filter(|s| !s.pin && s.id == id)
        .and_then(|s| s.windows.iter().copied().find(|r| r.contains(x, y)));
    let Some(root) = root else { return Ok(vec![]) };
    if RUNNING.swap(true, Ordering::Acquire) {
        return Ok(vec![]);
    }
    let candidates = tauri::async_runtime::spawn_blocking(move || {
        let _release = Release;
        platform::query(root, x, y)
    })
    .await
    .unwrap_or_default();
    state.check(&window, id)?;
    Ok(refine(root, x, y, candidates))
}
fn refine(root: Rect, x: i32, y: i32, items: Vec<Rect>) -> Vec<Rect> {
    let mut list: Vec<_> = items
        .into_iter()
        .filter_map(|b| root.intersection(b))
        .filter(|b| *b != root && b.w >= 4 && b.h >= 4 && b.contains(x, y))
        .collect();
    list.sort_by_key(|r| r.w as i64 * r.h as i64);
    list.dedup();
    list.truncate(12);
    list
}
#[tauri::command]
pub async fn accessibility(prompt: bool) -> bool {
    platform::access(prompt)
}

#[cfg(windows)]
mod platform {
    use super::Rect;
    use windows::Win32::{Foundation::HWND, System::Com::*, UI::Accessibility::*};
    use windows_sys::Win32::{
        Foundation::{HWND as Raw, LPARAM, RECT},
        Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_EXTENDED_FRAME_BOUNDS},
        UI::WindowsAndMessaging::*,
    };
    pub fn access(_: bool) -> bool {
        true
    }
    struct Search {
        root: Rect,
        x: i32,
        y: i32,
        window: Raw,
    }
    unsafe extern "system" fn find_window(h: Raw, arg: LPARAM) -> i32 {
        let s = &mut *(arg as *mut Search);
        if IsWindowVisible(h) == 0 || IsIconic(h) != 0 {
            return 1;
        }
        let mut pid = 0;
        GetWindowThreadProcessId(h, &mut pid);
        if pid == std::process::id() {
            return 1;
        }
        let mut rc = RECT::default();
        if DwmGetWindowAttribute(
            h,
            DWMWA_EXTENDED_FRAME_BOUNDS as u32,
            (&mut rc as *mut RECT).cast(),
            size_of::<RECT>() as u32,
        ) != 0
            && GetWindowRect(h, &mut rc) == 0
        {
            return 1;
        }
        let r = Rect {
            x: rc.left,
            y: rc.top,
            w: rc.right - rc.left,
            h: rc.bottom - rc.top,
        };
        if r.contains(s.x, s.y) && r == s.root {
            s.window = h;
            return 0;
        }
        1
    }
    struct Com;
    impl Drop for Com {
        fn drop(&mut self) {
            unsafe { CoUninitialize() }
        }
    }
    pub fn query(root: Rect, x: i32, y: i32) -> Vec<Rect> {
        unsafe { walk(root, x, y).unwrap_or_default() }
    }
    unsafe fn walk(root: Rect, x: i32, y: i32) -> windows::core::Result<Vec<Rect>> {
        let mut s = Search {
            root,
            x,
            y,
            window: std::ptr::null_mut(),
        };
        EnumWindows(Some(find_window), &mut s as *mut _ as isize);
        if s.window.is_null() {
            return Ok(vec![]);
        }
        descend(s.window, x, y)
    }
    unsafe fn descend(handle: Raw, x: i32, y: i32) -> windows::core::Result<Vec<Rect>> {
        CoInitializeEx(None, COINIT_MULTITHREADED).ok()?;
        let _com = Com;
        let automation: IUIAutomation2 =
            CoCreateInstance(&CUIAutomation8, None, CLSCTX_INPROC_SERVER)?;
        automation.SetConnectionTimeout(140)?;
        automation.SetTransactionTimeout(110)?;
        let walker = automation.ControlViewWalker()?;
        let mut parent = automation.ElementFromHandle(HWND(handle))?;
        let mut result = vec![];
        let start = std::time::Instant::now();
        for _ in 0..18 {
            let mut item = walker.GetFirstChildElement(&parent);
            let mut next = None;
            for _ in 0..128 {
                if start.elapsed().as_millis() > 175 {
                    return Ok(result);
                }
                let Ok(el) = item else { break };
                if let Ok(b) = el.CurrentBoundingRectangle() {
                    let rect = Rect {
                        x: b.left,
                        y: b.top,
                        w: b.right.saturating_sub(b.left),
                        h: b.bottom.saturating_sub(b.top),
                    };
                    if rect.contains(x, y) {
                        result.push(rect);
                        next = Some(el);
                        break;
                    }
                }
                item = walker.GetNextSiblingElement(&el);
            }
            let Some(child) = next else { break };
            parent = child;
        }
        Ok(result)
    }
    #[test]
    #[ignore = "uses a synthetic off-screen Win32 window on an interactive desktop"]
    fn native_button() {
        use std::{ptr::null_mut, sync::mpsc, thread};
        use windows::core::w;
        let (tx, rx) = mpsc::sync_channel(1);
        let ui = thread::spawn(move || unsafe {
            let host = CreateWindowExW(
                WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW,
                w!("STATIC").as_ptr(),
                w!("Az test").as_ptr(),
                WS_POPUP,
                -28000,
                -28000,
                360,
                240,
                null_mut(),
                null_mut(),
                null_mut(),
                std::ptr::null(),
            );
            assert!(!host.is_null());
            let button = CreateWindowExW(
                0,
                w!("BUTTON").as_ptr(),
                w!("local").as_ptr(),
                WS_CHILD | WS_VISIBLE,
                24,
                35,
                140,
                48,
                host,
                null_mut(),
                null_mut(),
                std::ptr::null(),
            );
            assert!(!button.is_null());
            ShowWindow(host, SW_SHOWNOACTIVATE);
            let mut b = RECT::default();
            GetWindowRect(button, &mut b);
            tx.send((
                host as usize,
                Rect {
                    x: b.left,
                    y: b.top,
                    w: b.right - b.left,
                    h: b.bottom - b.top,
                },
            ))
            .unwrap();
            let mut msg = MSG::default();
            while IsWindow(host) != 0 && GetMessageW(&mut msg, null_mut(), 0, 0) > 0 {
                DispatchMessageW(&msg);
            }
        });
        let (host, expected) = rx.recv().unwrap();
        let hits = unsafe { descend(host as Raw, expected.x + 10, expected.y + 10) };
        unsafe {
            PostMessageW(host as Raw, WM_CLOSE, 0, 0);
        }
        ui.join().unwrap();
        assert!(hits.unwrap().contains(&expected));
    }
}
#[cfg(target_os = "macos")]
mod platform {
    use super::Rect;
    extern "C" {
        fn az_access(prompt: bool) -> bool;
        fn az_controls(root: Rect, x: i32, y: i32, items: *mut Rect, limit: usize) -> usize;
    }
    pub fn access(prompt: bool) -> bool {
        unsafe { az_access(prompt) }
    }
    pub fn query(root: Rect, x: i32, y: i32) -> Vec<Rect> {
        let mut boxes = [Rect::default(); 12];
        let n = unsafe { az_controls(root, x, y, boxes.as_mut_ptr(), boxes.len()) };
        boxes[..n.min(boxes.len())].to_vec()
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn clips_and_orders_only_controls_under_pointer() {
        let root = Rect {
            x: -150,
            y: 0,
            w: 300,
            h: 300,
        };
        let button = Rect {
            x: -110,
            y: 2,
            w: 24,
            h: 18,
        };
        let group = Rect {
            x: -210,
            y: -25,
            w: 260,
            h: 150,
        };
        assert_eq!(
            refine(
                root,
                -100,
                12,
                vec![root, group, button, button, Rect { x: 6, ..button }]
            ),
            vec![button, root.intersection(group).unwrap()]
        );
    }
}
