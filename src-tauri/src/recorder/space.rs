//! Keep enough room to remux the fragmented take on the cache volume.
//! Check the chosen export directory separately, as it may be on another drive.
use super::{Options, Result, VIDEO};
use std::path::Path;

const MIB: u64 = 1024 * 1024;
const HEADROOM: u64 = 32 * MIB;
#[cfg(windows)]
fn available(dir: &Path) -> Option<u64> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
    let mut path: Vec<_> = dir.as_os_str().encode_wide().collect();
    if !path.ends_with(&[b'\\' as u16]) {
        path.push(b'\\' as u16);
    }
    path.push(0);
    let mut free = 0;
    // SAFETY: NUL-terminated directory and an exclusive, live output pointer.
    let ok = unsafe {
        GetDiskFreeSpaceExW(
            path.as_ptr(),
            &mut free,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        )
    };
    (ok != 0).then_some(free)
}
#[cfg(target_os = "macos")]
fn available(dir: &Path) -> Option<u64> {
    use std::{
        ffi::{c_char, CString},
        os::unix::ffi::OsStrExt,
    };
    extern "C" {
        fn az_free_space(path: *const c_char) -> u64;
    }
    let path = CString::new(dir.as_os_str().as_bytes()).ok()?;
    // SAFETY: statfs reads this path synchronously and does not retain it.
    let free = unsafe { az_free_space(path.as_ptr()) };
    (free != u64::MAX).then_some(free)
}
fn check(free: Option<u64>, required: u64, label: &str) -> Result<()> {
    // Some network shares don't report free space. Let actual I/O decide there.
    if let Some(n) = free.filter(|n| *n < required) {
        return Err(format!(
            "{label}空间不足，剩余 {} MB，需预留 {} MB",
            n / MIB,
            required.div_ceil(MIB)
        ));
    }
    Ok(())
}
pub(super) fn before_start(dir: &Path, options: &Options) -> Result<()> {
    let minute = options.audio.iter().filter(|on| **on).count() as u64 * 48_000 * 4 * 60;
    check(available(dir), HEADROOM + minute, "录屏缓存盘")
}
pub(super) fn recording(dir: &Path) -> Result<()> {
    let video = dir.join(VIDEO).metadata().map_or(0, |m| m.len());
    check(available(dir), video.saturating_add(HEADROOM), "录屏缓存盘")
}
pub(super) fn preview(dir: &Path) -> Result<()> {
    let video = dir.join(VIDEO).metadata().map_or(0, |m| m.len());
    check(available(dir), video, "回放缓存盘")
}
pub(super) fn output(folder: &Path, copy_from: Option<&Path>) -> Result<()> {
    // A remux keeps the full video. For variable-rate re-encoding the final
    // size is unknown, so rely on the temporary-file write for its exact size.
    let video = copy_from
        .and_then(|p| p.metadata().ok())
        .map_or(0, |m| m.len());
    check(available(folder), video.max(MIB), "保存位置")
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn free_space_and_unavailable_volumes() {
        let dir = tempfile::tempdir().unwrap();
        assert!(available(dir.path()).is_some());
        assert!(check(Some(HEADROOM - 1), HEADROOM, "缓存盘").is_err());
        assert!(check(Some(HEADROOM), HEADROOM, "缓存盘").is_ok());
        assert!(check(None, HEADROOM, "网络位置").is_ok());
        assert!(check(Some(0), MIB, "输出").unwrap_err().contains("输出"));
    }
}
