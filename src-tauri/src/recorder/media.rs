//! Seekable, session-scoped read access for the built-in video player.
use super::{Status, CHANNELS, PREVIEW};
use std::{
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::Path,
};
use tauri::{
    http::{Request, Response},
    Manager,
};
const CHUNK: u64 = 2 * 1024 * 1024;
fn range(header: Option<&str>, len: u64) -> Option<(u64, u64)> {
    let max = len.checked_sub(1)?;
    let Some(value) = header else {
        return Some((0, max.min(CHUNK - 1)));
    };
    let (a, b) = value.strip_prefix("bytes=")?.split_once('-')?;
    let from = if a.is_empty() {
        len.saturating_sub(b.parse().ok()?)
    } else {
        a.parse().ok()?
    };
    let to = if a.is_empty() || b.is_empty() {
        max
    } else {
        b.parse::<u64>().ok()?.min(max)
    };
    if from > to {
        return None;
    }
    Some((from, to.min(from.saturating_add(CHUNK - 1))))
}
fn serve(path: &Path, request: &Request<Vec<u8>>) -> Option<Response<Vec<u8>>> {
    if !matches!(request.method().as_str(), "GET" | "HEAD") || path.is_symlink() {
        return None;
    }
    let mut file = File::open(path).ok()?;
    let len = file.metadata().ok()?.len();
    let header = request.headers().get("range").and_then(|r| r.to_str().ok());
    let head = request.method() == "HEAD";
    let (start, end) = if head && len > 0 {
        (0, len - 1)
    } else {
        let Some(pair) = range(header, len) else {
            return Response::builder()
                .status(416)
                .header("Content-Range", format!("bytes */{len}"))
                .body(vec![])
                .ok();
        };
        pair
    };
    let mut resp = Response::builder()
        .header("Accept-Ranges", "bytes")
        .header("Cache-Control", "no-store")
        .header(
            "Content-Type",
            if path.ends_with(PREVIEW) {
                "video/mp4"
            } else {
                "audio/wav"
            },
        );
    if !head && (header.is_some() || end + 1 < len) {
        resp = resp
            .status(206)
            .header("Content-Range", format!("bytes {start}-{end}/{len}"));
    }
    let mut bytes = vec![];
    if !head {
        file.seek(SeekFrom::Start(start)).ok()?;
        bytes.resize((end - start + 1) as usize, 0);
        file.read_exact(&mut bytes).ok()?;
    }
    resp.header("Content-Length", end - start + 1)
        .body(bytes)
        .ok()
}
pub fn respond(
    context: tauri::UriSchemeContext<'_, tauri::Wry>,
    request: Request<Vec<u8>>,
    responder: tauri::UriSchemeResponder,
) {
    let app = context.app_handle().clone();
    let owner = context.webview_label().to_string();
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<Status>();
        let path = state.recording.lock().unwrap().as_ref().and_then(|r| {
            if r.owner != owner || !matches!(r.board.snapshot().phase, "review" | "exporting") {
                return None;
            }
            [PREVIEW, CHANNELS[0], CHANNELS[1]]
                .iter()
                .find(|name| request.uri().path() == format!("/{}/{}", r.token, name))
                .map(|name| r.dir.join(name))
        });
        responder.respond(path.and_then(|p| serve(&p, &request)).unwrap_or_else(|| {
            Response::builder()
                .status(404)
                .body(Vec::<u8>::new())
                .unwrap()
        }));
    });
}
#[test]
fn bounded_ranges() {
    assert_eq!(range(Some("bytes=0-1"), 200), Some((0, 1)));
    assert_eq!(range(Some("bytes=17-"), 20), Some((17, 19)));
    assert_eq!(range(Some("bytes=-2"), 20), Some((18, 19)));
    assert_eq!(range(Some("bytes=1-0"), 20), None);
    assert_eq!(range(Some("bytes=20-21"), 20), None);
    assert_eq!(range(None, 0), None);
    assert_eq!(range(Some("bytes=3-"), u64::MAX), Some((3, CHUNK + 2)));
}

#[test]
fn media_seek_and_headers() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join(PREVIEW);
    let mut file = File::create(&path).unwrap();
    file.set_len(CHUNK + 100).unwrap();
    file.seek(SeekFrom::Start(CHUNK + 96)).unwrap();
    std::io::Write::write_all(&mut file, b"tail").unwrap();
    drop(file);
    let read = |method: &str, r: &str| {
        let req = Request::builder()
            .method(method)
            .header("Range", r)
            .body(vec![])
            .unwrap();
        serve(&path, &req).unwrap()
    };
    let head = read("HEAD", "bytes=0-");
    assert_eq!(head.status(), 200);
    assert_eq!(head.headers()["content-length"], (CHUNK + 100).to_string());
    assert!(head.body().is_empty());
    let first = read("GET", "bytes=0-");
    assert_eq!(first.status(), 206);
    assert_eq!(first.body().len() as u64, CHUNK);
    assert_eq!(first.headers()["content-type"], "video/mp4");
    assert_eq!(read("GET", "bytes=-4").body(), b"tail");
    assert_eq!(read("GET", "bytes=99999999-").status(), 416);
}
