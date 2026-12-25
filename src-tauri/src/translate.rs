//! Cross-platform screenshot translation router.
//! Supports free zero-key endpoints (Bing Web Translator default, Google fallback)
//! alongside user-configured OpenAI-compatible LLMs and DeepL API.
use crate::{io, platform, Status, View};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    sync::Mutex,
    time::{Duration, Instant},
};
use ureq::ResponseExt;

const CHROME_UA: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default)]
pub struct TranslateSettings {
    pub provider: String, // "bing" | "google" | "openai" | "deepl"
    pub target: String,   // "zh-Hans" | "zh-Hant" | "en" | "ja" | "ko" | "fr" | "de" | "es" | "ru"
    pub fallback: String, // used when source matches target
    pub openai_url: String,
    pub openai_key: String,
    pub openai_model: String,
    pub openai_vision: bool,
    pub deepl_key: String,
    pub deepl_url: String,
}

impl Default for TranslateSettings {
    fn default() -> Self {
        Self {
            provider: "bing".into(),
            target: "zh-Hans".into(),
            fallback: "en".into(),
            openai_url: "https://api.openai.com/v1".into(),
            openai_key: String::new(),
            openai_model: "gpt-4o-mini".into(),
            openai_vision: false,
            deepl_key: String::new(),
            deepl_url: String::new(),
        }
    }
}

impl TranslateSettings {
    pub fn validate(&self) -> Result<(), String> {
        if !["bing", "google", "openai", "deepl"].contains(&self.provider.as_str()) {
            return Err("不支持的翻译引擎".into());
        }
        let langs = ["zh-Hans", "zh-Hant", "en", "ja", "ko", "fr", "de", "es", "ru"];
        if !langs.contains(&self.target.as_str()) || !langs.contains(&self.fallback.as_str()) {
            return Err("不支持的目标语言".into());
        }
        for url in [&self.openai_url, &self.deepl_url] {
            let trimmed = url.trim();
            if !trimmed.is_empty()
                && !(trimmed.starts_with("https://") || trimmed.starts_with("http://"))
            {
                return Err("接口地址需要以 http:// 或 https:// 开头".into());
            }
        }
        Ok(())
    }
}

#[derive(Debug, Serialize, Clone, PartialEq, Eq)]
pub struct TranslateResult {
    pub items: Vec<String>,
    pub detected: String,
    pub target: String,
    pub provider: String,
    pub mode: String, // "blocks" | "vision"
}

fn is_loopback(url: &str) -> bool {
    let lower = url.to_ascii_lowercase();
    lower.contains("://127.0.0.1") || lower.contains("://localhost") || lower.contains("://[::1]")
}

fn agent_for(target_url: &str) -> ureq::Agent {
    let mut cfg = ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(25)))
        .http_status_as_error(false)
        .tls_config(
            ureq::tls::TlsConfig::builder()
                .provider(ureq::tls::TlsProvider::NativeTls)
                .root_certs(ureq::tls::RootCerts::PlatformVerifier)
                .build(),
        );
    if is_loopback(target_url) {
        cfg = cfg.proxy(None);
    } else if let Some(env_proxy) = ureq::Proxy::try_from_env() {
        cfg = cfg.proxy(Some(env_proxy));
    } else if let Some(sys_url) = platform::system_proxy() {
        if let Ok(sys_proxy) = ureq::Proxy::new(&sys_url) {
            cfg = cfg.proxy(Some(sys_proxy));
        }
    }
    cfg.build().new_agent()
}

fn language_label(code: &str) -> &'static str {
    match code {
        "zh-Hans" => "Simplified Chinese",
        "zh-Hant" => "Traditional Chinese",
        "en" => "English",
        "ja" => "Japanese",
        "ko" => "Korean",
        "fr" => "French",
        "de" => "German",
        "es" => "Spanish",
        "ru" => "Russian",
        _ => "Simplified Chinese",
    }
}

fn same_language(detected: &str, target: &str) -> bool {
    let a = detected.to_ascii_lowercase();
    let b = target.to_ascii_lowercase();
    if a == b {
        return true;
    }
    if b.starts_with("zh") && a.starts_with("zh") {
        let a_hant = a.contains("hant") || a.contains("tw") || a.contains("hk");
        let b_hant = b.contains("hant");
        return a_hant == b_hant;
    }
    a.split('-').next() == b.split('-').next()
}

