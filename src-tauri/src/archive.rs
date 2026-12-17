//! Local output history and independent editable pin recovery.
//! A content-addressed image and all its references commit in one SQLite transaction.
use crate::{io, ocr, pin, platform, Rect, Scene, Status, Tile, View};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    sync::{
        mpsc::{self, SyncSender},
        Mutex, MutexGuard, OnceLock,
    },
    thread,
};
use tauri::{AppHandle, Emitter, Manager};

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct Policy {
    pub limit: usize,
    pub mb: usize,
}
impl Default for Policy {
    fn default() -> Self {
        Self {
            limit: 100,
            mb: 512,
        }
    }
}

static DB: OnceLock<Mutex<Connection>> = OnceLock::new();
// Bound peak memory when a page contains many multi-monitor images.
static THUMBS: Mutex<()> = Mutex::new(());
static INDEXER: OnceLock<SyncSender<()>> = OnceLock::new();
const DB_ERR: &str = "本地历史不可用，请检查应用数据目录和剩余空间";
fn db() -> Result<MutexGuard<'static, Connection>, String> {
    DB.get().ok_or(DB_ERR)?.lock().map_err(|_| DB_ERR.into())
}
fn sql<T>(r: rusqlite::Result<T>) -> Result<T, String> {
    r.map_err(|_| DB_ERR.into())
}
fn now() -> i64 {
    (time::OffsetDateTime::now_utc().unix_timestamp_nanos() / 1000) as i64
}
fn policy(app: &AppHandle) -> Policy {
    app.state::<Status>().prefs.lock().unwrap().history
}
fn prepare(c: &mut Connection) -> rusqlite::Result<()> {
    let version: i64 = c.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    if version > 1 {
        return Err(rusqlite::Error::InvalidQuery);
    }
    c.execute_batch("PRAGMA auto_vacuum=FULL; PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON;")?;
    let tx = c.transaction()?;
    tx.execute_batch("
 CREATE TABLE IF NOT EXISTS assets(hash TEXT PRIMARY KEY,png BLOB NOT NULL);
 CREATE TABLE IF NOT EXISTS history(id INTEGER PRIMARY KEY AUTOINCREMENT,created INTEGER NOT NULL,
 kind TEXT NOT NULL,asset TEXT REFERENCES assets(hash),card TEXT,w INTEGER,h INTEGER);
 CREATE INDEX IF NOT EXISTS by_asset ON history(asset);
 CREATE TABLE IF NOT EXISTS previews(asset TEXT PRIMARY KEY REFERENCES assets(hash) ON DELETE CASCADE,
 thumb BLOB, transcript TEXT, status INTEGER NOT NULL DEFAULT 0);
 CREATE TABLE IF NOT EXISTS pins(key TEXT PRIMARY KEY,asset TEXT REFERENCES assets(hash),
 data TEXT NOT NULL,updated INTEGER NOT NULL,closed INTEGER NOT NULL,revision INTEGER NOT NULL);
 UPDATE pins SET closed=1 WHERE closed=0;
 UPDATE previews SET status=0 WHERE status=3;
 PRAGMA user_version=1;")?;
    tx.commit()
}
pub fn init(app: &AppHandle) -> Result<(), String> {
    let dir = app.path().app_local_data_dir().map_err(|_| DB_ERR)?;
    std::fs::create_dir_all(&dir).map_err(|_| DB_ERR)?;
    let mut c = sql(Connection::open(dir.join("library.sqlite3")))?;
    sql(prepare(&mut c))?;
    DB.set(Mutex::new(c)).map_err(|_| DB_ERR)?;
    apply_policy(app)
}
fn asset(c: &Connection, bytes: &[u8]) -> rusqlite::Result<String> {
    let hash = format!("{:x}", Sha256::digest(bytes));
    c.execute(
        "INSERT OR IGNORE INTO assets VALUES(?,?)",
        params![hash, bytes],
    )?;
    Ok(hash)
}
fn collect(c: &Connection) -> rusqlite::Result<()> {
    c.execute_batch(
        "
 DELETE FROM previews WHERE NOT EXISTS(SELECT 1 FROM history h WHERE h.asset=previews.asset);
 DELETE FROM assets WHERE NOT EXISTS(SELECT 1 FROM history h WHERE h.asset=assets.hash)
 AND NOT EXISTS(SELECT 1 FROM pins p WHERE p.asset=assets.hash);",
    )
}
fn prune(c: &Connection, p: Policy) -> rusqlite::Result<()> {
    // Charge each retained PNG and preview only once, even when copied and saved.
    let mut seen = std::collections::HashSet::new();
    let mut size = 0usize;
    let mut through = None;
    {
        let mut s=c.prepare("SELECT h.id,h.asset,coalesce(length(a.png),0)+coalesce(length(p.thumb),0)
 +coalesce(length(cast(p.transcript AS blob)),0),coalesce(length(cast(h.card AS blob)),0)
 FROM history h LEFT JOIN assets a ON h.asset=a.hash LEFT JOIN previews p ON p.asset=h.asset ORDER BY h.id DESC")?;
        let mut rows = s.query([])?;
        let mut count = 0;
        while let Some(r) = rows.next()? {
            size += r.get::<_, usize>(3)?;
            if let Some(k) = r.get::<_, Option<String>>(1)? {
                if seen.insert(k) {
                    size += r.get::<_, usize>(2)?
                }
            }
            count += 1;
            if count > p.limit || size > p.mb.saturating_mul(1024 * 1024) {
                through = Some(r.get::<_, i64>(0)?);
                break;
            }
        }
    }
    if let Some(id) = through {
        c.execute("DELETE FROM history WHERE id<=?", [id])?;
    }
    collect(c)
}
fn change<F>(op: F) -> Result<(), String>
where
    F: FnOnce(&Connection) -> rusqlite::Result<()>,
{
    let mut c = db()?;
    let tx = sql(c.transaction())?;
    sql(op(&tx))?;
    sql(tx.commit())
}
fn changed(app: &AppHandle) {
    let _ = app.emit_to("main", "history-changed", ());
}
pub fn apply_policy(app: &AppHandle) -> Result<(), String> {
    if policy(app).limit > 0 {
        change(|c| prune(c, policy(app)))?;
    }
    changed(app);
    wake(app);
    Ok(())
}
fn insert(
    c: &Connection,
    kind: &str,
    png: Option<&[u8]>,
    card: Option<&str>,
    p: Policy,
) -> rusqlite::Result<()> {
    if p.limit == 0 {
        return Ok(());
    }
    let mut w = 0;
    let mut h = 0;
    let key = if let Some(bytes) = png {
        let hash = asset(c, bytes)?;
        c.execute("INSERT OR IGNORE INTO previews(asset) VALUES(?)", [&hash])?;
        w = u32::from_be_bytes(bytes[16..20].try_into().unwrap());
        h = u32::from_be_bytes(bytes[20..24].try_into().unwrap());
        Some(hash)
    } else {
        None
    };
    c.execute(
        "INSERT INTO history(created,kind,asset,card,w,h) VALUES(?,?,?,?,?,?)",
        params![now() / 1000, kind, key, card, w, h],
    )?;
    prune(c, p)
}
pub fn record(app: &AppHandle, kind: &str, png: Option<&[u8]>, card: Option<&str>) {
    #[cfg(feature = "smoke")]
    if crate::smoke::on() {
        return;
    }
    if policy(app).limit == 0 {
        return;
    }
    if change(|c| insert(c, kind, png, card, policy(app))).is_err() {
        let _ = app.emit_to("main", "notice", DB_ERR);
        return;
    }
    changed(app);
    if png.is_some() {
        wake(app)
    }
}
// A fresh pin already needs line rectangles. Reuse this one recognition pass for
// the history transcript. Status 3 reserves the asset until completion or restart.
fn reserve_pin(c: &Connection, png: &[u8], p: Policy) -> rusqlite::Result<Option<String>> {
    if p.limit == 0 {
        return Ok(None);
    }
    insert(c, "pin", Some(png), None, p)?;
    c.query_row(
        "UPDATE previews SET status=3 WHERE status IN (0,2)
       AND asset=(SELECT asset FROM history WHERE id=last_insert_rowid()) RETURNING asset",
        [],
        |r| r.get(0),
    )
    .optional()
}
pub fn read_new_pin(app: &AppHandle, png: Vec<u8>) -> Result<Vec<ocr::Line>, String> {
    #[cfg(feature = "smoke")]
    if crate::smoke::on() {
        return Ok(Vec::new());
    }
    let mut reserved = None;
    if policy(app).limit != 0 {
        if change(|c| {
            reserved = reserve_pin(c, &png, policy(app))?;
            Ok(())
        })
        .is_err()
        {
            let _ = app.emit_to("main", "notice", DB_ERR);
        } else {
            changed(app);
        }
    }
    let result = ocr::process(png, false);
    if let Some(hash) = reserved {
        let text = result.as_ref().ok().map(|rows| {
            rows.iter()
                .map(|l| l.text.as_str())
                .collect::<Vec<_>>()
                .join("\n")
        });
        if change(|c| finish_index(c, &hash, text.as_deref(), policy(app))).is_ok() {
            changed(app);
        }
    }
    result
}
fn wake(app: &AppHandle) {
    if policy(app).limit == 0 {
        return;
    }
    let sender = INDEXER.get_or_init(|| {
        let (tx, rx) = mpsc::sync_channel(1);
        let app = app.clone();
        thread::spawn(move || {
            while rx.recv().is_ok() {
                while let Ok(true) = index_next(&app) {
                    changed(&app)
                }
            }
        });
        tx
    });
    let _ = sender.try_send(());
}
fn index_next(app: &AppHandle) -> Result<bool, String> {
    if policy(app).limit == 0 {
        return Ok(false);
    }
    // Release the connection before OCR. Re-check the immutable asset on completion.
    let next:Option<(String,Vec<u8>)>=sql(db()?.query_row(
    "SELECT a.hash,a.png FROM previews p JOIN assets a ON a.hash=p.asset WHERE p.status=0 LIMIT 1",
    [],|r|Ok((r.get(0)?,r.get(1)?))).optional())?;
    let Some((hash, png)) = next else {
        return Ok(false);
    };
    let result = ocr::process(png, false).ok().map(|lines| {
        lines
            .into_iter()
            .map(|l| l.text)
            .collect::<Vec<_>>()
            .join("\n")
    });
    change(|c| finish_index(c, &hash, result.as_deref(), policy(app)))?;
    Ok(true)
}
fn finish_index(
    c: &Connection,
    hash: &str,
    result: Option<&str>,
    p: Policy,
) -> rusqlite::Result<()> {
    c.execute(
        "UPDATE previews SET status=?,transcript=? WHERE asset=? AND status IN (0,3)",
        params![if result.is_some() { 1 } else { 2 }, result, hash],
    )?;
    if p.limit == 0 {
        Ok(())
    } else {
        prune(c, p)
    }
}
fn list(
    c: &Connection,
    q: &str,
    date: &str,
    kind: &str,
    before: i64,
) -> rusqlite::Result<Vec<Value>> {
    let mut stmt=c.prepare("SELECT h.id,h.created,h.kind,h.w,h.h,substr(coalesce(h.card,p.transcript,''),1,140),
 CASE WHEN p.status=3 THEN 0 ELSE coalesce(p.status,1) END FROM history h LEFT JOIN previews p ON p.asset=h.asset
 WHERE (?1=0 OR h.id<?1) AND (?2='' OR h.kind=?2) AND (?3='' OR date(h.created/1000,'unixepoch','localtime')=?3)
 AND (?4='' OR instr(lower(coalesce(h.card,p.transcript,'')),lower(?4))>0) ORDER BY h.id DESC LIMIT 36")?;
    let items=stmt.query_map(params![before,kind,date,q],|r|Ok(json!({
 "id":r.get::<_,i64>(0)?,"time":r.get::<_,i64>(1)?,"kind":r.get::<_,String>(2)?,
 "w":r.get::<_,u32>(3)?,"h":r.get::<_,u32>(4)?,"text":r.get::<_,String>(5)?,"status":r.get::<_,i32>(6)?
 })))?;
    items.collect()
}
#[tauri::command]
pub async fn history_list(
    q: String,
    date: String,
    kind: String,
    before: i64,
) -> Result<Vec<Value>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let c = db()?;
        sql(list(&c, q.trim(), &date, &kind, before))
    })
    .await
    .map_err(|e| e.to_string())?
}
fn encode(image: &image::RgbaImage) -> Result<Vec<u8>, String> {
    let mut out = std::io::Cursor::new(Vec::new());
    image
        .write_to(&mut out, image::ImageFormat::Png)
        .map_err(|_| "无法写入图像")?;
    Ok(out.into_inner())
}
fn thumbnail(bytes: &[u8]) -> Result<Vec<u8>, String> {
    let img = io::to_image(bytes)?;
    let scale = (384. / img.width() as f64)
        .min(216. / img.height() as f64)
        .min(1.);
    encode(&image::imageops::thumbnail(
        &img,
        (img.width() as f64 * scale).round().max(1.) as u32,
        (img.height() as f64 * scale).round().max(1.) as u32,
    ))
}
#[tauri::command]
pub async fn history_thumb(app: AppHandle, id: i64) -> Result<tauri::ipc::Response, String> {
    tauri::async_runtime::spawn_blocking(move||{
    let _guard=THUMBS.lock().map_err(|_|DB_ERR)?;
    let (hash,thumb):(String,Option<Vec<u8>>)=db()?.query_row("SELECT p.asset,p.thumb FROM history h JOIN previews p ON p.asset=h.asset WHERE h.id=?",[id],|r|Ok((r.get(0)?,r.get(1)?))).map_err(|_|"历史已移除")?;
    if let Some(bytes)=thumb.filter(|v|io::to_image(v).is_ok()){return Ok(tauri::ipc::Response::new(bytes))}
    let bytes:Vec<u8>=sql(db()?.query_row("SELECT png FROM assets WHERE hash=?",[&hash],|r|r.get(0)))?;
    let small=thumbnail(&bytes)?;
    change(|c|{
        c.execute("UPDATE previews SET thumb=? WHERE asset=?",params![small,hash])?;
        let p=policy(&app);if p.limit==0{Ok(())}else{prune(c,p)}
    })?;
    Ok(tauri::ipc::Response::new(small))
 }).await.map_err(|e|e.to_string())?
}
#[tauri::command]
pub async fn history_do(
    app: AppHandle,
    id: i64,
    kind: String,
    ticket: Option<u64>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move||{
    let st=app.state::<Status>();
    match kind.as_str(){
        "clear"|"delete"|"retry"|"forget"=>{
            change(|c|{
                match kind.as_str(){
                 "clear"=>c.execute("DELETE FROM history",[])?,
                 "forget"=>c.execute("DELETE FROM pins WHERE closed=1",[])?,
                 "retry"=>c.execute("UPDATE previews SET status=0 WHERE asset=(SELECT asset FROM history WHERE id=?)",[id])?,
                 _=>c.execute("DELETE FROM history WHERE id=?",[id])?,
                };
                collect(c)
            })?;
            if kind=="clear"{st.regions.lock().unwrap().areas.clear();}
            if kind=="retry"{wake(&app)}
            if kind=="forget"{st.closed.lock().unwrap().clear();let _=app.emit_to("main","pins",());}
            changed(&app);
            Ok(())
        }
        "copy"|"pin"=>{
            let (card,png):(Option<String>,Option<Vec<u8>>)=db()?.query_row("SELECT h.card,a.png FROM history h LEFT JOIN assets a ON a.hash=h.asset WHERE h.id=?",[id],|r|Ok((r.get(0)?,r.get(1)?))).map_err(|_|"历史已移除")?;
            if png.is_none()&&card.is_none(){return Err("图片数据缺失".into())}
            let image=png.as_deref().map(io::to_image).transpose()?;
            if kind=="copy"{
                let _serial=st.clipboard.claim(ticket.unwrap_or_default())?;
                return match image{
                 Some(img)=>io::copy(&img).map(|_|()),
                 None=>{let value=card.ok_or("没有可复制的内容")?;arboard::Clipboard::new().and_then(|mut c|c.set_text(value)).map_err(|_|"暂时无法复制".into())}
                }
            }
            let data=image.map(|v|arboard::ImageData{width:v.width() as usize,height:v.height() as usize,bytes:v.into_raw().into()});
            let mut s=io::pasted(st.next(),data,card)?;
            s.restored=true;
            pin(&app,s)
        }
        _=>Err("历史操作无效".into())
    }
 }).await.map_err(|e|e.to_string())?
}

