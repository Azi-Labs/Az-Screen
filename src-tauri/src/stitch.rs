//! One coordinate system for both axes. Each row is perpendicular to the scroll
//! direction. Only new rows join the sheet. An ambiguous step never changes it.
use std::{
    fs::File,
    io::{Read, Seek, SeekFrom, Write},
    sync::Arc,
};

type Result<T> = std::result::Result<T, String>;
const BLOCK: usize = 256;
const RAM: usize = 48 * 1024 * 1024;
const LIMIT: usize = 1024 * 1024 * 1024;
const LOST: &str = "没有找到可靠重叠。请往回滚动一些，再继续";
const SPACE: &str = "长图暂存空间不足，请先保存现有内容";

#[derive(Clone)]
pub struct Frame {
    pub width: usize,
    pub len: usize,
    bytes: Arc<Vec<u8>>,
}
impl Frame {
    pub fn new(width: usize, height: usize, rgba: Vec<u8>, horizontal: bool) -> Result<Self> {
        if width < 32
            || height < 32
            || crate::geometry::pixel_len(width, height)? != rgba.len()
            || rgba.len() > 64 * 1024 * 1024
        {
            return Err("滚动区域太小或太大，请重新框选".into());
        }
        let (width, len, bytes) = if horizontal {
            (height, width, transpose(&rgba, width, height))
        } else {
            (width, height, rgba)
        };
        Ok(Self {
            width,
            len,
            bytes: Arc::new(bytes),
        })
    }
    fn rows(&self, start: usize, end: usize) -> &[u8] {
        &self.bytes[start * self.width * 4..end * self.width * 4]
    }
    fn rgb(&self, x: usize, y: usize) -> u32 {
        let i = (y * self.width + x) * 4;
        u32::from_le_bytes(self.bytes[i..i + 4].try_into().unwrap()) & 0xffffff
    }
    pub fn stable(&self, b: &Self) -> bool {
        if (self.width, self.len) != (b.width, b.len) {
            return false;
        }
        let mut moved = 0;
        for y in (0..self.len).step_by((self.len / 100).max(1)) {
            for i in 0..48 {
                let x = (2 * i + 1) * self.width / 96;
                if !similar(self.rgb(x, y), b.rgb(x, y)) {
                    moved += 1;
                }
            }
        }
        moved <= 32
    }
}
fn transpose(src: &[u8], width: usize, height: usize) -> Vec<u8> {
    let mut dst = vec![0; src.len()];
    for y0 in (0..height).step_by(32) {
        for x in 0..width {
            for y in y0..(y0 + 32).min(height) {
                let from = (y * width + x) * 4;
                let to = (x * height + y) * 4;
                dst[to..to + 4].copy_from_slice(&src[from..from + 4]);
            }
        }
    }
    dst
}
#[inline]
fn similar(a: u32, b: u32) -> bool {
    a == b
        || ((a & 255).abs_diff(b & 255) <= 6
            && ((a >> 8) & 255).abs_diff((b >> 8) & 255) <= 6
            && (a >> 16).abs_diff(b >> 16) <= 6)
}

#[derive(Debug, Clone, Copy)]
struct Motion {
    step: i32,
    head: usize,
    foot: usize,
    confidence: f32,
}