fn looks_like_target(texts: &[String], target: &str) -> bool {
    let joined: String = texts.iter().map(String::as_str).collect();
    let mut han = 0usize;
    let mut kana = 0usize;
    let mut hangul = 0usize;
    let mut latin = 0usize;
    let mut cyrillic = 0usize;
    for ch in joined.chars() {
        match ch {
            '\u{4e00}'..='\u{9fff}' => han += 1,
            '\u{3040}'..='\u{30ff}' => kana += 1,
            '\u{ac00}'..='\u{d7af}' => hangul += 1,
            'a'..='z' | 'A'..='Z' => latin += 1,
            '\u{0400}'..='\u{04ff}' => cyrillic += 1,
            _ => {}
        }
    }
    let total = han + kana + hangul + latin + cyrillic;
    if total == 0 {
        return false;
    }
    match target {
        "zh-Hans" | "zh-Hant" => han > 0 && kana == 0 && han * 3 >= total,
        "ja" => kana > 0 && (kana + han) * 2 >= total,
        "ko" => hangul * 2 >= total,
        "ru" => cyrillic * 2 >= total,
        "en" => latin * 4 >= total * 3 && han == 0 && kana == 0 && hangul == 0,
        _ => false,
    }
}

fn resolve_target(texts: &[String], cfg: &TranslateSettings, override_target: Option<&str>) -> String {
    if let Some(t) = override_target.filter(|s| !s.is_empty()) {
        return t.to_owned();
    }
    if !cfg.fallback.is_empty() && cfg.fallback != cfg.target && looks_like_target(texts, &cfg.target) {
        return cfg.fallback.clone();
    }
    cfg.target.clone()
}

fn percent_encode(s: &str) -> String {
    let mut out = String::with_capacity(s.len() * 2);
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

fn chunk_indices(texts: &[String], sep_len: usize, max_chars: usize) -> Vec<std::ops::Range<usize>> {
    let mut ranges = Vec::new();
    let mut start = 0;
    let mut acc = 0;
    for (i, t) in texts.iter().enumerate() {
        let len = t.chars().count();
        if i > start && acc + sep_len + len > max_chars {
            ranges.push(start..i);
            start = i;
            acc = len;
        } else {
            acc += if i == start { len } else { sep_len + len };
        }
    }
    if start < texts.len() {
        ranges.push(start..texts.len());
    }
    ranges
}

#[derive(Clone)]
struct BingSession {
    origin: String,
    referer: String,
    ig: String,
    iid: String,
    key: String,
    token: String,
    cookie: String,
    seq: u32,
    expires_at: Instant,
}

static BING_SESSION: Mutex<Option<BingSession>> = Mutex::new(None);

fn extract_between<'a>(haystack: &'a str, start: &str, end: &str) -> Option<&'a str> {
    let i = haystack.find(start)? + start.len();
    let rest = &haystack[i..];
    let j = rest.find(end)?;
    Some(&rest[..j])
}

fn parse_bing_html(
    html: &str,
    origin: String,
    referer: String,
    cookie: String,
) -> Result<BingSession, String> {
    let ig = extract_between(html, "IG:\"", "\"")
        .or_else(|| extract_between(html, "IG: \"", "\""))
        .ok_or("无法获取 Bing 翻译会话标识")?
        .to_owned();
    let iid = extract_between(html, "data-iid=\"", "\"")
        .unwrap_or("translator.5028")
        .to_owned();
    let marker = html
        .find("params_AbusePreventionHelper")
        .ok_or("无法获取 Bing 翻译令牌")?;
    let bracket_start = html[marker..].find('[').ok_or("Bing 翻译令牌格式异常")? + marker + 1;
    let bracket_end = html[bracket_start..]
        .find(']')
        .ok_or("Bing 翻译令牌格式异常")?
        + bracket_start;
    let tuple = &html[bracket_start..bracket_end];
    let parts: Vec<&str> = tuple.split(',').map(str::trim).collect();
    if parts.len() < 3 {
        return Err("Bing 翻译令牌字段不完整".into());
    }
    let key = parts[0].trim_matches('"').to_owned();
    let token = parts[1].trim_matches('"').to_owned();
    let ttl_ms = parts[2].parse::<u64>().unwrap_or(1_800_000);
    if key.is_empty() || token.is_empty() {
        return Err("Bing 翻译令牌为空".into());
    }
    let ttl = Duration::from_millis((ttl_ms / 2).clamp(60_000, 600_000));
    Ok(BingSession {
        origin,
        referer,
        ig,
        iid,
        key,
        token,
        cookie,
        seq: 1,
        expires_at: Instant::now() + ttl,
    })
}