#[derive(Serialize, Deserialize)]
struct Draft {
    bounds: Rect,
    base: Option<Rect>,
    model: Option<Value>,
    card: Option<String>,
}
fn save(
    c: &mut Connection,
    s: &Scene,
    revision: i64,
    closed: bool,
    encoded: Option<&[u8]>,
) -> Result<(), String> {
    let draft = Draft {
        bounds: s.bounds,
        base: s.tiles.first().map(|t| t.bounds),
        model: s.model.clone(),
        card: s.card.clone(),
    };
    let payload = serde_json::to_string(&draft).map_err(|_| "贴图数据无效")?;
    let tx = sql(c.transaction())?;
    let hash = encoded.map(|v| sql(asset(&tx, v))).transpose()?;
    sql(tx.execute("INSERT INTO pins(key,asset,data,updated,closed,revision) VALUES(?,?,?,?,?,?)
 ON CONFLICT(key) DO UPDATE SET data=excluded.data,updated=excluded.updated,closed=excluded.closed,revision=excluded.revision
 WHERE pins.closed=0 AND pins.revision<=excluded.revision",
 params![s.key,hash,payload,now(),closed,revision]))?;
    if closed {
        sql(tx.execute("DELETE FROM pins WHERE key IN(SELECT key FROM pins WHERE closed=1 ORDER BY updated DESC LIMIT -1 OFFSET 8)",[]))?;
        sql(collect(&tx))?;
    }
    sql(tx.commit())
}
pub fn persist(s: &Scene, revision: i64, closed: bool) -> Result<(), String> {
    let exists: bool = sql(db()?.query_row(
        "SELECT EXISTS(SELECT 1 FROM pins WHERE key=?)",
        [&s.key],
        |r| r.get(0),
    ))?;
    let bytes = if !exists && s.card.is_none() {
        let t = &s.tiles[0];
        let mut data = Vec::new();
        use image::{
            codecs::png::{CompressionType, FilterType, PngEncoder},
            ImageEncoder,
        };
        PngEncoder::new_with_quality(&mut data, CompressionType::Fast, FilterType::Sub)
            .write_image(
                &t.rgba,
                t.width as u32,
                t.height as u32,
                image::ExtendedColorType::Rgba8,
            )
            .map_err(|_| "无法保存贴图底图")?;
        Some(data)
    } else {
        None
    };
    let mut c = db()?;
    save(&mut c, s, revision, closed, bytes.as_deref())
}
#[tauri::command]
pub async fn checkpoint(
    window: View,
    app: AppHandle,
    id: u64,
    revision: u32,
    model: Option<Value>,
    card: Option<String>,
) -> Result<(), String> {
    #[cfg(feature = "smoke")]
    if crate::smoke::on() {
        return Ok(());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let st = app.state::<Status>();
        let b = platform::bounds(&window)?;
        let _guard = st.pin_io.lock().unwrap();
        let mut s = st
            .scenes
            .lock()
            .unwrap()
            .get(window.label())
            .filter(|s| s.pin && s.id == id)
            .cloned()
            .ok_or("expired")?;
        s.bounds = b;
        if s.card.is_some() {
            s.card = Some(card.ok_or("缺少文字")?)
        }
        s.model = model;
        persist(&s, revision as i64, false)
    })
    .await
    .map_err(|e| e.to_string())?
}
pub fn closed_count() -> usize {
    db().ok()
        .and_then(|c| {
            c.query_row("SELECT count(*) FROM pins WHERE closed=1", [], |r| r.get(0))
                .ok()
        })
        .unwrap_or(0)
}
fn take(c: &Connection, id: u64) -> Result<Scene, String> {
    // A damaged last draft must not hide earlier pins. Keep its row for explicit cleanup.
    let mut stmt=sql(c.prepare("SELECT p.key,p.data,a.png FROM pins p LEFT JOIN assets a ON a.hash=p.asset WHERE closed=1 ORDER BY p.updated DESC"))?;
    let mut rows = sql(stmt.query([]))?;
    let mut error = "还没有关闭过贴图".to_owned();
    while let Some(row) = sql(rows.next())? {
        let key: String = sql(row.get(0))?;
        let payload: String = sql(row.get(1))?;
        let png: Option<Vec<u8>> = sql(row.get(2))?;
        match decode_draft(id, &payload, png) {
            Ok(mut s) => {
                drop(rows);
                sql(c.execute("UPDATE pins SET closed=0,revision=0 WHERE key=?", [&key]))?;
                s.key = key;
                return Ok(s);
            }
            Err(e) => error = e,
        }
    }
    Err(error)
}
fn decode_draft(id: u64, payload: &str, png: Option<Vec<u8>>) -> Result<Scene, String> {
    let data: Draft = serde_json::from_str(payload).map_err(|_| "这张贴图的记录已损坏")?;
    let mut s = if let Some(value) = data.card {
        Scene::card(id, data.bounds, value)
    } else {
        let img = io::to_image(&png.ok_or("未找到贴图底图")?)?;
        let t = Tile::new(
            data.base.ok_or("贴图尺寸丢失")?,
            img.width() as usize,
            img.height() as usize,
            img.into_raw(),
        )?;
        Scene::pin(id, t, None)
    };
    s.model = data.model;
    s.restored = true;
    s.bounds = data.bounds;
    Ok(s)
}
pub fn release(key: &str) {
    if let Ok(c) = db() {
        let _ = c.execute("UPDATE pins SET closed=1 WHERE key=?", [key]);
    }
}
pub fn restore(app: &AppHandle, id: u64) -> Result<(), String> {
    let s = {
        let c = db()?;
        take(&c, id)?
    };
    let key = s.key.clone();
    pin(app, s).inspect_err(|_| release(&key))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn memory() -> Connection {
        let mut c = Connection::open_in_memory().unwrap();
        prepare(&mut c).unwrap();
        c
    }
    fn fixture() -> Vec<u8> {
        encode(&image::RgbaImage::from_pixel(
            12,
            8,
            image::Rgba([0, 32, 44, 255]),
        ))
        .unwrap()
    }
    #[test]
    fn closes_are_bounded_and_active_notes_are_independent() {
        let mut c = memory();
        let b = Rect {
            x: 10,
            y: 10,
            w: 360,
            h: 150,
        };
        for i in 0..11 {
            let mut s = Scene::card(i, b, format!("便签 {i}"));
            s.key = i.to_string();
            save(&mut c, &s, 1, i != 0, None).unwrap();
        }
        assert_eq!(
            c.query_row("SELECT count(*) FROM pins", [], |r| r.get::<_, usize>(0))
                .unwrap(),
            9
        );
        let note = take(&c, 55).unwrap();
        assert_eq!(note.card.as_deref(), Some("便签 10"));
        assert!(note.restored);
        for i in 0..101 {
            insert(
                &c,
                "text",
                None,
                Some(&format!("记录 {i}")),
                Policy::default(),
            )
            .unwrap();
        }
        assert_eq!(
            c.query_row("SELECT count(*) FROM history", [], |r| r.get::<_, usize>(0))
                .unwrap(),
            100
        );
        assert!(list(&c, "记录 0", "", "", 0).unwrap().is_empty());
    }
    #[test]
    #[ignore = "requires the generated bilingual image and installed OCR languages"]
    fn searchable_native_output() {
        let c = memory();
        let p = Policy::default();
        let input = std::fs::read(std::env::var("AZ_OCR_TEST").unwrap()).unwrap();
        insert(&c, "save", Some(&input), None, p).unwrap();
        let hash: String = c
            .query_row("SELECT asset FROM history", [], |r| r.get(0))
            .unwrap();
        let text = ocr::process(input, false)
            .unwrap()
            .into_iter()
            .map(|l| l.text)
            .collect::<Vec<_>>()
            .join("\n");
        finish_index(&c, &hash, Some(&text), p).unwrap();
        for q in ["截图", "screen", "123"] {
            assert_eq!(list(&c, q, "", "save", 0).unwrap().len(), 1)
        }
        c.execute("DELETE FROM history", []).unwrap();
        collect(&c).unwrap();
        finish_index(&c, &hash, Some(&text), p).unwrap();
        assert_eq!(
            c.query_row("SELECT count(*) FROM previews", [], |r| r
                .get::<_, usize>(0))
                .unwrap(),
            0
        );
    }
    #[test]
    fn pin_ocr_is_reserved_once_and_interrupted_indexing_resumes() {
        let mut c = memory();
        let p = Policy::default();
        let png = fixture();
        let key = reserve_pin(&c, &png, p).unwrap().unwrap();
        assert!(reserve_pin(&c, &png, p).unwrap().is_none());
        assert_eq!(
            c.query_row("SELECT status FROM previews", [], |r| r.get::<_, usize>(0))
                .unwrap(),
            3
        );
        prepare(&mut c).unwrap();
        assert_eq!(
            c.query_row("SELECT status FROM previews", [], |r| r.get::<_, usize>(0))
                .unwrap(),
            0
        );
        finish_index(&c, &key, Some("共享文字"), p).unwrap();
        assert_eq!(list(&c, "共享文字", "", "pin", 0).unwrap().len(), 2);
    }
    #[test]
    fn search_dedup_prune_and_repair() {
        let c = memory();
        let p = Policy { limit: 2, mb: 16 };
        let png = fixture();
        insert(&c, "text", None, Some("早上的便签"), p).unwrap();
        insert(&c, "copy", Some(&png), None, p).unwrap();
        insert(&c, "save", Some(&png), None, p).unwrap();
        assert_eq!(list(&c, "", "", "", 0).unwrap().len(), 2);
        assert_eq!(
            c.query_row("SELECT count(*) FROM assets", [], |r| r.get::<_, usize>(0))
                .unwrap(),
            1
        );
        c.execute(
            "UPDATE previews SET status=1,transcript='Az-Screen 文字',thumb=x'6744'",
            [],
        )
        .unwrap();
        assert_eq!(list(&c, "az-screen", "", "save", 0).unwrap().len(), 1);
        assert_eq!(list(&c, "文字", "", "", 3).unwrap().len(), 1);
        assert!(list(&c, "", "1999-07-24", "", 0).unwrap().is_empty());
        let bad: Vec<u8> = c
            .query_row("SELECT thumb FROM previews", [], |r| r.get(0))
            .unwrap();
        assert!(io::to_image(&bad).is_err());
        assert!(io::to_image(&thumbnail(&png).unwrap()).is_ok());
        prune(&c, Policy { mb: 0, ..p }).unwrap();
        assert!(list(&c, "", "", "", 0).unwrap().is_empty());
        insert(&c, "text", None, Some("停用"), Policy { limit: 0, ..p }).unwrap();
        assert!(list(&c, "", "", "", 0).unwrap().is_empty());
    }
    #[test]
    fn restart_preserves_draft_while_history_is_cleared() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test.db");
        let png = fixture();
        let mut c = Connection::open(&path).unwrap();
        prepare(&mut c).unwrap();
        let b = Rect {
            x: -70,
            y: 0,
            w: 12,
            h: 8,
        };
        let mut s = Scene::pin(
            1,
            Tile::new(b, 12, 8, io::to_image(&png).unwrap().into_raw()).unwrap(),
            Some(json!({"zoom":2})),
        );
        s.key = "a".into();
        s.bounds.w = 24;
        save(&mut c, &s, 3, false, Some(&png)).unwrap();
        s.model = None;
        save(&mut c, &s, 1, false, None).unwrap();
        insert(&c, "pin", Some(&png), None, Policy::default()).unwrap();
        prune(&c, Policy { limit: 0, mb: 16 }).unwrap();
        {
            let tx = c.transaction().unwrap();
            tx.execute("DELETE FROM pins", []).unwrap();
        }
        drop(c);
        let mut c = Connection::open(&path).unwrap();
        prepare(&mut c).unwrap();
        c.execute(
            "INSERT INTO pins(key,data,updated,closed,revision) VALUES('corrupt','invalid',?,1,1)",
            [now() + 1],
        )
        .unwrap();
        let restored = take(&c, 7).unwrap();
        assert_eq!(restored.bounds.w, 24);
        assert_eq!(restored.tiles[0].bounds, b);
        assert_eq!(restored.model, Some(json!({"zoom":2})));
        assert!(take(&c, 8).is_err());
        save(&mut c, &restored, 6, true, None).unwrap();
        assert_eq!(take(&c, 9).unwrap().key, "a");
    }
}
