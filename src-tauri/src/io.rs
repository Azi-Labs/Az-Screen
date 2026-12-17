use crate::geometry::{pixel_len, Rect, Scene, Tile};
use crate::{platform, Status};
use arboard::{Clipboard, ImageData};
use serde::Deserialize;
use std::{
    borrow::Cow,
    io::Write,
    path::{Path, PathBuf},
    thread,
    time::Duration,
};
use tauri::{AppHandle, Manager};
use tempfile::NamedTempFile;

pub fn default_dir(app: &AppHandle) -> PathBuf {
    app.path()
        .picture_dir()
        .or_else(|_| app.path().home_dir())
        .unwrap_or_else(|_| std::env::temp_dir())
        .join("Az-Screen")
}
pub fn settings_path(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_config_dir()
        .map(|p| p.join("settings.json"))
        .map_err(|e| e.to_string())
}
pub fn atomic(p: &Path, contents: &[u8], allow_replace: bool) -> std::io::Result<()> {
    let dir = p
        .parent()
        .ok_or_else(|| std::io::Error::other("目录无效"))?;
    std::fs::create_dir_all(dir)?;
    let mut f = NamedTempFile::new_in(dir)?;
    f.write_all(contents)?;
    f.as_file().sync_all()?;
    if allow_replace {
        f.persist(p)?;
    } else {
        f.persist_noclobber(p)?;
    }
    Ok(())
}
fn quick(dir: &Path, name: &str, png: &[u8]) -> Result<String, String> {
    for i in 0..1000 {
        let base = if i == 0 {
            name.into()
        } else {
            format!("{name}-{i}")
        };
        let p = dir.join(format!("{base}.png"));
        match atomic(&p, png, false) {
            Ok(()) => return Ok(p.display().to_string()),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(format!("无法保存图片 · {e}")),
        }
    }
    Err("文件名冲突，请选择其他文件名".into())
}
fn destination(app: &AppHandle) -> (PathBuf, String) {
    let folder = PathBuf::from(&app.state::<Status>().prefs.lock().unwrap().folder);
    let now = time::OffsetDateTime::now_local().unwrap_or_else(|_| time::OffsetDateTime::now_utc());
    let name = format!(
        "Az-Screen-{:04}{:02}{:02}-{:02}{:02}{:02}",
        now.year(),
        now.month() as u8,
        now.day(),
        now.hour(),
        now.minute(),
        now.second()
    );
    (folder, name)
}
pub fn save(app: &AppHandle, png: &[u8], prompt: bool) -> Result<String, String> {
    if !prompt {
        let (folder, name) = destination(app);
        return quick(&folder, &name, png);
    }
    let Some((p, replace)) = save_path(app, prompt)? else {
        return Ok(String::new());
    };
    atomic(&p, png, replace).map_err(|e| format!("保存失败 · {e}"))?;
    *app.state::<Status>().last_dir.lock().unwrap() = p.parent().map(Path::to_path_buf);
    Ok(p.display().to_string())
}
pub fn save_path(app: &AppHandle, prompt: bool) -> Result<Option<(PathBuf, bool)>, String> {
    let (folder, name) = destination(app);
    if !prompt {
        for i in 0..1000 {
            let base = if i == 0 {
                name.clone()
            } else {
                format!("{name}-{i}")
            };
            let target = folder.join(format!("{base}.png"));
            if !target.exists() {
                return Ok(Some((target, false)));
            }
        }
        return Err("文件名冲突，请选择其他文件名".into());
    }
    let dialog = rfd::FileDialog::new()
        .set_title("保存截图")
        .add_filter("PNG", &["png"])
        .set_file_name(format!("{name}.png"));
    let last = app
        .state::<Status>()
        .last_dir
        .lock()
        .unwrap()
        .clone()
        .filter(|p| p.is_dir())
        .unwrap_or(folder);
    let dialog = if last.is_dir() {
        dialog.set_directory(&last)
    } else {
        dialog
    };
    let Some(mut p) = dialog.save_file() else {
        return Ok(None);
    };
    let explicit = p.extension().is_some();
    if !explicit {
        p.set_extension("png");
    }
    if !p.extension().is_some_and(|s| s.eq_ignore_ascii_case("png")) {
        return Err("请使用 .png 扩展名".into());
    }
    Ok(Some((p, explicit)))
}
#[derive(Deserialize)]
pub struct Output {
    pub id: u64,
    pub action: String,
    pub ticket: Option<u64>,
    #[serde(default)]
    pub long: bool,
    #[serde(default)]
    pub at: Rect,
    pub model: Option<serde_json::Value>,
}
pub fn packet(raw: &[u8]) -> Result<(Output, &[u8]), String> {
    if raw.len() < 4 {
        return Err("数据不完整".into());
    }
    let n = u32::from_le_bytes(raw[0..4].try_into().unwrap()) as usize;
    if n > 16 * 1024 * 1024 || raw.len() < n + 4 + 24 {
        return Err("编辑内容超出限制".into());
    }
    let header = serde_json::from_slice(&raw[4..4 + n]).map_err(|_| "无法读取编辑内容")?;
    let png = &raw[4 + n..];
    if !png.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Err("图像格式异常".into());
    }
    let dim = |p| u32::from_be_bytes(png[p..p + 4].try_into().unwrap()) as usize;
    pixel_len(dim(16), dim(20))?;
    Ok((header, png))
}
pub fn to_image(png: &[u8]) -> Result<image::RgbaImage, String> {
    image::load_from_memory_with_format(png, image::ImageFormat::Png)
        .map(|v| v.into_rgba8())
        .map_err(|e| format!("无法读取图片 · {e}"))
}
pub fn copy(image: &image::RgbaImage) -> Result<String, String> {
    for delay in [0, 25, 60, 120] {
        thread::sleep(Duration::from_millis(delay));
        if Clipboard::new()
            .and_then(|mut clip| {
                clip.set_image(ImageData {
                    width: image.width() as usize,
                    height: image.height() as usize,
                    bytes: Cow::Borrowed(image.as_raw()),
                })
            })
            .is_ok()
        {
            return Ok("已复制".into());
        }
    }
    Err("剪贴板正被占用，请稍后重试".into())
}
pub fn from_clipboard(id: u64) -> Result<Scene, String> {
    let mut clipboard = Clipboard::new().map_err(|_| "无法打开剪贴板")?;
    if let Ok(image) = clipboard.get_image() {
        pixel_len(image.width, image.height)?;
        return pasted(id, Some(image), None);
    }
    let value = clipboard
        .get_text()
        .map_err(|_| "请先复制图片、文字或颜色，再贴图")?;
    validate_text(&value)?;
    pasted(id, None, Some(value))
}
pub fn validate_text(value: &str) -> Result<(), String> {
    if value.trim().is_empty() {
        return Err("文字为空".into());
    }
    if value.len() > 256 * 1024 {
        return Err("文字过长，请分段复制".into());
    }
    Ok(())
}
pub fn pasted(
    id: u64,
    image: Option<ImageData<'_>>,
    card: Option<String>,
) -> Result<Scene, String> {
    let [x, y] = platform::cursor();
    let screens = platform::displays();
    let screen = *screens
        .iter()
        .find(|r| r.contains(x, y))
        .or(screens.first())
        .ok_or("未检测到显示器")?;
    let Some(image) = image else {
        let value = card.ok_or("没有可用内容")?;
        let lines = value
            .lines()
            .map(|s| s.chars().count() / 24 + 1)
            .sum::<usize>()
            .min(13);
        let w = 360;
        let h = 150 + (lines as i32 - 1) * 22;
        let b = Rect {
            x: x - w / 2,
            y: y - h / 2,
            w,
            h,
        }
        .fitted(screen);
        return Ok(Scene::card(id, b, value));
    };
    let rect = Rect {
        x: x - image.width as i32 / 2,
        y: y - image.height as i32 / 2,
        w: image.width as i32,
        h: image.height as i32,
    }
    .fitted(screen);
    let mut scene = Scene::pin(
        id,
        Tile::new(
            Rect {
                x: 0,
                y: 0,
                w: image.width as i32,
                h: image.height as i32,
            },
            image.width,
            image.height,
            image.bytes.into_owned(),
        )?,
        None,
    );
    scene.bounds = rect;
    Ok(scene)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn no_overwrite() {
        let dir = tempfile::tempdir().unwrap();
        let first = quick(dir.path(), "one", b"a").unwrap();
        let second = quick(dir.path(), "one", b"b").unwrap();
        assert_ne!(first, second);
        assert_eq!(std::fs::read(first).unwrap(), b"a");
        assert_eq!(std::fs::read(second).unwrap(), b"b");
    }
    #[test]
    fn corrupt() {
        for raw in [&[0; 3][..], &[255; 30], &[0; 50]] {
            assert!(packet(raw).is_err())
        }
    }
    #[test]
    fn output_color() {
        let mut data = std::io::Cursor::new(vec![]);
        let px = image::RgbaImage::from_raw(2, 1, vec![255, 1, 3, 255, 22, 77, 24, 15]).unwrap();
        px.write_to(&mut data, image::ImageFormat::Png).unwrap();
        assert_eq!(to_image(data.get_ref()).unwrap(), px);
    }
}