fn fetch_bing_session(client: &ureq::Agent, page_url: &str, use_cache: bool) -> Result<BingSession, String> {
    if use_cache {
        let mut guard = BING_SESSION.lock().unwrap();
        if let Some(sess) = guard.as_mut() {
            if Instant::now() < sess.expires_at {
                sess.seq = sess.seq.saturating_add(1);
                return Ok(sess.clone());
            }
        }
    }
    let mut resp = client
        .get(page_url)
        .header("User-Agent", CHROME_UA)
        .header("Accept-Language", "zh-CN,zh;q=0.9,en;q=0.8")
        .call()
        .map_err(|_| "无法连接 Bing 翻译，请检查网络或切换翻译引擎".to_string())?;
    let status = resp.status().as_u16();
    if status >= 400 {
        return Err(format!("Bing 翻译暂不可用（HTTP {status}）"));
    }
    let final_uri = resp.get_uri().clone();
    let scheme = final_uri.scheme_str().unwrap_or("https");
    let authority = final_uri
        .authority()
        .map(|a| a.as_str())
        .unwrap_or("www.bing.com");
    let origin = format!("{scheme}://{authority}");
    let referer = final_uri.to_string();
    let mut cookies = Vec::new();
    for val in resp.headers().get_all("set-cookie") {
        if let Ok(s) = val.to_str() {
            if let Some(pair) = s.split(';').next() {
                if pair.contains('=') {
                    cookies.push(pair.trim().to_owned());
                }
            }
        }
    }
    let html = resp
        .body_mut()
        .read_to_string()
        .map_err(|_| "读取 Bing 翻译页面失败".to_string())?;
    let session = parse_bing_html(&html, origin, referer, cookies.join("; "))?;
    if use_cache {
        *BING_SESSION.lock().unwrap() = Some(session.clone());
    }
    Ok(session)
}

fn bing_post_once(
    client: &ureq::Agent,
    sess: &BingSession,
    text: &str,
    target: &str,
) -> Result<(String, String), (bool, String)> {
    let url = format!(
        "{}/ttranslatev3?isVertical=1&IG={}&IID={}.{}",
        sess.origin, sess.ig, sess.iid, sess.seq
    );
    let form = format!(
        "fromLang=auto-detect&to={}&text={}&token={}&key={}&tryFetchingGenderDebiasedTranslations=true",
        percent_encode(target),
        percent_encode(text),
        percent_encode(&sess.token),
        percent_encode(&sess.key),
    );
    let mut req = client
        .post(&url)
        .header("User-Agent", CHROME_UA)
        .header("Content-Type", "application/x-www-form-urlencoded")
        .header("Referer", &sess.referer)
        .header("Origin", &sess.origin);
    if !sess.cookie.is_empty() {
        req = req.header("Cookie", &sess.cookie);
    }
    let mut resp = req
        .send(form.as_bytes())
        .map_err(|_| (false, "无法连接 Bing 翻译服务".to_string()))?;
    let status = resp.status().as_u16();
    let raw = resp
        .body_mut()
        .read_to_string()
        .map_err(|_| (false, "读取 Bing 翻译响应失败".to_string()))?;
    if status == 401 || status == 403 || raw.trim().is_empty() {
        return Err((true, format!("Bing 翻译会话过期（HTTP {status}）")));
    }
    if status >= 400 {
        return Err((false, format!("Bing 翻译返回错误（HTTP {status}）")));
    }
    let parsed: Value = serde_json::from_str(&raw).map_err(|_| (true, "解析 Bing 翻译结果失败".into()))?;
    if let Some(code) = parsed.get("statusCode").and_then(Value::as_i64) {
        let retry = matches!(code, 205 | 401 | 403 | 429);
        return Err((retry, format!("Bing 翻译返回状态异常（{code}）")));
    }
    let first = parsed
        .as_array()
        .and_then(|a| a.first())
        .ok_or_else(|| (true, "Bing 翻译结果格式异常".to_string()))?;
    let detected = first["detectedLanguage"]["language"]
        .as_str()
        .unwrap_or_default()
        .to_owned();
    let translated = first["translations"][0]["text"]
        .as_str()
        .ok_or_else(|| (true, "Bing 翻译未返回译文".to_string()))?
        .to_owned();
    Ok((translated, detected))
}