// Use only changed pixels for displacement votes. A fixed sidebar or a large
// white margin must not give all offsets the same high score.
fn motion(old: &Frame, new: &Frame) -> Result<Motion> {
    let n = old.len;
    if old.width != new.width || n != new.len {
        return Err("画面尺寸发生变化，请重新框选".into());
    }
    let mut votes = vec![0u32; n * 2 + 1];
    let mut changed = 0;
    let stride = (n / 100).max(1);
    let max = n * 4 / 5;
    let mut column = vec![0u32; n];
    for k in 0..24 {
        let x = old.width * (k * 2 + 1) / 48;
        for (y, c) in column.iter_mut().enumerate() {
            *c = old.rgb(x, y);
        }
        for y in (k % stride..n).step_by(stride) {
            let c = new.rgb(x, y);
            if similar(column[y], c) {
                continue;
            }
            changed += 1;
            // A flat background carries little position information.
            let textured = !similar(c, new.rgb(x, y.saturating_sub(2)))
                || !similar(c, new.rgb(x, (y + 2).min(n - 1)));
            if !textured {
                continue;
            }
            for j in y.saturating_sub(max)..(y + max + 1).min(n) {
                if similar(column[j], c) {
                    votes[n + j - y] += 1
                }
            }
        }
    }
    if changed < 3 {
        return Ok(Motion {
            step: 0,
            head: 0,
            foot: 0,
            confidence: 1.,
        });
    }
    let mut peaks: Vec<usize> = (n - max..=n + max)
        .filter(|&i| i != n && votes[i] >= 3)
        .collect();
    peaks.sort_unstable_by_key(|&i| std::cmp::Reverse(votes[i]));
    // Repeating rows with many equally plausible peaks are not evidence of movement.
    if peaks.len() > 32 && votes[peaks[32]] * 4 >= votes[peaks[0]] * 3 {
        return Err(LOST.into());
    }
    // A fixed header compared against actual text penalizes large correct
    // offsets more than a short periodic impostor. Exclude the stationary
    // margins of *both* endpoints when scoring each possible displacement.
    let changing = |y: usize| {
        (0..96).any(|i| {
            let x = old.width * (2 * i + 1) / 192;
            !similar(old.rgb(x, y), new.rgb(x, y))
        })
    };
    let begin = (0..n / 4).find(|&y| changing(y)).unwrap_or(n / 4);
    let end = (n - n / 4..n)
        .rev()
        .find(|&y| changing(y))
        .map_or(n - n / 4, |y| y + 1);
    let mut best = 0f32;
    let mut second = 0f32;
    let mut step = 0;
    for i in peaks.into_iter().take(32) {
        let d = i as i32 - n as i32;
        let lo = begin + (-d).max(0) as usize;
        let hi = end.saturating_sub(d.max(0) as usize);
        if hi <= lo + 12 {
            continue;
        }
        let mut matches = 0;
        let mut tested = 0;
        let mut bands = 0u16;
        let mut informative = 0;
        for y in (lo..hi).step_by(((hi - lo) / 96).max(1)) {
            let j = (y as i32 + d) as usize;
            let mut row = false;
            for k in 0..36 {
                let x = (k * 2 + 1) * new.width / 72;
                let a = old.rgb(x, j);
                let b = new.rgb(x, y);
                let still = old.rgb(x, y);
                // Ignore unchanged controls, but not differences over blank lines.
                if similar(b, still) && similar(a, new.rgb(x, j)) {
                    continue;
                }
                tested += 1;
                if similar(a, b) {
                    matches += 1;
                    if !similar(b, still) {
                        row = true;
                        informative += 1
                    }
                }
            }
            if row {
                bands |= 1 << ((y - lo) * 12 / (hi - lo));
            }
        }
        if informative < 10 || bands.count_ones() < 3 {
            continue;
        }
        let score = matches as f32 / tested as f32;
        if score > best {
            second = best;
            best = score;
            step = d;
        } else {
            second = second.max(score)
        }
    }
    if best < 0.69 || best - second < 0.035 {
        return Err(LOST.into());
    }
    // Find the start/end of the moving body in matched coordinates. On a
    // blank boundary a few equally colored rows are interchangeable.
    let delta = step.unsigned_abs() as usize;
    let (a, b) = if step > 0 { (old, new) } else { (new, old) };
    let moving = |y: usize| {
        let mut hit = 0;
        let mut different = 0;
        for k in 0..64 {
            let x = (2 * k + 1) * old.width / 128;
            let c = b.rgb(x, y);
            let v = a.rgb(x, y + delta);
            if !similar(c, v) {
                different += 1
            } else if !similar(c, a.rgb(x, y)) || !similar(v, b.rgb(x, y + delta)) {
                hit += 1
            }
        }
        hit > 0 && different <= 12
    };
    let head = (0..n - delta).find(|&y| moving(y)).ok_or(LOST)?;
    let foot = (0..n - delta)
        .rev()
        .find(|&y| moving(y))
        .map(|y| n - delta - 1 - y)
        .unwrap_or(0);
    Ok(Motion {
        step,
        head,
        foot,
        confidence: best,
    })
}

enum Data {
    Memory(Vec<u8>),
    Disk(u64),
}
struct Block {
    data: Data,
    small: Vec<u8>,
    height: usize,
}
#[derive(Clone)]
struct Strip {
    block: Arc<Block>,
    start: usize,
    count: usize,
}

