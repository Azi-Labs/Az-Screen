//! Local QR code and 1D/2D barcode detection using pure-Rust ZXing (`rxing`).
//! Works identically on macOS and Windows with zero cloud upload.
use crate::{io, platform, Status, View};
use rxing::{DecodeHints, RXingResult};
use serde::Serialize;

#[derive(Serialize, Debug, Clone, PartialEq)]
pub struct Code {
    pub format: String,
    pub text: String,
    pub url: bool,
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
}

fn hints() -> DecodeHints {
    DecodeHints {
        TryHarder: Some(true),
        CharacterSet: Some("UTF-8".into()),
        ..Default::default()
    }
}

fn format_name(fmt: rxing::BarcodeFormat) -> String {
    match fmt {
        rxing::BarcodeFormat::QR_CODE => "QR Code".into(),
        rxing::BarcodeFormat::DATA_MATRIX => "Data Matrix".into(),
        rxing::BarcodeFormat::AZTEC => "Aztec".into(),
        rxing::BarcodeFormat::PDF_417 => "PDF417".into(),
        rxing::BarcodeFormat::EAN_13 => "EAN-13".into(),
        rxing::BarcodeFormat::EAN_8 => "EAN-8".into(),
        rxing::BarcodeFormat::UPC_A => "UPC-A".into(),
        rxing::BarcodeFormat::UPC_E => "UPC-E".into(),
        rxing::BarcodeFormat::CODE_128 => "Code 128".into(),
        rxing::BarcodeFormat::CODE_39 => "Code 39".into(),
        rxing::BarcodeFormat::CODE_93 => "Code 93".into(),
        rxing::BarcodeFormat::ITF => "ITF".into(),
        rxing::BarcodeFormat::CODABAR => "Codabar".into(),
        other => format!("{other:?}"),
    }
}

fn to_code(res: RXingResult, w: u32, h: u32) -> Option<Code> {
    let text = res.getText().trim().to_owned();
    if text.is_empty() {
        return None;
    }
    let pts = res.getRXingResultPoints();
    let (x, y, bw, bh) = if pts.is_empty() {
        (0.0, 0.0, 1.0, 1.0)
    } else {
        let mut min_x = f32::MAX;
        let mut min_y = f32::MAX;
        let mut max_x = 0.0f32;
        let mut max_y = 0.0f32;
        for p in pts {
            min_x = min_x.min(p.x);
            min_y = min_y.min(p.y);
            max_x = max_x.max(p.x);
            max_y = max_y.max(p.y);
        }
        let pad_x = ((max_x - min_x) * 0.12).max(6.0);
        let pad_y = ((max_y - min_y) * 0.12).max(6.0);
        let x0 = (min_x - pad_x).clamp(0.0, w as f32) / w as f32;
        let y0 = (min_y - pad_y).clamp(0.0, h as f32) / h as f32;
        let x1 = (max_x + pad_x).clamp(0.0, w as f32) / w as f32;
        let y1 = (max_y + pad_y).clamp(0.0, h as f32) / h as f32;
        (x0, y0, (x1 - x0).max(0.02), (y1 - y0).max(0.02))
    };
    let url = text.starts_with("http://") || text.starts_with("https://");
    Some(Code {
        format: format_name(*res.getBarcodeFormat()),
        text,
        url,
        x,
        y,
        w: bw,
        h: bh,
    })
}

fn scan_luma(luma: Vec<u8>, w: u32, h: u32) -> Vec<RXingResult> {
    let mut hint = hints();
    if let Ok(list) = rxing::helpers::detect_multiple_in_luma_with_hints(luma.clone(), w, h, &mut hint)
    {
        if !list.is_empty() {
            return list;
        }
    }
    rxing::helpers::detect_in_luma_with_hints(luma, w, h, None, &mut hint)
        .map(|r| vec![r])
        .unwrap_or_default()
}