fn bing_post(
    client: &ureq::Agent,
    page_url: &str,
    use_cache: bool,
    text: &str,
    target: &str,
) -> Result<(String, String), String> {
    let sess = fetch_bing_session(client, page_url, use_cache)?;
    match bing_post_once(client, &sess, text, target) {
        Ok(res) => Ok(res),
        Err((true, _)) if use_cache => {
            *BING_SESSION.lock().unwrap() = None;
            let fresh = fetch_bing_session(client, page_url, true)?;
            bing_post_once(client, &fresh, text, target).map_err(|(_, msg)| msg)
        }
        Err((_, msg)) => Err(msg),
    }
}

fn bing_batch(
    client: &ureq::Agent,
    page_url: &str,
    use_cache: bool,
    texts: &[String],
    target: &str,
) -> Result<(Vec<String>, String), String> {
    const SEP: &str = "\n§§AZ§§\n";
    let mut out = Vec::with_capacity(texts.len());
    let mut detected = String::new();
    for range in chunk_indices(texts, SEP.chars().count(), 800) {
        let slice = &texts[range];
        if slice.len() == 1 {
            let (tr, det) = bing_post(client, page_url, use_cache, &slice[0], target)?;
            if detected.is_empty() {
                detected = det;
            }
            out.push(tr);
            continue;
        }
        let joined = slice.join(SEP);
        let (tr, det) = bing_post(client, page_url, use_cache, &joined, target)?;
        if detected.is_empty() {
            detected = det;
        }
        let parts: Vec<String> = tr.split("§§AZ§§").map(|s| s.trim().to_owned()).collect();
        if parts.len() == slice.len() {
            out.extend(parts);
        } else {
            for item in slice {
                let (one, _) = bing_post(client, page_url, use_cache, item, target)?;
                out.push(one);
            }
        }
    }
    Ok((out, detected))
}

fn bing_translate(
    texts: &[String],
    cfg: &TranslateSettings,
    override_target: Option<&str>,
    page_url: &str,
) -> Result<TranslateResult, String> {
    let client = agent_for(page_url);
    let use_cache = !is_loopback(page_url);
    let mut target = override_target
        .filter(|s| !s.is_empty())
        .unwrap_or(&cfg.target)
        .to_owned();
    let (mut items, detected) = bing_batch(&client, page_url, use_cache, texts, &target)?;
    if override_target.is_none()
        && !detected.is_empty()
        && same_language(&detected, &target)
        && !cfg.fallback.is_empty()
        && !same_language(&detected, &cfg.fallback)
    {
        target = cfg.fallback.clone();
        let (re, _) = bing_batch(&client, page_url, use_cache, texts, &target)?;
        items = re;
    }
    Ok(TranslateResult {
        items,
        detected,
        target,
        provider: "bing".into(),
        mode: "blocks".into(),
    })
}

fn google_lang(code: &str) -> &str {
    match code {
        "zh-Hans" => "zh-CN",
        "zh-Hant" => "zh-TW",
        other => other,
    }
}

fn google_one(
    client: &ureq::Agent,
    api_base: &str,
    text: &str,
    target: &str,
) -> Result<(String, String), String> {
    let tl = google_lang(target);
    let url = format!(
        "{api_base}/translate_a/single?client=gtx&sl=auto&tl={tl}&dt=t&q={}",
        percent_encode(text)
    );
    let mut resp = client
        .get(&url)
        .header("User-Agent", CHROME_UA)
        .call()
        .map_err(|_| "无法连接 Google 翻译，请检查网络或切换为 Bing / API".to_string())?;
    let status = resp.status().as_u16();
    let raw = resp
        .body_mut()
        .read_to_string()
        .map_err(|_| "读取 Google 翻译响应失败".to_string())?;
    if status >= 400 {
        return Err(format!("Google 翻译返回错误（HTTP {status}）"));
    }
    let val: Value = serde_json::from_str(&raw).map_err(|_| "解析 Google 翻译结果失败")?;
    let mut translated = String::new();
    if let Some(segs) = val.get(0).and_then(Value::as_array) {
        for seg in segs {
            if let Some(part) = seg.get(0).and_then(Value::as_str) {
                translated.push_str(part);
            }
        }
    }
    let detected = val
        .get(2)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned();
    Ok((translated, detected))
}