#[derive(Clone)]
struct State {
    strips: Vec<Strip>,
    len: usize,
    pos: usize,
    frame: Frame,
    head: usize,
    foot: usize,
}
impl State {
    fn range(&self, start: usize, end: usize) -> Vec<Strip> {
        let mut y = 0;
        let mut parts = Vec::new();
        for strip in &self.strips {
            let next = y + strip.count;
            let a = start.max(y);
            let b = end.min(next);
            if b > a {
                parts.push(Strip {
                    block: strip.block.clone(),
                    start: strip.start + a - y,
                    count: b - a,
                });
            }
            y = next;
            if y >= end {
                break;
            }
        }
        parts
    }
}
struct Store {
    width: usize,
    small_width: usize,
    used: usize,
    budget: usize,
    file: Option<File>,
}
impl Store {
    fn add(&mut self, frame: &Frame, begin: usize, end: usize) -> Result<Vec<Strip>> {
        let mut parts = vec![];
        for y in (begin..end).step_by(BLOCK) {
            let h = (end - y).min(BLOCK);
            let bytes = frame.rows(y, y + h);
            let mut small = Vec::with_capacity(self.small_width * h * 4);
            for row in bytes.chunks_exact(self.width * 4) {
                for i in 0..self.small_width {
                    let x = i * self.width / self.small_width * 4;
                    small.extend_from_slice(&row[x..x + 4]);
                }
            }
            let data = if self.used + bytes.len() <= self.budget {
                Data::Memory(bytes.to_vec())
            } else {
                if self.file.is_none() {
                    self.file = Some(tempfile::tempfile().map_err(|_| SPACE)?)
                }
                let f = self.file.as_mut().unwrap();
                let offset = f.seek(SeekFrom::End(0)).map_err(|_| SPACE)?;
                if offset + bytes.len() as u64 > LIMIT as u64 * 2 {
                    return Err(SPACE.into());
                }
                f.write_all(bytes).map_err(|_| SPACE)?;
                Data::Disk(offset)
            };
            self.used += bytes.len();
            parts.push(Strip {
                block: Arc::new(Block {
                    data,
                    small,
                    height: h,
                }),
                start: 0,
                count: h,
            });
        }
        Ok(parts)
    }
    fn copy(&mut self, part: &Strip, to: &mut [u8]) -> Result<()> {
        let from = part.start * self.width * 4;
        debug_assert!(part.start + part.count <= part.block.height);
        match &part.block.data {
            Data::Memory(bytes) => to.copy_from_slice(&bytes[from..from + to.len()]),
            Data::Disk(offset) => {
                let f = self.file.as_mut().ok_or(SPACE)?;
                f.seek(SeekFrom::Start(*offset + from as u64))
                    .and_then(|_| f.read_exact(to))
                    .map_err(|_| SPACE)?;
            }
        }
        Ok(())
    }
}

