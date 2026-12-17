use super::{io, launch, Status};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};
#[derive(Debug, Default, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    pub keys: [String; 3],
    pub folder: String,
    pub theme: String,
    pub snap: bool,
    pub window_only: bool,
    pub manual_ocr: bool,
    pub history: crate::archive::Policy,
    pub tools: Vec<String>,
    #[serde(skip)]
    requested: [String; 3],
    #[serde(skip_deserializing)]
    pub notices: Vec<String>,
}
const ACTIONS: [&str; 3] = ["capture", "paste", "restore"];
const TITLES: [&str; 3] = ["截图", "贴图", "恢复贴图"];
fn register(app: &AppHandle, key: Shortcut, index: usize) -> Result<(), String> {
    app.global_shortcut()
        .on_shortcut(key, move |app, _, event| {
            if event.state == ShortcutState::Pressed {
                launch(app, ACTIONS[index].to_owned());
            }
        })
        .map_err(|_| "快捷键已占用，请换一组组合键".into())
}
pub fn init(app: &AppHandle) {
    let mut prefs: Settings = io::settings_path(app)
        .ok()
        .and_then(|p| std::fs::read(p).ok())
        .and_then(|v| serde_json::from_slice(&v).ok())
        .unwrap_or_else(|| Settings {
            snap: true,
            ..Settings::default()
        });
    if prefs.folder.is_empty() {
        prefs.folder = io::default_dir(app).display().to_string();
    }
    if prefs.theme.is_empty() {
        prefs.theme = "system".into()
    }
    for (index, entry) in prefs.keys.iter_mut().enumerate() {
        let digit = index + 1;
        if entry.is_empty() {
            *entry = format!("Ctrl+{digit}")
        }
        prefs.requested[index] = entry.clone();
        let mut actual = String::new();
        for candidate in [
            entry.clone(),
            format!("Ctrl+Alt+{digit}"),
            format!("Ctrl+Shift+Alt+{digit}"),
        ] {
            if let Ok(shortcut) = candidate.parse::<Shortcut>() {
                if !app.global_shortcut().is_registered(shortcut)
                    && register(app, shortcut, index).is_ok()
                {
                    actual = candidate;
                    break;
                }
            }
        }
        if actual != *entry {
            prefs.notices.push(format!(
                "{}原快捷键 {} 被占用，{}",
                TITLES[index],
                entry,
                if actual.is_empty() {
                    "请重新设置".into()
                } else {
                    format!("本次使用 {actual}")
                }
            ))
        }
        *entry = actual;
    }
    *app.state::<Status>().prefs.lock().unwrap() = prefs;
}
#[tauri::command]
pub fn settings(state: State<'_, Status>) -> Settings {
    state.prefs.lock().unwrap().clone()
}
#[tauri::command]
pub async fn configure(
    app: AppHandle,
    change: String,
    value: String,
    index: usize,
) -> Result<Settings, String> {
    tauri::async_runtime::spawn_blocking(move || apply(&app, &change, value, index))
        .await
        .map_err(|e| e.to_string())?
}
fn apply(app: &AppHandle, change: &str, value: String, index: usize) -> Result<Settings, String> {
    let st = app.state::<Status>();
    let mut prefs = st.prefs.lock().unwrap().clone();
    if change == "directory" {
        if let Some(folder) = rfd::FileDialog::new()
            .set_directory(&prefs.folder)
            .pick_folder()
        {
            prefs.folder = folder.display().to_string()
        } else {
            return Ok(prefs);
        }
    }
    let _guard = st.changing.lock().unwrap();
    let path = io::settings_path(app)?;
    let mut updated = st.prefs.lock().unwrap().clone();
    let mut swap = None;
    match change {
        "directory" => updated.folder = prefs.folder,
        "snap" => updated.snap = value == "true",
        "controls" => updated.window_only = value != "true",
        "pin_text" => updated.manual_ocr = value != "true",
        "history" => {
            let policy: crate::archive::Policy =
                serde_json::from_str(&value).map_err(|_| "历史设置无效")?;
            if policy.limit > 2000 || !(16..=4096).contains(&policy.mb) {
                return Err("历史容量超出范围".into());
            }
            updated.history = policy;
        }
        "tools" => {
            let tools: Vec<String> =
                serde_json::from_str(&value).map_err(|_| "标注工具配置有误")?;
            let names = [
                "rect",
                "ellipse",
                "arrow",
                "line",
                "pen",
                "highlighter",
                "number",
                "text",
                "mosaic",
                "blur",
                "cover",
            ];
            if tools.is_empty()
                || tools.len() > 6
                || tools
                    .iter()
                    .enumerate()
                    .any(|(i, t)| !names.contains(&t.as_str()) || tools[..i].contains(t))
            {
                return Err("可选择 1 至 6 个工具".into());
            }
            updated.tools = tools;
        }
        "theme" if ["dark", "light", "system"].contains(&value.as_str()) => updated.theme = value,
        "key" if index < 3 => {
            let key = value
                .parse::<Shortcut>()
                .map_err(|_| "不支持这个按键组合")?;
            if key.mods.is_empty() {
                return Err("全局快捷键需要包含修饰键".into());
            }
            let previous = updated.keys[index].parse::<Shortcut>().ok();
            if previous == Some(key) {
                return Ok(updated);
            }
            if app.global_shortcut().is_registered(key) {
                return Err("这个快捷键已分配给其他操作".into());
            }
            register(app, key, index)?;
            swap = Some((key, previous));
            updated.keys[index] = value;
            updated.requested[index] = updated.keys[index].clone();
            updated
                .notices
                .retain(|msg| !msg.starts_with(TITLES[index]));
        }
        _ => return Err("设置项无效".into()),
    }
    // Runtime fallbacks must not replace the user's preferred shortcuts on disk.
    let mut disk = updated.clone();
    disk.keys = updated.requested.clone();
    disk.notices.clear();
    if let Err(e) = io::atomic(&path, &serde_json::to_vec_pretty(&disk).unwrap(), true) {
        if let Some((new, _)) = swap {
            let _ = app.global_shortcut().unregister(new);
        }
        return Err(e.to_string());
    }
    if let Some((_, Some(old))) = swap {
        let _ = app.global_shortcut().unregister(old);
    }
    *st.prefs.lock().unwrap() = updated.clone();
    if change == "history" {
        st.regions
            .lock()
            .unwrap()
            .areas
            .truncate(updated.history.limit);
        crate::archive::apply_policy(app)?;
    }
    Ok(updated)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn key_variations() {
        for digit in 1..=3 {
            let a = format!("Ctrl+{digit}").parse::<Shortcut>().unwrap();
            let b = format!("Ctrl+Alt+{digit}").parse::<Shortcut>().unwrap();
            let c = format!("Ctrl+Shift+Alt+{digit}")
                .parse::<Shortcut>()
                .unwrap();
            assert_ne!(a, b);
            assert_ne!(b, c);
        }
    }
}