fn google_batch(
    client: &ureq::Agent,
    api_base: &str,
    texts: &[String],
    target: &str,
) -> Result<(Vec<String>, String), String> {
    const SEP: &str = "\n§§AZ§§\n";
    let mut out = Vec::with_capacity(texts.len());
    let mut detected = String::new();
    for range in chunk_indices(texts, SEP.chars().count(), 1400) {
        let slice = &texts[range];
        if slice.len() == 1 {
            let (tr, det) = google_one(client, api_base, &slice[0], target)?;
            if detected.is_empty() {
                detected = det;
            }
            out.push(tr);
            continue;
        }
        let joined = slice.join(SEP);
        let (tr, det) = google_one(client, api_base, &joined, target)?;
        if detected.is_empty() {
            detected = det;
        }
        let parts: Vec<String> = tr.split("§§AZ§§").map(|s| s.trim().to_owned()).collect();
        if parts.len() == slice.len() {
            out.extend(parts);
        } else {
            for item in slice {
                out.push(google_one(client, api_base, item, target)?.0);
            }
        }
    }
    Ok((out, detected))
}

fn google_translate(
    texts: &[String],
    cfg: &TranslateSettings,
    override_target: Option<&str>,
    api_base: &str,
) -> Result<TranslateResult, String> {
    let client = agent_for(api_base);
    let mut target = resolve_target(texts, cfg, override_target);
    let (mut items, detected) = google_batch(&client, api_base, texts, &target)?;
    if override_target.is_none()
        && !detected.is_empty()
        && same_language(&detected, &target)
        && !cfg.fallback.is_empty()
        && !same_language(&detected, &cfg.fallback)
    {
        target = cfg.fallback.clone();
        let (re, _) = google_batch(&client, api_base, texts, &target)?;
        items = re;
    }
    Ok(TranslateResult {
        items,
        detected,
        target,
        provider: "google".into(),
        mode: "blocks".into(),
    })
}

fn deepl_lang(code: &str) -> &str {
    match code {
        "zh-Hans" => "ZH-HANS",
        "zh-Hant" => "ZH-HANT",
        "en" => "EN",
        "ja" => "JA",
        "ko" => "KO",
        "fr" => "FR",
        "de" => "DE",
        "es" => "ES",
        "ru" => "RU",
        _ => "ZH-HANS",
    }
}

fn deepl_translate(
    texts: &[String],
    cfg: &TranslateSettings,
    override_target: Option<&str>,
) -> Result<TranslateResult, String> {
    let key = cfg.deepl_key.trim();
    if key.is_empty() {
        return Err("请先在「设置 → 截屏翻译」中填写 DeepL API Key".into());
    }
    let base = if !cfg.deepl_url.trim().is_empty() {
        cfg.deepl_url.trim().trim_end_matches('/').to_owned()
    } else if key.ends_with(":fx") {
        "https://api-free.deepl.com/v2".into()
    } else {
        "https://api.deepl.com/v2".into()
    };
    let endpoint = if base.ends_with("/translate") {
        base
    } else {
        format!("{base}/translate")
    };
    let target = resolve_target(texts, cfg, override_target);
    let client = agent_for(&endpoint);
    let mut resp = client
        .post(&endpoint)
        .header("Authorization", &format!("DeepL-Auth-Key {key}"))
        .header("Content-Type", "application/json")
        .send_json(json!({
            "text": texts,
            "target_lang": deepl_lang(&target),
        }))
        .map_err(|_| "无法连接 DeepL 服务，请检查网络与接口地址".to_string())?;
    let status = resp.status().as_u16();
    let raw = resp
        .body_mut()
        .read_to_string()
        .map_err(|_| "读取 DeepL 响应失败".to_string())?;
    if status >= 400 {
        return Err(format!(
            "DeepL 返回错误（HTTP {status}），请检查 API Key 和额度"
        ));
    }
    let val: Value = serde_json::from_str(&raw).map_err(|_| "解析 DeepL 响应失败")?;
    let arr = val["translations"].as_array().ok_or("DeepL 响应格式异常")?;
    let mut items = Vec::with_capacity(texts.len());
    let mut detected = String::new();
    for item in arr {
        if detected.is_empty() {
            if let Some(l) = item["detected_source_language"].as_str() {
                detected = l.to_ascii_lowercase();
            }
        }
        items.push(item["text"].as_str().unwrap_or_default().to_owned());
    }
    Ok(TranslateResult {
        items,
        detected,
        target,
        provider: "deepl".into(),
        mode: "blocks".into(),
    })
}

