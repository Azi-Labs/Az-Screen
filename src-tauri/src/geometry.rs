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
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub regions: Vec<Rect>,
    pub repeat: bool,
}
impl Scene {
    fn sampling_layout(&self) -> Vec<(Rect, usize, usize)> {
        let mut layout: Vec<_> = self
            .tiles
            .iter()
            .map(|t| (t.bounds, t.width, t.height))
            .collect();
        layout.sort_by_key(|(r, w, h)| (r.x, r.y, r.w, r.h, *w, *h));
        layout
    }
    pub fn same_layout(&self, other: &Scene) -> bool {
        self.bounds == other.bounds
            && self.displays == other.displays
            && self.sampling_layout() == other.sampling_layout()
    }
    pub fn snapshot(id: u64, exclude: Option<&crate::View>) -> Result<Self, String> {
        let start = std::time::Instant::now();
        let cursor = crate::platform::cursor();
        let (displays, windows, tiles) = crate::platform::grab(exclude)?;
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
            regions: vec![],
            repeat: false,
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
            regions: vec![],
            repeat: false,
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
            regions: vec![],
            repeat: false,
            capture_ms: 0,
        }
    }
}
// Coordinates only. Positions from a different monitor layout or backing scale
// must never silently select another part of the desktop.
#[derive(Default)]
pub struct Regions {
    displays: Vec<Rect>,
    layout: Vec<(Rect, usize, usize)>,
    pub areas: Vec<Rect>,
}
impl Regions {
    fn sync(&mut self, scene: &Scene) {
        let layout = scene.sampling_layout();
        if self.layout != layout || self.displays != scene.displays {
            self.displays.clone_from(&scene.displays);
            self.layout = layout;
            self.areas.clear();
        }
    }
    pub fn restore(&mut self, scene: &mut Scene) {
        self.sync(scene);
        scene.regions.clone_from(&self.areas);
    }
    pub fn push(&mut self, scene: &Scene, area: Rect, limit: usize) {
        if scene.pin
            || scene.bounds.intersection(area) != Some(area)
            || !scene
                .displays
                .iter()
                .any(|d| d.intersection(area).is_some())
        {
            return;
        }
        self.sync(scene);
        self.areas.retain(|r| *r != area);
        self.areas.insert(0, area);
        self.areas.truncate(limit.min(100));
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn regions_are_distinct_bounded_and_reset_on_scale_changes() {
        let r = Rect {
            x: -20,
            y: 0,
            w: 20,
            h: 10,
        };
        let mut scene = Scene::pin(1, Tile::new(r, 20, 10, vec![0; 800]).unwrap(), None);
        scene.pin = false;
        let mut regions = Regions::default();
        for w in [2, 4, 7, 4] {
            regions.push(&scene, Rect { w, ..r }, 2);
        }
        regions.push(&scene, Rect { x: 200, ..r }, 2);
        regions.restore(&mut scene);
        assert_eq!(scene.regions, vec![Rect { w: 4, ..r }, Rect { w: 7, ..r }]);
        scene.tiles[0].width = 40;
        regions.restore(&mut scene);
        assert!(scene.regions.is_empty());
        regions.push(&scene, r, 0);
        assert!(regions.areas.is_empty());
    }
    #[test]
    fn regions_expire_if_displays_change_inside_the_same_desktop_bounds() {
        let b = Rect {
            x: -10,
            y: 0,
            w: 20,
            h: 10,
        };
        let mut s = Scene::pin(1, Tile::new(b, 20, 10, vec![0; 800]).unwrap(), None);
        s.pin = false;
        let mut regions = Regions::default();
        regions.push(&s, b, 5);
        s.displays = vec![Rect { w: 10, ..b }, Rect { x: 0, w: 10, ..b }];
        regions.restore(&mut s);
        assert!(s.regions.is_empty());
    }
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
