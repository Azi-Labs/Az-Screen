use crate::geometry::{pixel_len, Rect, Scene, Tile};
use crate::{platform, Status};
use arboard::{Clipboard, ImageData};
use serde::Deserialize;
use std::{
    io::Write,
    path::{Path, PathBuf},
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
fn save_format(app: &AppHandle) -> (String, u8) {
    let state = app.state::<Status>();
    let prefs = state.prefs.lock().unwrap();
    let fmt = if ["png", "jpg", "webp"].contains(&prefs.save_format.as_str()) {
        prefs.save_format.clone()
    } else {
        "png".into()
    };
    let q = prefs.jpeg_quality.clamp(50, 100);
    (fmt, q)
}
pub fn encode_for_ext(png: &[u8], ext: &str, quality: u8) -> Result<Vec<u8>, String> {
    match ext.to_ascii_lowercase().as_str() {
        "png" => Ok(png.to_vec()),
        "jpg" | "jpeg" => {
            let rgba = to_image(png)?;
            let (w, h) = rgba.dimensions();
            let mut rgb = image::RgbImage::new(w, h);
            for (x, y, p) in rgba.enumerate_pixels() {
                let a = p[3] as u16;
                let blend = |c: u8| (((c as u16) * a + 255 * (255 - a)) / 255) as u8;
                rgb.put_pixel(x, y, image::Rgb([blend(p[0]), blend(p[1]), blend(p[2])]));
            }
            let mut out = Vec::new();
            image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, quality.clamp(50, 100))
                .encode(&rgb, w, h, image::ExtendedColorType::Rgb8)
                .map_err(|e| format!("JPEG 编码失败 · {e}"))?;
            Ok(out)
        }
        "webp" => {
            let rgba = to_image(png)?;
            let (w, h) = rgba.dimensions();
            let mut out = Vec::new();
            image::codecs::webp::WebPEncoder::new_lossless(&mut out)
                .encode(rgba.as_raw(), w, h, image::ExtendedColorType::Rgba8)
                .map_err(|e| format!("WebP 编码失败 · {e}"))?;
            Ok(out)
        }
        _ => Err("仅支持保存为 .png、.jpg 或 .webp 格式".into()),
    }
}
fn quick(dir: &Path, name: &str, ext: &str, bytes: &[u8]) -> Result<String, String> {
    for i in 0..1000 {
        let base = if i == 0 {
            name.into()
        } else {
            format!("{name}-{i}")
        };
        let p = dir.join(format!("{base}.{ext}"));
        match atomic(&p, bytes, false) {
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
    let (fmt, quality) = save_format(app);
    if !prompt {
        let (folder, name) = destination(app);
        let data = encode_for_ext(png, &fmt, quality)?;
        return quick(&folder, &name, &fmt, &data);
    }
    let Some((p, replace)) = save_path_with_formats(app, true, true)? else {
        return Ok(String::new());
    };
    let ext = p
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("png")
        .to_ascii_lowercase();
    let data = encode_for_ext(png, &ext, quality)?;
    atomic(&p, &data, replace).map_err(|e| format!("保存失败 · {e}"))?;
    *app.state::<Status>().last_dir.lock().unwrap() = p.parent().map(Path::to_path_buf);
    Ok(p.display().to_string())
}
pub fn save_path(app: &AppHandle, prompt: bool) -> Result<Option<(PathBuf, bool)>, String> {
    save_path_with_formats(app, prompt, false)
}
fn save_path_with_formats(
    app: &AppHandle,
    prompt: bool,
    multi_format: bool,
) -> Result<Option<(PathBuf, bool)>, String> {
    let (folder, name) = destination(app);
    let default_ext = if multi_format {
        save_format(app).0
    } else {
        "png".into()
    };
    if !prompt {
        for i in 0..1000 {
            let base = if i == 0 {
                name.clone()
            } else {
                format!("{name}-{i}")
            };
            let target = folder.join(format!("{base}.{default_ext}"));
            if !target.exists() {
                return Ok(Some((target, false)));
            }
        }
        return Err("文件名冲突，请选择其他文件名".into());
    }
    let mut dialog = rfd::FileDialog::new()
        .set_title("保存截图")
        .set_file_name(format!("{name}.{default_ext}"));
    if multi_format {
        dialog = match default_ext.as_str() {
            "jpg" => dialog
                .add_filter("JPEG", &["jpg", "jpeg"])
                .add_filter("PNG", &["png"])
                .add_filter("WebP", &["webp"]),
            "webp" => dialog
                .add_filter("WebP", &["webp"])
                .add_filter("PNG", &["png"])
                .add_filter("JPEG", &["jpg", "jpeg"]),
            _ => dialog
                .add_filter("PNG", &["png"])
                .add_filter("JPEG", &["jpg", "jpeg"])
                .add_filter("WebP", &["webp"]),
        };
    } else {
        dialog = dialog.add_filter("PNG", &["png"]);
    }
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
        p.set_extension(&default_ext);
    }
    let ok = p.extension().and_then(|s| s.to_str()).is_some_and(|s| {
        if multi_format {
            matches!(s.to_ascii_lowercase().as_str(), "png" | "jpg" | "jpeg" | "webp")
        } else {
            s.eq_ignore_ascii_case("png")
        }
    });
    if !ok {
        return Err(if multi_format {
            "请使用 .png、.jpg 或 .webp 扩展名".into()
        } else {
            "请使用 .png 扩展名".into()
        });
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
    let mut png = std::io::Cursor::new(Vec::new());
    image
        .write_to(&mut png, image::ImageFormat::Png)
        .map_err(|e| format!("无法编码图片 · {e}"))?;
    let [x, y] = platform::cursor();
    platform::clipboard_write_image(png.get_ref(), image, platform::scale_at(x, y))
}
pub fn copy_png(png: &[u8], image: &image::RgbaImage, scale: f64) -> Result<String, String> {
    platform::clipboard_write_image(png, image, scale)
}
pub fn from_clipboard(id: u64) -> Result<Scene, String> {
    if let Some(result) = platform::clipboard_read_image() {
        let img = result?;
        let (w, h) = (img.width() as usize, img.height() as usize);
        pixel_len(w, h)?;
        return pasted(
            id,
            Some(ImageData {
                width: w,
                height: h,
                bytes: img.into_raw().into(),
            }),
            None,
        );
    }
    let mut clipboard = Clipboard::new().map_err(|_| "无法打开剪贴板")?;
    if let Ok(image) = clipboard.get_image() {
        pixel_len(image.width, image.height)?;
        return pasted(id, Some(image), None);
    }
    let value = clipboard
        .get_text()
        .map_err(|_| "请先复制图片、图片文件、文字或颜色，再贴图")?;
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
    let scale = platform::scale_at(x, y);
    let logical_w = ((image.width as f64) / scale).round().max(1.0) as i32;
    let logical_h = ((image.height as f64) / scale).round().max(1.0) as i32;
    let rect = Rect {
        x: x - logical_w / 2,
        y: y - logical_h / 2,
        w: logical_w,
        h: logical_h,
    }
    .fitted(screen);
    let mut scene = Scene::pin(
        id,
        Tile::new(
            Rect {
                x: 0,
                y: 0,
                w: logical_w,
                h: logical_h,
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
        let first = quick(dir.path(), "one", "png", b"a").unwrap();
        let second = quick(dir.path(), "one", "png", b"b").unwrap();
        assert_ne!(first, second);
        assert_eq!(std::fs::read(first).unwrap(), b"a");
        assert_eq!(std::fs::read(second).unwrap(), b"b");
    }
    #[test]
    fn encodes_jpeg_and_webp() {
        let mut png = std::io::Cursor::new(vec![]);
        let px = image::RgbaImage::from_raw(
            2,
            2,
            vec![
                255, 0, 0, 255, 0, 255, 0, 128, 0, 0, 255, 255, 20, 40, 60, 0,
            ],
        )
        .unwrap();
        px.write_to(&mut png, image::ImageFormat::Png).unwrap();
        let jpg = encode_for_ext(png.get_ref(), "jpg", 90).unwrap();
        assert!(jpg.starts_with(&[0xff, 0xd8]));
        let decoded_jpg = image::load_from_memory_with_format(&jpg, image::ImageFormat::Jpeg)
            .unwrap()
            .into_rgba8();
        assert_eq!(decoded_jpg.dimensions(), (2, 2));
        // Transparent pixel flattened onto white.
        assert!(decoded_jpg.get_pixel(1, 1).0[0] > 240);

        let webp = encode_for_ext(png.get_ref(), "webp", 90).unwrap();
        assert_eq!(webp.get(8..12), Some(&b"WEBP"[..]));
        let decoded_webp = image::load_from_memory_with_format(&webp, image::ImageFormat::WebP)
            .unwrap()
            .into_rgba8();
        assert_eq!(decoded_webp, px);
        assert!(encode_for_ext(png.get_ref(), "bmp", 90).is_err());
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