fn extract_json_array(content: &str) -> Option<Vec<String>> {
    let trimmed = content.trim();
    let stripped = trimmed
        .strip_prefix("```json")
        .or_else(|| trimmed.strip_prefix("```"))
        .and_then(|s| s.strip_suffix("```"))
        .map(str::trim)
        .unwrap_or(trimmed);
    let candidate = if let (Some(a), Some(b)) = (stripped.find('['), stripped.rfind(']')) {
        &stripped[a..=b]
    } else {
        stripped
    };
    serde_json::from_str::<Vec<String>>(candidate).ok()
}

fn openai_endpoint(base: &str) -> String {
    let clean = base.trim().trim_end_matches('/');
    if clean.ends_with("/chat/completions") {
        clean.to_owned()
    } else {
        format!("{clean}/chat/completions")
    }
}

fn openai_translate(
    texts: &[String],
    png: Option<&[u8]>,
    cfg: &TranslateSettings,
    override_target: Option<&str>,
) -> Result<TranslateResult, String> {
    let base = cfg.openai_url.trim();
    if base.is_empty() {
        return Err("请先在「设置 → 截屏翻译」中填写接口地址".into());
    }
    let model = if cfg.openai_model.trim().is_empty() {
        "gpt-4o-mini"
    } else {
        cfg.openai_model.trim()
    };
    if cfg.openai_key.trim().is_empty() && !is_loopback(base) {
        return Err("请先在「设置 → 截屏翻译」中填写 API Key（本地 Ollama 可留空）".into());
    }
    let target = resolve_target(texts, cfg, override_target);
    let lang = language_label(&target);
    let vision = cfg.openai_vision && png.is_some();
    let body = if vision {
        let encoded = B64.encode(png.unwrap());
        json!({
            "model": model,
            "temperature": 0.1,
            "messages": [
                {
                    "role": "system",
                    "content": format!("You are a precise screenshot translator. Extract all visible text from the image and translate it naturally into {lang}. Output ONLY the translated text preserving line/paragraph layout, with no extra commentary.")
                },
                {
                    "role": "user",
                    "content": [
                        { "type": "text", "text": format!("Translate the text in this screenshot into {lang}.") },
                        { "type": "image_url", "image_url": { "url": format!("data:image/png;base64,{encoded}") } }
                    ]
                }
            ]
        })
    } else {
        let payload = serde_json::to_string(texts).map_err(|e| e.to_string())?;
        json!({
            "model": model,
            "temperature": 0.1,
            "messages": [
                {
                    "role": "system",
                    "content": format!("You are a precise UI and document translator. Translate each string in the input JSON array into natural {lang}. Return ONLY a valid JSON array of translated strings with the exact same length and order. Do not add explanations or markdown fences.")
                },
                { "role": "user", "content": payload }
            ]
        })
    };
    let endpoint = openai_endpoint(base);
    let client = agent_for(&endpoint);
    let mut req = client
        .post(&endpoint)
        .header("Content-Type", "application/json");
    if !cfg.openai_key.trim().is_empty() {
        req = req.header("Authorization", &format!("Bearer {}", cfg.openai_key.trim()));
    }
    let mut resp = req
        .send_json(&body)
        .map_err(|_| "无法连接 OpenAI 兼容接口，请检查网络、代理或接口地址".to_string())?;
    let status = resp.status().as_u16();
    let raw = resp
        .body_mut()
        .read_to_string()
        .map_err(|_| "读取模型翻译响应失败".to_string())?;
    if status >= 400 {
        let detail = serde_json::from_str::<Value>(&raw)
            .ok()
            .and_then(|v| v["error"]["message"].as_str().map(str::to_owned))
            .unwrap_or_else(|| format!("HTTP {status}"));
        return Err(format!("模型接口返回错误 · {detail}"));
    }
    let val: Value = serde_json::from_str(&raw).map_err(|_| "解析模型响应失败")?;
    let content = val["choices"][0]["message"]["content"]
        .as_str()
        .ok_or("模型未返回有效文本")?
        .trim()
        .to_owned();
    if vision {
        return Ok(TranslateResult {
            items: vec![content],
            detected: String::new(),
            target,
            provider: "openai".into(),
            mode: "vision".into(),
        });
    }
    let items = match extract_json_array(&content) {
        Some(list) if list.len() == texts.len() => list,
        _ => {
            let lines: Vec<String> = content.lines().map(|l| l.trim().to_owned()).collect();
            if lines.len() == texts.len() {
                lines
            } else {
                return Ok(TranslateResult {
                    items: vec![content],
                    detected: String::new(),
                    target,
                    provider: "openai".into(),
                    mode: "vision".into(),
                });
            }
        }
    };
    Ok(TranslateResult {
        items,
        detected: String::new(),
        target,
        provider: "openai".into(),
        mode: "blocks".into(),
    })
}

