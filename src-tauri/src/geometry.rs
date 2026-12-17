use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Default, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[repr(C)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl Rect {
    pub fn intersection(self, r: Self) -> Option<Self> {
        let x = self.x.max(r.x);
        let y = self.y.max(r.y);
        let w = (self.x.saturating_add(self.w).min(r.x.saturating_add(r.w))).saturating_sub(x);
        let h = (self.y.saturating_add(self.h).min(r.y.saturating_add(r.h))).saturating_sub(y);
        (w > 0 && h > 0).then_some(Self { x, y, w, h })
    }
    pub fn contains(self, x: i32, y: i32) -> bool {
        x >= self.x
            && y >= self.y
            && x < self.x.saturating_add(self.w)
            && y < self.y.saturating_add(self.h)
    }
    pub fn fitted(self, screen: Self) -> Self {
        let scale = (screen.w as f64 / self.w.max(1) as f64)
            .min(screen.h as f64 / self.h.max(1) as f64)
            .min(1.);
        let w = (self.w as f64 * scale).round().max(1.) as i32;
        let h = (self.h as f64 * scale).round().max(1.) as i32;
        Self {
            x: self.x.clamp(screen.x, screen.x + screen.w - w),
            y: self.y.clamp(screen.y, screen.y + screen.h - h),
            w,
            h,
        }
    }
}
pub fn envelope(screens: &[Rect]) -> Result<Rect, String> {
    let Some(first) = screens.first().copied() else {
        return Err("未找到可用屏幕".into());
    };
    Ok(screens.iter().fold(first, |a, b| {
        let x = a.x.min(b.x);
        let y = a.y.min(b.y);
        Rect {
            x,
            y,
            w: (a.x + a.w).max(b.x + b.w) - x,
            h: (a.y + a.h).max(b.y + b.h) - y,
        }
    }))
}

pub const MAX_PIXELS: usize = 64 * 1024 * 1024;
pub type Capture = (Vec<Rect>, Vec<Rect>, Vec<Tile>);
pub fn pixel_len(w: usize, h: usize) -> Result<usize, String> {
    w.checked_mul(h)
        .filter(|n| *n > 0 && *n <= MAX_PIXELS && w <= 16384 && h <= 16384)
        .map(|n| n * 4)
        .ok_or_else(|| "图片过大或尺寸无效，请减小截取范围".to_string())
}

#[derive(Serialize, Clone)]
pub struct Tile {
    pub bounds: Rect,
    pub width: usize,
    pub height: usize,
    #[serde(skip)]
    pub rgba: std::sync::Arc<Vec<u8>>,
}
impl Tile {
    pub fn new(bounds: Rect, width: usize, height: usize, data: Vec<u8>) -> Result<Self, String> {
        if bounds.w <= 0 || bounds.h <= 0 || pixel_len(width, height)? != data.len() {
            return Err("捕获画面的尺寸有误".into());
        }
        Ok(Self {
            bounds,
            width,
            height,
            rgba: std::sync::Arc::new(data),
        })
    }
}
#[derive(Clone, Serialize)]
pub struct Scene {
    pub id: u64,
    pub bounds: Rect,
    pub displays: Vec<Rect>,
    pub windows: Vec<Rect>,
    pub tiles: Vec<Tile>,
    pub cursor: [i32; 2],
    pub model: Option<serde_json::Value>,
    pub pin: bool,
    pub card: Option<String>,
    pub restored: bool,
    #[serde(skip)]
    pub key: String,
    pub capture_ms: u128,
}
impl Scene {
    pub fn snapshot(id: u64) -> Result<Self, String> {
        let start = std::time::Instant::now();
        let cursor = crate::platform::cursor();
        let (displays, windows, tiles) = crate::platform::grab()?;
        let bounds = envelope(&displays)?;
        Ok(Self {
            id,
            bounds,
            displays,
            windows,
            tiles,
            cursor,
            model: None,
            pin: false,
            card: None,
            restored: false,
            key: String::new(),
            capture_ms: start.elapsed().as_millis(),
        })
    }
    pub fn card(id: u64, bounds: Rect, value: String) -> Self {
        Self {
            id,
            bounds,
            displays: vec![bounds],
            windows: vec![],
            tiles: vec![],
            cursor: [0, 0],
            model: None,
            pin: true,
            card: Some(value),
            restored: false,
            key: String::new(),
            capture_ms: 0,
        }
    }
    pub fn pin(id: u64, tile: Tile, model: Option<serde_json::Value>) -> Self {
        let bounds = tile.bounds;
        Self {
            id,
            bounds,
            displays: vec![bounds],
            windows: vec![],
            tiles: vec![tile],
            cursor: [0, 0],
            model,
            pin: true,
            card: None,
            restored: false,
            key: String::new(),
            capture_ms: 0,
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn negative_origin() {
        let a = Rect {
            x: -1920,
            y: -100,
            w: 1920,
            h: 1080,
        };
        let b = Rect {
            x: 0,
            y: 0,
            w: 2560,
            h: 1440,
        };
        assert_eq!(
            envelope(&[a, b]).unwrap(),
            Rect {
                x: -1920,
                y: -100,
                w: 4480,
                h: 1540
            }
        );
        assert_eq!(a.intersection(b), None);
        let r = Rect {
            x: -100,
            y: 0,
            w: 200,
            h: 100,
        };
        assert_eq!(a.intersection(r).unwrap().w, 100);
        assert_eq!(b.intersection(r).unwrap().w, 100);
    }
    #[test]
    fn invalid_frame() {
        assert!(pixel_len(usize::MAX, 500).is_err());
        assert!(pixel_len(0, 1).is_err());
        assert_eq!(pixel_len(3840, 2160), Ok(33177600))
    }
    #[test]
    fn restore_on_remaining_display() {
        let p = Rect {
            x: -1900,
            y: 44,
            w: 3000,
            h: 1500,
        };
        let s = Rect {
            x: 0,
            y: 0,
            w: 1920,
            h: 1080,
        };
        assert_eq!(
            p.fitted(s),
            Rect {
                x: 0,
                y: 44,
                w: 1920,
                h: 960
            }
        )
    }
}
