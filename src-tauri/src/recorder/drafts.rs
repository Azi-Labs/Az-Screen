//! A list entry names a particular revision of a take. Never accept a path from the UI.
use super::{encode, keys, Options, Result, CHANNELS, META, PREVIEW, VIDEO};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Path, PathBuf},
    time::SystemTime,
};

#[derive(Serialize)]
pub(crate) struct Draft {
    id: String,
    created: u64,
    bytes: u64,
    ms: Option<u64>,
    usable: bool,
    #[serde(skip)]
    dir: PathBuf,
    #[serde(skip)]
    options: Options,
}

fn nanos(t: SystemTime) -> u128 {
    t.duration_since(SystemTime::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos()
}
pub(super) fn cached_preview(dir: &Path) -> Option<u64> {
    let raw = fs::metadata(dir.join(VIDEO)).ok()?;
    let preview = dir.join(PREVIEW);
    let cached = fs::metadata(&preview).ok()?;
    if cached.modified().ok()? < raw.modified().ok()? || raw.len() == 0 {
        return None;
    }
    encode::duration(&preview).ok()
}
fn inspect(entry: fs::DirEntry) -> Option<Draft> {
    let name = entry.file_name().into_string().ok()?;
    if !name.starts_with("take-") || !entry.file_type().ok()?.is_dir() {
        return None;
    }
    let dir = entry.path();
    let mut digest = Sha256::new();
    digest.update(name.as_bytes());
    let mut bytes = 0u64;
    let mut usable = false;
    let mut created = 0;
    for file in [
        META,
        VIDEO,
        PREVIEW,
        CHANNELS[0],
        CHANNELS[1],
        keys::CAPTIONS,
    ] {
        let meta = match fs::symlink_metadata(dir.join(file)) {
            Ok(m) if m.is_file() => m,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            _ => return None,
        };
        let modified = meta.modified().ok()?;
        if file == META {
            if meta.len() > 65536 {
                return None;
            }
            created = (nanos(meta.created().unwrap_or(modified)) / 1_000_000) as u64;
        }
        if file == VIDEO {
            usable = meta.len() > 0;
        }
        bytes = bytes.saturating_add(meta.len());
        digest.update(file.as_bytes());
        digest.update(meta.len().to_le_bytes());
        digest.update(nanos(modified).to_le_bytes());
    }
    let data = fs::read(dir.join(META)).ok()?;
    let options = serde_json::from_slice::<Options>(&data)
        .ok()?
        .validate()
        .ok()?;
    digest.update(data);
    let ms = cached_preview(&dir);
    Some(Draft {
        id: format!("{:x}", digest.finalize()),
        created,
        bytes,
        ms,
        usable,
        dir,
        options,
    })
}
pub(super) fn list(base: &Path) -> Result<Vec<Draft>> {
    if !base.exists() {
        return Ok(vec![]);
    }
    let mut rows: Vec<_> = fs::read_dir(base)
        .map_err(|e| e.to_string())?
        .flatten()
        .filter_map(inspect)
        .collect();
    rows.sort_by(|a, b| b.created.cmp(&a.created).then_with(|| a.id.cmp(&b.id)));
    Ok(rows)
}
pub(super) fn resolve(base: &Path, id: &str) -> Result<(PathBuf, Options)> {
    list(base)?
        .into_iter()
        .find(|row| row.id == id)
        .map(|row| (row.dir, row.options))
        .ok_or_else(|| "录屏草稿已更新，请重新选择".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn confirm_the_exact_take_even_if_a_newer_one_appears() {
        let temp = tempfile::tempdir().unwrap();
        let base = temp.path();
        let fixture = |name: &str| {
            let dir = base.join(name);
            fs::create_dir(&dir).unwrap();
            fs::write(
                dir.join(META),
                br#"{"fps":24,"audio":[false,false],"delay":0,"cursor":true,"quick":false}"#,
            )
            .unwrap();
            fs::write(dir.join(VIDEO), b"sample").unwrap();
            dir
        };
        let a = fixture("take-A");
        let first = list(base).unwrap().remove(0);
        let b = fixture("take-B");
        assert!(first.usable && first.bytes > 6);
        assert_eq!(list(base).unwrap().len(), 2);
        assert!(resolve(base, "../take-B").is_err());
        assert_eq!(resolve(base, &first.id).unwrap().0, a);
        super::super::remove(&resolve(base, &first.id).unwrap().0).unwrap();
        assert!(resolve(base, &first.id).is_err());
        assert_eq!(fs::read(b.join(VIDEO)).unwrap(), b"sample");
        let second = list(base).unwrap().remove(0);
        fs::write(b.join(VIDEO), []).unwrap();
        assert!(resolve(base, &second.id).is_err());
        assert!(!list(base).unwrap()[0].usable);
    }
}