pub fn run_translate(
    texts: &[String],
    png: Option<&[u8]>,
    cfg: &TranslateSettings,
    override_provider: Option<&str>,
    override_target: Option<&str>,
) -> Result<TranslateResult, String> {
    let provider = override_provider
        .filter(|s| !s.is_empty())
        .unwrap_or(&cfg.provider);
    if texts.is_empty() && !(provider == "openai" && cfg.openai_vision && png.is_some()) {
        return Err("没有可翻译的文字".into());
    }
    match provider {
        "bing" => bing_translate(texts, cfg, override_target, "https://www.bing.com/translator"),
        "google" => {
            google_translate(texts, cfg, override_target, "https://translate.googleapis.com")
        }
        "openai" => openai_translate(texts, png, cfg, override_target),
        "deepl" => deepl_translate(texts, cfg, override_target),
        _ => Err("不支持的翻译引擎".into()),
    }
}

#[tauri::command]
pub async fn translate_texts(
    window: View,
    state: tauri::State<'_, Status>,
    id: u64,
    texts: Vec<String>,
    provider: Option<String>,
    target: Option<String>,
) -> Result<TranslateResult, String> {
    state.check(&window, id)?;
    if texts.len() > 200 || texts.iter().map(String::len).sum::<usize>() > 128 * 1024 {
        return Err("待翻译内容过长，请缩小区域".into());
    }
    let cfg = state.prefs.lock().unwrap().translate.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        run_translate(&texts, None, &cfg, provider.as_deref(), target.as_deref())
    })
    .await
    .map_err(|e| e.to_string())?;
    state.check(&window, id)?;
    result
}