pub struct Sheet {
    store: Store,
    state: State,
    undo: Vec<State>,
    pub horizontal: bool,
    pub revision: u32,
    pub confidence: f32,
}
impl Sheet {
    pub fn new(frame: Frame, horizontal: bool) -> Result<Self> {
        let mut store = Store {
            width: frame.width,
            small_width: frame.width.min(144),
            budget: RAM,
            used: 0,
            file: None,
        };
        let strips = store.add(&frame, 0, frame.len)?;
        let state = State {
            strips,
            len: frame.len,
            pos: 0,
            frame,
            head: 0,
            foot: 0,
        };
        Ok(Self {
            store,
            state,
            undo: vec![],
            horizontal,
            revision: 1,
            confidence: 1.,
        })
    }
    pub fn len(&self) -> usize {
        self.state.len
    }
    pub fn pos(&self) -> usize {
        self.state.pos
    }
    pub fn viewport(&self) -> usize {
        self.state.frame.len
    }
    pub fn size(&self) -> (usize, usize) {
        if self.horizontal {
            (self.len(), self.store.width)
        } else {
            (self.store.width, self.len())
        }
    }
    pub fn can_undo(&self) -> bool {
        !self.undo.is_empty()
    }
    fn commit(&mut self, s: State) {
        self.undo.push(std::mem::replace(&mut self.state, s));
        while self.undo.len() > 1
            && (self.undo.len() > 10
                || self.undo.len() * self.state.frame.bytes.len() > 40 * 1024 * 1024)
        {
            self.undo.remove(0);
        }
        self.revision += 1;
    }
    pub fn undo(&mut self) -> Result<()> {
        self.state = self.undo.pop().ok_or("没有可撤销的段落")?;
        self.revision += 1;
        Ok(())
    }
    pub fn push(&mut self, frame: Frame) -> Result<i32> {
        let m = motion(&self.state.frame, &frame)?;
        self.confidence = m.confidence;
        if m.step == 0 {
            return Ok(0);
        }
        let mut s = self.state.clone();
        let n = frame.len;
        let target = s.pos as i64 + m.step as i64;
        // Limit the stationary margin by what all successful pairs support.
        if s.len == n {
            s.head = m.head;
            s.foot = m.foot;
        } else {
            s.head = s.head.min(m.head);
            s.foot = s.foot.min(m.foot);
        }
        if target >= 0 && target as usize + n <= s.len {
            self.state.pos = target as usize;
            self.state.frame = frame;
            return Ok(m.step);
        }
        let before = target < 0;
        let growth = if before {
            (-target) as usize
        } else {
            target as usize + n - s.len
        };
        if (s.len + growth) * frame.width * 4 > LIMIT || s.len + growth > 200_000 {
            return Err("已达长图上限，现有部分仍可保存".into());
        }
        if before {
            let mut parts = self.store.add(&frame, 0, growth + s.head)?;
            parts.extend(s.range(s.head, s.len));
            s.strips = parts;
            s.pos = 0;
        } else {
            let mut parts = s.range(0, s.len - s.foot);
            parts.extend(self.store.add(&frame, n - growth - s.foot, n)?);
            s.strips = parts;
            s.pos = target as usize;
        }
        s.len += growth;
        s.frame = frame;
        self.commit(s);
        Ok(m.step)
    }
    pub fn trim(&mut self, leading: bool) -> Result<()> {
        let mut s = self.state.clone();
        if leading {
            if s.pos == 0 {
                return Ok(());
            }
            let mut parts = self.store.add(&s.frame, 0, s.head)?;
            parts.extend(s.range(s.pos + s.head, s.len));
            s.strips = parts;
            s.len -= s.pos;
            s.pos = 0;
        } else {
            let end = s.pos + s.frame.len;
            if end == s.len {
                return Ok(());
            }
            let mut parts = s.range(0, end - s.foot);
            parts.extend(
                self.store
                    .add(&s.frame, s.frame.len - s.foot, s.frame.len)?,
            );
            s.strips = parts;
            s.len = end;
        }
        self.commit(s);
        Ok(())
    }
    // At finish, crop the single retained copy of the fixed header/footer.
    // Do not mutate the live sheet until the target window has been restored.
    pub fn finish(&mut self, first: usize, last: usize) {
        self.undo.clear();
        if first + last == 0 {
            return;
        }
        self.state.strips = self.state.range(first, self.len() - last);
        self.state.len -= first + last;
        self.state.pos = self.state.pos.saturating_sub(first).min(self.state.len);
        self.revision += 1;
    }
    // Read a bounded stripe of the output in display order, including horizontal captures.
    pub fn band(&mut self, y: usize, h: usize) -> Result<Vec<u8>> {
        let (width, height) = self.size();
        if h == 0 || y.saturating_add(h) > height || width * h > 32 * 1024 * 1024 {
            return Err("读取长图范围无效".into());
        }
        if !self.horizontal {
            return self.axis(y, h);
        }
        let mut out = vec![0; width * h * 4];
        let mut x = 0;
        for s in &self.state.strips {
            let mut part = vec![0; s.count * height * 4];
            self.store.copy(s, &mut part)?;
            for j in 0..s.count {
                for row in 0..h {
                    let i = (j * height + y + row) * 4;
                    let p = (row * width + x + j) * 4;
                    out[p..p + 4].copy_from_slice(&part[i..i + 4]);
                }
            }
            x += s.count;
        }
        Ok(out)
    }
    fn axis(&mut self, start: usize, n: usize) -> Result<Vec<u8>> {
        let mut out = vec![0; n * self.store.width * 4];
        let mut offset = 0;
        for part in self.state.range(start, start + n) {
            let end = offset + part.count * self.store.width * 4;
            self.store.copy(&part, &mut out[offset..end])?;
            offset = end;
        }
        Ok(out)
    }
    pub fn segment(&mut self, start: usize, n: usize) -> Result<Vec<u8>> {
        if n == 0 || start.saturating_add(n) > self.len() || n * self.store.width > 24 * 1024 * 1024
        {
            return Err("长图分段超出范围".into());
        }
        let bytes = self.axis(start, n)?;
        Ok(if self.horizontal {
            transpose(&bytes, self.store.width, n)
        } else {
            bytes
        })
    }
    pub fn rect(&mut self, rect: crate::Rect) -> Result<Vec<u8>> {
        let (w, h) = self.size();
        let crate::Rect { x, y, w: rw, h: rh } = rect;
        if x < 0
            || y < 0
            || rw <= 0
            || rh <= 0
            || x.saturating_add(rw) > w as i32
            || y.saturating_add(rh) > h as i32
            || rw as usize * rh as usize > 24 * 1024 * 1024
        {
            return Err("读取范围超出长图".into());
        }
        let (x, y, rw, rh) = (x as usize, y as usize, rw as usize, rh as usize);
        let (start, n, cross, width) = if self.horizontal {
            (x, rw, y, rh)
        } else {
            (y, rh, x, rw)
        };
        if width == self.store.width {
            return self.segment(start, n);
        }
        let mut out = Vec::with_capacity(rw * rh * 4);
        for part in self.state.range(start, start + n) {
            let mut buf = vec![0; part.count * self.store.width * 4];
            self.store.copy(&part, &mut buf)?;
            for row in buf.chunks_exact(self.store.width * 4) {
                out.extend_from_slice(&row[cross * 4..(cross + width) * 4]);
            }
        }
        Ok(if self.horizontal {
            transpose(&out, width, n)
        } else {
            out
        })
    }
    pub fn preview(&self) -> Result<Vec<u8>> {
        let w = self.store.small_width;
        let h = self.len().min(960);
        let mut out = Vec::with_capacity(w * h * 4);
        let mut it = self.state.strips.iter();
        let mut strip = it.next().ok_or(LOST)?;
        let mut start = 0;
        for y in 0..h {
            let row = y * self.len() / h;
            while row >= start + strip.count {
                start += strip.count;
                strip = it.next().ok_or(LOST)?;
            }
            let from = (strip.start + row - start) * w * 4;
            out.extend_from_slice(&strip.block.small[from..from + w * 4])
        }
        let (pixels, width, height) = if self.horizontal {
            (transpose(&out, w, h), h, w)
        } else {
            (out, w, h)
        };
        let img = image::RgbaImage::from_raw(width as u32, height as u32, pixels).ok_or(LOST)?;
        let mut buf = std::io::Cursor::new(vec![]);
        img.write_to(&mut buf, image::ImageFormat::Png)
            .map_err(|_| "无法生成预览")?;
        Ok(buf.into_inner())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn lines(top: usize, w: usize, n: usize, header: usize, footer: usize) -> Frame {
        let mut img = vec![0; w * n * 4];
        for y in 0..n {
            let id = if y < header || y >= n - footer {
                900_000 + y
            } else {
                top + y
            };
            let c = ((id as u32).wrapping_mul(2654435761) | 0xff000000).to_le_bytes();
            for x in 0..w {
                let p = (y * w + x) * 4;
                img[p..p + 4].copy_from_slice(&[c[0], c[1], c[2] ^ (x as u8), 255]);
            }
        }
        Frame::new(w, n, img, false).unwrap()
    }
    fn frame(offset: usize) -> Frame {
        lines(offset, 180, 800, 0, 0)
    }
    #[test]
    #[ignore = "synthetic article generated by tests/ui.cjs"]
    fn article_replay() {
        let fixture = std::path::PathBuf::from(std::env::var("AZ_OCR_TEST").unwrap());
        let image = |i: usize| {
            image::open(fixture.with_file_name(format!("scroll-{i}.png")))
                .unwrap()
                .into_rgba8()
                .into_raw()
        };
        let read = |i| Frame::new(1200, 800, image(i), false).unwrap();
        let mut sheet = Sheet::new(read(0), false).unwrap();
        for (i, d) in [(1, 108), (2, 248), (3, 208), (4, 352)] {
            let step = sheet.push(read(i));
            assert_eq!(step, Ok(d), "step {i}");
        }
        assert_eq!(sheet.len(), 1716);
        for (y, (a, b)) in sheet
            .band(0, 1716)
            .unwrap()
            .chunks_exact(4800)
            .zip(image(5).chunks_exact(4800))
            .enumerate()
        {
            assert!(a == b, "different article row {y}");
        }
    }
    #[test]
    fn replay_both_axes() {
        for horizontal in [true, false] {
            for (offsets, heights) in [
                (vec![0, 400, 800, 1200], vec![800, 1200, 1600, 2000]),
                (
                    vec![0, 400, 400, 200, 600],
                    vec![800, 1200, 1200, 1200, 1400],
                ),
                (
                    vec![600, 300, 0, 500, 950],
                    vec![800, 1100, 1400, 1400, 1750],
                ),
            ] {
                let make = |offset| {
                    let f = frame(offset);
                    if horizontal {
                        Frame::new(800, f.width, transpose(&f.bytes, f.width, 800), true).unwrap()
                    } else {
                        f
                    }
                };
                let mut sheet = Sheet::new(make(offsets[0]), horizontal).unwrap();
                sheet.store.budget = 1;
                for (i, &pos) in offsets.iter().enumerate().skip(1) {
                    assert_eq!(
                        sheet.push(make(pos)).unwrap(),
                        pos as i32 - offsets[i - 1] as i32
                    );
                    assert_eq!(sheet.len(), heights[i]);
                }
                let expected = lines(0, 180, sheet.len(), 0, 0);
                let bytes = sheet.band(0, sheet.size().1).unwrap();
                let got = if horizontal {
                    transpose(&bytes, sheet.len(), 180)
                } else {
                    bytes
                };
                assert!(got == *expected.bytes);
                assert!(sheet.store.file.is_some());
                sheet.finish(29, 17);
                assert!(
                    sheet.segment(0, sheet.len()).unwrap()
                        == if horizontal {
                            transpose(expected.rows(29, expected.len - 17), 180, sheet.len())
                        } else {
                            expected.rows(29, expected.len - 17).to_vec()
                        }
                );
            }
        }
    }
    #[test]
    fn jump_undo_trim() {
        let mut sheet = Sheet::new(frame(0), false).unwrap();
        sheet.push(frame(400)).unwrap();
        assert!(sheet.push(frame(1800)).is_err());
        assert_eq!(sheet.len(), 1200);
        sheet.push(frame(800)).unwrap();
        sheet.undo().unwrap();
        assert_eq!(sheet.len(), 1200);
        sheet.push(frame(200)).unwrap();
        sheet.trim(true).unwrap();
        sheet.trim(false).unwrap();
        assert_eq!(sheet.len(), 800);
        assert!(sheet.band(0, 800).unwrap() == *frame(200).bytes);
        sheet.undo().unwrap();
        assert_eq!(sheet.len(), 1000);
        assert!(sheet.push(lines(500, 150, 700, 0, 0)).is_err());
    }
    #[test]
    fn sticky_edges() {
        let make = |y| lines(y, 300, 800, 64, 32);
        let mut s = Sheet::new(make(0), false).unwrap();
        s.push(make(352)).unwrap();
        s.push(make(704)).unwrap();
        assert_eq!(s.len(), 1504);
        let mut expected = lines(0, 300, 1504, 64, 0);
        Arc::make_mut(&mut expected.bytes)[1472 * 1200..].copy_from_slice(make(704).rows(768, 800));
        assert!(s.band(0, s.len()).unwrap() == *expected.bytes);
        s.finish(64, 32);
        assert_eq!(s.len(), 1408);
        assert!(s.band(0, s.len()).unwrap() == expected.rows(64, 1472));
    }
    #[test]
    fn blank_and_periodic_do_not_grow() {
        let repeat = |phase: usize| {
            let mut f = frame(0);
            for (i, row) in Arc::make_mut(&mut f.bytes)
                .chunks_exact_mut(720)
                .enumerate()
            {
                row.fill(if (i + phase) % 31 < 5 { 11 } else { 255 });
            }
            f
        };
        let mut s = Sheet::new(repeat(0), false).unwrap();
        assert!(s.push(repeat(18)).is_err());
        assert_eq!(s.len(), 800);
        let white = Frame::new(200, 500, vec![255; 400000], false).unwrap();
        let mut s = Sheet::new(white.clone(), false).unwrap();
        assert_eq!(s.push(white).unwrap(), 0);
    }
    #[test]
    fn large_stationary_margin_has_no_invalid_overlap() {
        let mut s = Sheet::new(lines(0, 300, 800, 0, 225), false).unwrap();
        assert!(s.push(lines(630, 300, 800, 0, 225)).is_err());
        assert_eq!(s.len(), 800);
        assert_eq!(s.push(lines(254, 300, 800, 0, 225)), Ok(254));
    }
    #[test]
    fn animated_margins() {
        let make = |offset| {
            let mut f = frame(offset);
            for (i, row) in Arc::make_mut(&mut f.bytes)
                .chunks_exact_mut(720)
                .enumerate()
            {
                row[..100].fill(15);
                row[704..].fill(200);
                if (120..=215).contains(&i) {
                    row[540..690].fill(offset as u8)
                }
            }
            f
        };
        let mut s = Sheet::new(make(0), false).unwrap();
        assert_eq!(s.push(make(360)).unwrap(), 360);
        assert_eq!(s.len(), 1160);
    }
}