pub fn decode_png(png: &[u8]) -> Result<Vec<Code>, String> {
    let mut img = io::to_image(png)?;
    let (w, h) = img.dimensions();
    if w < 12 || h < 12 {
        return Ok(vec![]);
    }
    // Composite transparent pixels over white before luma conversion.
    for px in img.pixels_mut().filter(|p| p[3] < 255) {
        let a = px[3] as u16;
        for c in &mut px.0[..3] {
            *c = (((*c as u16) * a) / 255 + 255 - a) as u8;
        }
        px[3] = 255;
    }
    let max_side = 2400;
    let work = if w.max(h) > max_side {
        image::imageops::thumbnail(
            &img,
            ((w as u64 * max_side as u64 / w.max(h) as u64) as u32).max(1),
            ((h as u64 * max_side as u64 / w.max(h) as u64) as u32).max(1),
        )
    } else {
        img
    };
    let (ww, wh) = work.dimensions();
    let luma: Vec<u8> = work
        .pixels()
        .map(|p| ((p[0] as u32 * 299 + p[1] as u32 * 587 + p[2] as u32 * 114) / 1000) as u8)
        .collect();
    let mut raw = scan_luma(luma.clone(), ww, wh);
    if raw.is_empty() {
        // Also try inverted luminance for dark-theme light-on-dark QR codes.
        let inv: Vec<u8> = luma.into_iter().map(|v| 255 - v).collect();
        raw = scan_luma(inv, ww, wh);
    }
    let mut out = Vec::new();
    for item in raw {
        if let Some(code) = to_code(item, ww, wh) {
            if !out
                .iter()
                .any(|c: &Code| c.text == code.text && c.format == code.format)
            {
                out.push(code);
            }
        }
    }
    Ok(out)
}

#[tauri::command]
pub async fn scan_codes(
    window: View,
    state: tauri::State<'_, Status>,
    request: tauri::ipc::Request<'_>,
) -> Result<Vec<Code>, String> {
    let tauri::ipc::InvokeBody::Raw(raw) = request.body() else {
        return Err("识别范围无效".into());
    };
    let (meta, png) = io::packet(raw)?;
    state.check(&window, meta.id)?;
    let png = png.to_vec();
    let result = tauri::async_runtime::spawn_blocking(move || decode_png(&png))
        .await
        .map_err(|e| e.to_string())?;
    state.check(&window, meta.id)?;
    result
}

#[tauri::command]
pub fn open_link(url: String) -> Result<(), String> {
    platform::open_url(url.trim())
}

#[cfg(test)]
mod tests {
    use super::*;
    use rxing::{BarcodeFormat, MultiFormatWriter, Writer};

    fn make_qr(content: &str, inverted: bool) -> Vec<u8> {
        let matrix = MultiFormatWriter::default()
            .encode(content, &BarcodeFormat::QR_CODE, 220, 220)
            .unwrap();
        let (w, h) = (matrix.width(), matrix.height());
        let mut img = image::RgbaImage::new(w, h);
        for y in 0..h {
            for x in 0..w {
                let dark = matrix.get(x, y);
                let v = if dark ^ inverted { 0 } else { 255 };
                img.put_pixel(x, y, image::Rgba([v, v, v, 255]));
            }
        }
        let mut out = std::io::Cursor::new(Vec::new());
        img.write_to(&mut out, image::ImageFormat::Png).unwrap();
        out.into_inner()
    }

    #[test]
    fn decodes_standard_and_dark_theme_qr_codes() {
        let url = "https://screen.azi36.com/docs";
        let normal = decode_png(&make_qr(url, false)).unwrap();
        assert_eq!(normal.len(), 1);
        assert_eq!(normal[0].text, url);
        assert_eq!(normal[0].format, "QR Code");
        assert!(normal[0].url);

        let dark = decode_png(&make_qr("Az-Screen 二维码 123", true)).unwrap();
        assert_eq!(dark.len(), 1);
        assert_eq!(dark[0].text, "Az-Screen 二维码 123");
        assert!(!dark[0].url);
    }
}