#[tauri::command]
pub async fn translate_image(
    window: View,
    state: tauri::State<'_, Status>,
    request: tauri::ipc::Request<'_>,
) -> Result<TranslateResult, String> {
    let tauri::ipc::InvokeBody::Raw(raw) = request.body() else {
        return Err("图片数据无效".into());
    };
    let (meta, png) = io::packet(raw)?;
    state.check(&window, meta.id)?;
    let png = png.to_vec();
    let target = meta
        .model
        .as_ref()
        .and_then(|v| v["target"].as_str())
        .map(str::to_owned);
    let mut cfg = state.prefs.lock().unwrap().translate.clone();
    cfg.provider = "openai".into();
    cfg.openai_vision = true;
    let result = tauri::async_runtime::spawn_blocking(move || {
        run_translate(&[], Some(&png), &cfg, Some("openai"), target.as_deref())
    })
    .await
    .map_err(|e| e.to_string())?;
    state.check(&window, meta.id)?;
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{Read, Write},
        net::TcpListener,
        thread,
    };

    fn mock_server(responses: Vec<(u16, &'static str, String)>) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        thread::spawn(move || {
            for (status, content_type, body) in responses {
                let Ok((mut stream, _)) = listener.accept() else {
                    break;
                };
                let mut buf = [0u8; 4096];
                let _ = stream.read(&mut buf);
                let resp = format!(
                    "HTTP/1.1 {status} OK\r\nContent-Type: {content_type}\r\nSet-Cookie: MUID=abc123; path=/\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = stream.write_all(resp.as_bytes());
            }
        });
        format!("http://{addr}")
    }

    #[test]
    fn bing_fallback_language_and_blocks() {
        let html = r#"<html><script>var _G={IG:"TESTIG99"};var params_AbusePreventionHelper = [1798180774235,"tok-abc",3600000];</script><div data-iid="translator.5025"></div></html>"#;
        let base = mock_server(vec![
            (200, "text/html", html.into()),
            (
                200,
                "application/json",
                r#"[{"detectedLanguage":{"language":"zh-Hans"},"translations":[{"text":"截图工具\n§§AZ§§\n你好"}]}]"#.into(),
            ),
            (200, "text/html", html.into()),
            (
                200,
                "application/json",
                r#"[{"detectedLanguage":{"language":"zh-Hans"},"translations":[{"text":"Screenshot tool\n§§AZ§§\nHello"}]}]"#.into(),
            ),
        ]);
        let cfg = TranslateSettings::default();
        let res = bing_translate(
            &["截图工具".into(), "你好".into()],
            &cfg,
            None,
            &format!("{base}/translator"),
        )
        .unwrap();
        assert_eq!(res.target, "en");
        assert_eq!(res.items, vec!["Screenshot tool", "Hello"]);
    }

    #[test]
    fn google_batch_separator_and_openai_fenced_json() {
        let g = mock_server(vec![(
            200,
            "application/json",
            r#"[[["你好\n§§AZ§§\n世界","Hello\n§§AZ§§\nWorld",null,null,1]],null,"en"]"#.into(),
        )]);
        let cfg = TranslateSettings {
            provider: "google".into(),
            ..Default::default()
        };
        let res = google_translate(&["Hello".into(), "World".into()], &cfg, None, &g).unwrap();
        assert_eq!(res.items, vec!["你好", "世界"]);
        assert_eq!(res.detected, "en");

        let oa = mock_server(vec![(
            200,
            "application/json",
            r#"{"choices":[{"message":{"content":"```json\n[\"设置\",\"取消\"]\n```"}}]}"#.into(),
        )]);
        let cfg = TranslateSettings {
            provider: "openai".into(),
            openai_url: oa,
            openai_model: "local-test".into(),
            ..Default::default()
        };
        let res =
            openai_translate(&["Settings".into(), "Cancel".into()], None, &cfg, None).unwrap();
        assert_eq!(res.items, vec!["设置", "取消"]);
        assert_eq!(res.mode, "blocks");
    }

    #[test]
    fn deepl_translation_and_settings_validation() {
        let dl = mock_server(vec![(
            200,
            "application/json",
            r#"{"translations":[{"detected_source_language":"EN","text":"已完成"}]}"#.into(),
        )]);
        let cfg = TranslateSettings {
            provider: "deepl".into(),
            deepl_key: "test-key:fx".into(),
            deepl_url: dl,
            ..Default::default()
        };
        assert!(cfg.validate().is_ok());
        let res = deepl_translate(&["Done".into()], &cfg, None).unwrap();
        assert_eq!(res.items, vec!["已完成"]);
        assert_eq!(res.detected, "en");

        let bad = TranslateSettings {
            provider: "unknown".into(),
            ..Default::default()
        };
        assert!(bad.validate().is_err());
    }

    #[test]
    fn chunk_indices_splits_long_batches_cleanly() {
        let items: Vec<String> = (0..5).map(|i| format!("block-{i}-{}", "x".repeat(300))).collect();
        let ranges = chunk_indices(&items, 8, 800);
        assert_eq!(ranges, vec![0..2, 2..4, 4..5]);
    }

    #[test]
    #[ignore = "live HTTPS network smoke test for Bing and Google free translation"]
    fn live_bing_and_google_translate() {
        let cfg = TranslateSettings::default();
        let bing = run_translate(
            &["Hello world".into(), "Screenshot tool".into()],
            None,
            &cfg,
            Some("bing"),
            Some("zh-Hans"),
        )
        .unwrap();
        assert_eq!(bing.items.len(), 2);
        assert!(bing.items[0].contains("你好") || bing.items[0].contains("世界"));
        assert!(bing.items[1].contains("截图"));

        // Verify auto-fallback: Chinese input -> English fallback.
        let bing_en = run_translate(&["截屏翻译工具".into()], None, &cfg, Some("bing"), None).unwrap();
        assert_eq!(bing_en.target, "en");
        assert!(!bing_en.items[0].is_empty());

        let google = run_translate(
            &["Hello world".into(), "Screenshot tool".into()],
            None,
            &cfg,
            Some("google"),
            Some("zh-Hans"),
        )
        .unwrap();
        assert_eq!(google.items.len(), 2);
        assert!(google.items[0].contains("你好") || google.items[0].contains("世界"));
    }
}
