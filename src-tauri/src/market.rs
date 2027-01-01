use crate::models::{
    IntradayPoint, MarketSnapshot, PriceAlert, PriceAlertLog, QuoteSourceHealth, StockIntraday,
    StockQuote, StockSearchResult,
};
use crate::windows::AppState;
use chrono::{DateTime, Datelike, FixedOffset, Timelike, Utc, Weekday};
use encoding_rs::GB18030;
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_notification::NotificationExt;

const USER_AGENT: &str =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

pub struct MarketRuntimeState {
    pub quotes: HashMap<String, StockQuote>,
    pub intraday: HashMap<String, StockIntraday>,
    pub intraday_fetched_at: HashMap<String, Instant>,
    pub session_ticks: HashMap<String, (String, Vec<IntradayPoint>)>,
    pub active_source: Option<String>,
    pub last_refresh_at: Option<String>,
    pub last_error: Option<String>,
    pub source_health: HashMap<String, QuoteSourceHealth>,
}

impl Default for MarketRuntimeState {
    fn default() -> Self {
        let mut source_health = HashMap::new();
        for (id, label) in [
            ("tencent", "腾讯财经"),
            ("sina", "新浪财经"),
            ("eastmoney", "东方财富"),
        ] {
            source_health.insert(
                id.to_string(),
                QuoteSourceHealth {
                    id: id.to_string(),
                    label: label.to_string(),
                    ok: false,
                    latency_ms: None,
                    last_checked_at: None,
                    last_error: None,
                },
            );
        }
        Self {
            quotes: HashMap::new(),
            intraday: HashMap::new(),
            intraday_fetched_at: HashMap::new(),
            session_ticks: HashMap::new(),
            active_source: None,
            last_refresh_at: None,
            last_error: None,
            source_health,
        }
    }
}

impl MarketRuntimeState {
    pub fn ordered_health(&self) -> Vec<QuoteSourceHealth> {
        ["tencent", "sina", "eastmoney"]
            .iter()
            .filter_map(|id| self.source_health.get(*id).cloned())
            .collect()
    }
}

pub fn source_label(id: &str) -> &'static str {
    match id {
        "tencent" => "腾讯财经",
        "sina" => "新浪财经",
        "eastmoney" => "东方财富",
        _ => "未知数据源",
    }
}

pub fn build_http_client() -> reqwest::Client {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(4))
        .connect_timeout(Duration::from_secs(3))
        .user_agent(USER_AGENT)
        .build()
        .unwrap_or_else(|_| reqwest::Client::new())
}

/// Normalizes A-share inputs (`600519`, `sh600519`, `600519.SH`, `000858.sz`, `830799`, etc.)
/// into canonical lowercase `sh`/`sz`/`bj` + 6 digits format.
pub fn normalize_a_share_symbol(input: &str) -> Result<String, String> {
    let raw = input.trim().to_ascii_lowercase();
    if raw.is_empty() {
        return Err("请输入 A 股代码或名称".into());
    }

    let (explicit_prefix, digits) = if let Some(rest) = raw.strip_prefix("sh") {
        (Some("sh"), rest)
    } else if let Some(rest) = raw.strip_prefix("sz") {
        (Some("sz"), rest)
    } else if let Some(rest) = raw.strip_prefix("bj") {
        (Some("bj"), rest)
    } else if let Some(rest) = raw.strip_suffix(".sh").or_else(|| raw.strip_suffix(".ss")) {
        (Some("sh"), rest)
    } else if let Some(rest) = raw.strip_suffix(".sz") {
        (Some("sz"), rest)
    } else if let Some(rest) = raw.strip_suffix(".bj") {
        (Some("bj"), rest)
    } else {
        (None, raw.as_str())
    };

    if digits.len() != 6 || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return Err(format!("无法识别的 A 股代码：{input}"));
    }

    let market = match explicit_prefix {
        Some(m) => m,
        None => {
            if digits.starts_with("6")
                || digits.starts_with("5")
                || digits.starts_with("900")
            {
                "sh"
            } else if digits.starts_with("0")
                || digits.starts_with("3")
                || digits.starts_with("1")
                || digits.starts_with("200")
            {
                "sz"
            } else if digits.starts_with("8")
                || digits.starts_with("4")
                || digits.starts_with("92")
            {
                "bj"
            } else {
                return Err(format!("暂不支持该代码前缀：{digits}"));
            }
        }
    };

    Ok(format!("{market}{digits}"))
}

fn to_eastmoney_secid(symbol: &str) -> Option<String> {
    if symbol.len() != 8 {
        return None;
    }
    let (market, code) = symbol.split_at(2);
    let mcode = match market {
        "sh" => "1",
        "sz" | "bj" => "0",
        _ => return None,
    };
    Some(format!("{mcode}.{code}"))
}

pub fn beijing_offset() -> FixedOffset {
    FixedOffset::east_opt(8 * 3600).unwrap()
}

pub fn is_a_share_trading_time_at(utc: DateTime<Utc>) -> bool {
    let bj = utc.with_timezone(&beijing_offset());
    if matches!(bj.weekday(), Weekday::Sat | Weekday::Sun) {
        return false;
    }
    let mins = bj.hour() * 60 + bj.minute();
    let morning = (9 * 60 + 15..=11 * 60 + 32).contains(&mins);
    let afternoon = (13 * 60..=15 * 60 + 5).contains(&mins);
    morning || afternoon
}

pub fn is_a_share_trading_time() -> bool {
    is_a_share_trading_time_at(Utc::now())
}

fn parse_f64_or_zero(s: &str) -> f64 {
    let t = s.trim();
    if t.is_empty() || t == "-" || t == "--" {
        return 0.0;
    }
    t.parse::<f64>().ok().filter(|v| v.is_finite()).unwrap_or(0.0)
}

fn parse_opt_positive_f64(s: &str) -> Option<f64> {
    let t = s.trim();
    if t.is_empty() || t == "-" || t == "--" {
        return None;
    }
    t.parse::<f64>()
        .ok()
        .filter(|v| v.is_finite() && *v > 0.0)
        .map(round2)
}

fn json_f64(v: &Value) -> f64 {
    match v {
        Value::Number(n) => n.as_f64().unwrap_or(0.0),
        Value::String(s) => parse_f64_or_zero(s),
        _ => 0.0,
    }
}

fn json_opt_positive_f64(v: Option<&Value>) -> Option<f64> {
    let raw = match v? {
        Value::Number(n) => n.as_f64()?,
        Value::String(s) => return parse_opt_positive_f64(s),
        _ => return None,
    };
    if raw.is_finite() && raw > 0.0 {
        Some(round2(raw))
    } else {
        None
    }
}

fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

fn apply_zero_price_guard(price: f64, prev_close: f64, change: f64, change_pct: f64) -> (f64, f64, f64) {
    if price <= 0.0 && prev_close > 0.0 {
        (prev_close, 0.0, 0.0)
    } else if change == 0.0 && change_pct == 0.0 && price > 0.0 && prev_close > 0.0 {
        let diff = price - prev_close;
        (price, round2(diff), round2(diff / prev_close * 100.0))
    } else {
        (price, round2(change), round2(change_pct))
    }
}

/// Pure parser for Tencent (`qt.gtimg.cn`) response text (already decoded from GB18030).
pub fn parse_tencent_quotes(body: &str, now_iso: &str) -> Vec<StockQuote> {
    let mut quotes = Vec::new();
    for stmt in body.split(';') {
        let trimmed = stmt.trim();
        let Some(rest) = trimmed.strip_prefix("v_") else {
            continue;
        };
        let Some((sym_raw, val_raw)) = rest.split_once('=') else {
            continue;
        };
        let symbol = sym_raw.trim().to_ascii_lowercase();
        let inner = val_raw.trim().trim_matches('"');
        if inner.is_empty() {
            continue;
        }
        let fields: Vec<&str> = inner.split('~').collect();
        if fields.len() < 38 {
            continue;
        }
        let name = fields[1].trim().to_string();
        let raw_price = parse_f64_or_zero(fields[3]);
        let prev_close = parse_f64_or_zero(fields[4]);
        let open = parse_f64_or_zero(fields[5]);
        let raw_change = parse_f64_or_zero(fields[31]);
        let raw_change_pct = parse_f64_or_zero(fields[32]);
        let high = parse_f64_or_zero(fields[33]);
        let low = parse_f64_or_zero(fields[34]);
        let volume = parse_f64_or_zero(fields[36]); // 手 (lots)
        let turnover = parse_f64_or_zero(fields[37]); // 万元
        let turnover_rate = fields.get(38).and_then(|s| parse_opt_positive_f64(s));
        let volume_ratio = fields.get(49).and_then(|s| parse_opt_positive_f64(s));

        let (price, change, change_pct) =
            apply_zero_price_guard(raw_price, prev_close, raw_change, raw_change_pct);
        if price <= 0.0 && prev_close <= 0.0 {
            continue;
        }
        quotes.push(StockQuote {
            symbol,
            name,
            price,
            prev_close,
            open: if open > 0.0 { open } else { prev_close },
            high: if high > 0.0 { high } else { price },
            low: if low > 0.0 { low } else { price },
            change,
            change_pct,
            volume,
            turnover,
            turnover_rate,
            volume_ratio,
            // Yesterday's close is useful in the parser, but is not a live quote.
            updated_at: if raw_price > 0.0 {now_iso.to_string()} else {String::new()},
            source: "tencent".to_string(),
        });
    }
    quotes
}

/// Pure parser for Sina (`hq.sinajs.cn`) response text (already decoded from GB18030).
pub fn parse_sina_quotes(body: &str, now_iso: &str) -> Vec<StockQuote> {
    let mut quotes = Vec::new();
    for line in body.lines() {
        let trimmed = line.trim().trim_end_matches(';');
        let Some(rest) = trimmed.strip_prefix("var hq_str_") else {
            continue;
        };
        let Some((sym_raw, val_raw)) = rest.split_once('=') else {
            continue;
        };
        let symbol = sym_raw.trim().to_ascii_lowercase();
        let inner = val_raw.trim().trim_matches('"');
        if inner.is_empty() {
            continue;
        }
        let fields: Vec<&str> = inner.split(',').collect();
        if fields.len() < 10 {
            continue;
        }
        let name = fields[0].trim().to_string();
        let open = parse_f64_or_zero(fields[1]);
        let prev_close = parse_f64_or_zero(fields[2]);
        let raw_price = parse_f64_or_zero(fields[3]);
        let high = parse_f64_or_zero(fields[4]);
        let low = parse_f64_or_zero(fields[5]);
        let volume = parse_f64_or_zero(fields[8]) / 100.0; // shares -> lots
        let turnover = parse_f64_or_zero(fields[9]) / 10_000.0; // yuan -> 万元

        let (price, change, change_pct) = apply_zero_price_guard(raw_price, prev_close, 0.0, 0.0);
        if price <= 0.0 && prev_close <= 0.0 {
            continue;
        }
        quotes.push(StockQuote {
            symbol,
            name,
            price,
            prev_close,
            open: if open > 0.0 { open } else { prev_close },
            high: if high > 0.0 { high } else { price },
            low: if low > 0.0 { low } else { price },
            change,
            change_pct,
            volume: round2(volume),
            turnover: round2(turnover),
            turnover_rate: None,
            volume_ratio: None,
            // Yesterday's close is useful in the parser, but is not a live quote.
            updated_at: if raw_price > 0.0 {now_iso.to_string()} else {String::new()},
            source: "sina".to_string(),
        });
    }
    quotes
}

/// Pure parser for Eastmoney (`push2.eastmoney.com/api/qt/ulist.np/get`) JSON response.
pub fn parse_eastmoney_quotes(body: &str, requested: &[String], now_iso: &str) -> Vec<StockQuote> {
    let Ok(root) = serde_json::from_str::<Value>(body) else {
        return Vec::new();
    };
    let Some(diff) = root.pointer("/data/diff").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    let mut secid_to_symbol: HashMap<String, String> = HashMap::new();
    for sym in requested {
        if let Some(secid) = to_eastmoney_secid(sym) {
            secid_to_symbol.insert(secid, sym.clone());
        }
    }

    let mut quotes = Vec::new();
    for item in diff {
        let code = item
            .get("f12")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim();
        if code.is_empty() {
            continue;
        }
        let m = item.get("f13").and_then(|v| v.as_i64()).unwrap_or(0);
        let secid = format!("{m}.{code}");
        let symbol = secid_to_symbol.get(&secid).cloned().unwrap_or_else(|| {
            let prefix = if m == 1 {
                "sh"
            } else if code.starts_with('8') || code.starts_with('4') || code.starts_with("92") {
                "bj"
            } else {
                "sz"
            };
            format!("{prefix}{code}")
        });

        let name = item
            .get("f14")
            .and_then(|v| v.as_str())
            .unwrap_or(code)
            .trim()
            .to_string();
        let raw_price = json_f64(item.get("f2").unwrap_or(&Value::Null));
        let raw_change_pct = json_f64(item.get("f3").unwrap_or(&Value::Null));
        let raw_change = json_f64(item.get("f4").unwrap_or(&Value::Null));
        let volume = json_f64(item.get("f5").unwrap_or(&Value::Null)); // 手
        let turnover = json_f64(item.get("f6").unwrap_or(&Value::Null)) / 10_000.0; // yuan -> 万元
        let turnover_rate = json_opt_positive_f64(item.get("f8"));
        let volume_ratio = json_opt_positive_f64(item.get("f10"));
        let high = json_f64(item.get("f15").unwrap_or(&Value::Null));
        let low = json_f64(item.get("f16").unwrap_or(&Value::Null));
        let open = json_f64(item.get("f17").unwrap_or(&Value::Null));
        let prev_close = json_f64(item.get("f18").unwrap_or(&Value::Null));

        let (price, change, change_pct) =
            apply_zero_price_guard(raw_price, prev_close, raw_change, raw_change_pct);
        if price <= 0.0 && prev_close <= 0.0 {
            continue;
        }

        quotes.push(StockQuote {
            symbol,
            name,
            price,
            prev_close,
            open: if open > 0.0 { open } else { prev_close },
            high: if high > 0.0 { high } else { price },
            low: if low > 0.0 { low } else { price },
            change,
            change_pct,
            volume: round2(volume),
            turnover: round2(turnover),
            turnover_rate,
            volume_ratio,
            // Yesterday's close is useful in the parser, but is not a live quote.
            updated_at: if raw_price > 0.0 {now_iso.to_string()} else {String::new()},
            source: "eastmoney".to_string(),
        });
    }
    quotes
}

async fn fetch_source(
    client: &reqwest::Client,
    source_id: &str,
    symbols: &[String],
) -> Result<(Vec<StockQuote>, u64), String> {
    if symbols.is_empty() {
        return Ok((Vec::new(), 0));
    }
    let started = Instant::now();
    let now_iso = Utc::now().to_rfc3339();
    let quotes = match source_id {
        "tencent" => {
            let csv = symbols.join(",");
            let url = format!("https://qt.gtimg.cn/q={csv}");
            let resp = client
                .get(&url)
                .send()
                .await
                .map_err(|e| format!("腾讯源请求失败: {e}"))?;
            if !resp.status().is_success() {
                return Err(format!("腾讯源状态码异常: {}", resp.status()));
            }
            let bytes = resp.bytes().await.map_err(|e| e.to_string())?;
            let (decoded, _, _) = GB18030.decode(&bytes);
            parse_tencent_quotes(&decoded, &now_iso)
        }
        "sina" => {
            let csv = symbols.join(",");
            let url = format!("https://hq.sinajs.cn/list={csv}");
            let resp = client
                .get(&url)
                .header("Referer", "https://finance.sina.com.cn/")
                .send()
                .await
                .map_err(|e| format!("新浪源请求失败: {e}"))?;
            if !resp.status().is_success() {
                return Err(format!("新浪源状态码异常: {}", resp.status()));
            }
            let bytes = resp.bytes().await.map_err(|e| e.to_string())?;
            let (decoded, _, _) = GB18030.decode(&bytes);
            parse_sina_quotes(&decoded, &now_iso)
        }
        "eastmoney" => {
            let secids: Vec<String> = symbols
                .iter()
                .filter_map(|s| to_eastmoney_secid(s))
                .collect();
            if secids.is_empty() {
                return Err("无有效东方财富代码".into());
            }
            let url = format!(
                "https://push2.eastmoney.com/api/qt/ulist.np/get?fltt=2&invt=2&fields=f12,f13,f14,f2,f3,f4,f5,f6,f8,f10,f15,f16,f17,f18&secids={}",
                secids.join(",")
            );
            let resp = client
                .get(&url)
                .header("Referer", "https://quote.eastmoney.com/")
                .send()
                .await
                .map_err(|e| format!("东方财富源请求失败: {e}"))?;
            if !resp.status().is_success() {
                return Err(format!("东方财富源状态码异常: {}", resp.status()));
            }
            let body = resp.text().await.map_err(|e| e.to_string())?;
            parse_eastmoney_quotes(&body, symbols, &now_iso)
        }
        other => return Err(format!("未知数据源: {other}")),
    };

    let elapsed_ms = started.elapsed().as_millis() as u64;
    if quotes.is_empty() {
        return Err(format!("{} 返回为空或解析失败", source_label(source_id)));
    }
    Ok((quotes, elapsed_ms))
}

fn record_source_health(
    runtime: &Arc<Mutex<MarketRuntimeState>>,
    source_id: &str,
    ok: bool,
    latency_ms: Option<u64>,
    err: Option<String>,
) {
    if let Ok(mut rt) = runtime.lock() {
        let entry = rt
            .source_health
            .entry(source_id.to_string())
            .or_insert_with(|| QuoteSourceHealth {
                id: source_id.to_string(),
                label: source_label(source_id).to_string(),
                ok: false,
                latency_ms: None,
                last_checked_at: None,
                last_error: None,
            });
        entry.ok = ok;
        entry.latency_ms = latency_ms;
        entry.last_checked_at = Some(Utc::now().to_rfc3339());
        entry.last_error = err;
    }
}

pub async fn fetch_quotes_with_failover(
    client: &reqwest::Client,
    symbols: &[String],
    runtime: &Arc<Mutex<MarketRuntimeState>>,
) -> Result<(Vec<StockQuote>, String), String> {
    if symbols.is_empty() {
        return Ok((Vec::new(), String::new()));
    }
    let mut missing = symbols.to_vec();
    let mut accepted = HashMap::new();
    let mut errors = Vec::new();
    for src in ["tencent", "sina", "eastmoney"] {
        if missing.is_empty() { break; }
        match fetch_source(client, src, &missing).await {
            Ok((quotes, latency_ms)) => {
                let before = missing.len();
                merge_quotes(&mut missing, &mut accepted, quotes);
                let complete = missing.is_empty();
                record_source_health(runtime, src, complete, Some(latency_ms),
                    (!complete).then(||format!("缺少 {} / {} 只报价", missing.len(),before)));
            }
            Err(err) => {
                record_source_health(runtime, src, false, None, Some(err.clone()));
                errors.push(err);
            }
        }
    }
    let rows: Vec<_> = symbols.iter().filter_map(|s|accepted.remove(s)).collect();
    let Some(first) = rows.first() else {
        return Err(if errors.is_empty() { "暂未取得有效报价".into() } else { errors.join("；") });
    };
    let source = if rows.iter().all(|q|q.source == first.source) {first.source.clone()} else {"mixed".into()};
    Ok((rows, source))
}

fn merge_quotes(missing: &mut Vec<String>, accepted: &mut HashMap<String,StockQuote>, quotes: Vec<StockQuote>) {
    let wanted: std::collections::HashSet<_> = missing.iter().cloned().collect();
    for q in quotes {
        if wanted.contains(&q.symbol) && !q.name.trim().is_empty() && q.price.is_finite()
            && q.price > 0.0 && q.prev_close > 0.0 && q.prev_close.is_finite()
            && !q.updated_at.is_empty() && q.change_pct.is_finite() && q.change.is_finite() {
            accepted.entry(q.symbol.clone()).or_insert(q);
        }
    }
    missing.retain(|s|!accepted.contains_key(s));
}

pub async fn probe_all_sources(
    client: &reqwest::Client,
    runtime: &Arc<Mutex<MarketRuntimeState>>,
) -> Vec<QuoteSourceHealth> {
    let probe_symbols = vec!["sh000001".to_string()];
    for src in ["tencent", "sina", "eastmoney"] {
        match fetch_source(client, src, &probe_symbols).await {
            Ok((_, latency_ms)) => {
                record_source_health(runtime, src, true, Some(latency_ms), None);
            }
            Err(err) => {
                record_source_health(runtime, src, false, None, Some(err));
            }
        }
    }
    runtime
        .lock()
        .map(|rt| rt.ordered_health())
        .unwrap_or_default()
}

fn builtin_popular_a_shares() -> Vec<StockSearchResult> {
    vec![
        ("sh000001", "000001", "上证指数", "沪"),
        ("sz399001", "399001", "深证成指", "深"),
        ("sz399006", "399006", "创业板指", "深"),
        ("sh000300", "000300", "沪深300", "沪"),
        ("sh600519", "600519", "贵州茅台", "沪"),
        ("sz300750", "300750", "宁德时代", "深"),
        ("sh601318", "601318", "中国平安", "沪"),
        ("sh600036", "600036", "招商银行", "沪"),
        ("sz000858", "000858", "五粮液", "深"),
        ("sz002594", "002594", "比亚迪", "深"),
        ("sh600900", "600900", "长江电力", "沪"),
        ("sh601899", "601899", "紫金矿业", "沪"),
        ("sh510300", "510300", "沪深300ETF", "沪"),
        ("sh510050", "510050", "上证50ETF", "沪"),
    ]
    .into_iter()
    .map(|(symbol, code, name, market)| StockSearchResult {
        symbol: symbol.into(),
        code: code.into(),
        name: name.into(),
        market: market.into(),
    })
    .collect()
}

fn fallback_search_a_shares(query: &str) -> Vec<StockSearchResult> {
    let q = query.trim().to_ascii_lowercase();
    let mut results = Vec::new();
    if let Ok(sym) = normalize_a_share_symbol(&q) {
        let code = sym[2..].to_string();
        let market = match &sym[..2] {
            "sh" => "沪",
            "sz" => "深",
            _ => "北",
        };
        if let Some(known) = builtin_popular_a_shares().into_iter().find(|s| s.symbol == sym) {
            results.push(known);
        } else {
            results.push(StockSearchResult {
                symbol: sym,
                code: code.clone(),
                name: format!("A股 {code}"),
                market: market.into(),
            });
        }
    }
    for item in builtin_popular_a_shares() {
        if item.name.to_lowercase().contains(&q)
            || item.code.contains(&q)
            || item.symbol.contains(&q)
        {
            if !results.iter().any(|r| r.symbol == item.symbol) {
                results.push(item);
            }
        }
    }
    results.into_iter().take(8).collect()
}

pub async fn search_a_shares(
    client: &reqwest::Client,
    query: &str,
) -> Result<Vec<StockSearchResult>, String> {
    let q = query.trim();
    if q.is_empty() {
        return Ok(builtin_popular_a_shares().into_iter().take(6).collect());
    }

    let url = "https://searchapi.eastmoney.com/api/suggest/get";
    let resp = client
        .get(url)
        .query(&[
            ("input", q),
            ("type", "14"),
            ("token", "D43BF722C8E33BDC906FB84D85E326E8"),
            ("count", "12"),
        ])
        .header("Referer", "https://quote.eastmoney.com/")
        .send()
        .await;

    if let Ok(r) = resp {
        if r.status().is_success() {
            if let Ok(json) = r.json::<Value>().await {
                if let Some(arr) = json
                    .pointer("/QuotationCodeTable/Data")
                    .and_then(|v| v.as_array())
                {
                    let mut out = Vec::new();
                    for item in arr {
                        let code = item.get("Code").and_then(|v| v.as_str()).unwrap_or("").trim();
                        let name = item.get("Name").and_then(|v| v.as_str()).unwrap_or("").trim();
                        let market_num = item
                            .get("MktNum")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .trim();
                        let sec_type = item
                            .get("SecurityTypeName")
                            .and_then(|v| v.as_str())
                            .unwrap_or("");
                        if code.len() != 6 || !code.bytes().all(|b| b.is_ascii_digit()) {
                            continue;
                        }
                        let is_a_share = matches!(market_num, "1" | "0")
                            && (sec_type.contains("沪")
                                || sec_type.contains("深")
                                || sec_type.contains("京")
                                || sec_type.contains("A")
                                || sec_type.contains("ETF")
                                || sec_type.contains("指数"));
                        if !is_a_share {
                            continue;
                        }
                        let prefix = if market_num == "1" {
                            "sh"
                        } else if code.starts_with('8') || code.starts_with('4') || code.starts_with("92") {
                            "bj"
                        } else {
                            "sz"
                        };
                        let market = match prefix {
                            "sh" => "沪",
                            "sz" => "深",
                            _ => "北",
                        };
                        let symbol = format!("{prefix}{code}");
                        if !out.iter().any(|x: &StockSearchResult| x.symbol == symbol) {
                            out.push(StockSearchResult {
                                symbol,
                                code: code.to_string(),
                                name: name.to_string(),
                                market: market.to_string(),
                            });
                        }
                        if out.len() >= 8 {
                            break;
                        }
                    }
                    if !out.is_empty() {
                        return Ok(out);
                    }
                }
            }
        }
    }

    Ok(fallback_search_a_shares(q))
}

pub fn format_alert_condition(condition: &str, threshold: f64) -> String {
    match condition {
        "price_gte" => format!("现价 ≥ {threshold:.2}"),
        "price_lte" => format!("现价 ≤ {threshold:.2}"),
        "change_pct_gte" => format!("今日涨幅 ≥ +{:.2}%", threshold.abs()),
        "change_pct_lte" => format!("今日跌幅 ≥ -{:.2}%", threshold.abs()),
        _ => format!("{condition} {threshold:.2}"),
    }
}

pub fn should_trigger_alert(alert: &PriceAlert, quote: &StockQuote, now_utc: DateTime<Utc>) -> bool {
    if !alert.enabled || quote.price <= 0.0 || quote.prev_close <= 0.0 {
        return false;
    }

    let condition_met = match alert.condition.as_str() {
        "price_gte" => quote.price >= alert.threshold,
        "price_lte" => quote.price <= alert.threshold,
        "change_pct_gte" => quote.change_pct >= alert.threshold.abs(),
        "change_pct_lte" => quote.change_pct <= -alert.threshold.abs(),
        _ => false,
    };
    if !condition_met {
        return false;
    }

    if let Some(last_str) = &alert.last_triggered_at {
        if let Ok(last_dt) = DateTime::parse_from_rfc3339(last_str) {
            let last_utc = last_dt.with_timezone(&Utc);
            match alert.repeat_mode.as_str() {
                "once" => return false,
                "daily" => {
                    let bj = beijing_offset();
                    if last_utc.with_timezone(&bj).date_naive()
                        == now_utc.with_timezone(&bj).date_naive()
                    {
                        return false;
                    }
                }
                "cooldown" => {
                    let wait_mins = alert.cooldown_minutes.max(1) as i64;
                    if now_utc.signed_duration_since(last_utc).num_seconds() < wait_mins * 60 {
                        return false;
                    }
                }
                _ => return false,
            }
        }
    }

    true
}

fn record_session_tick(
    rt: &mut MarketRuntimeState,
    quote: &StockQuote,
    now_utc: DateTime<Utc>,
) {
    if quote.price <= 0.0 || !quote.price.is_finite() {
        return;
    }
    let bj = now_utc.with_timezone(&beijing_offset());
    let trade_date = bj.format("%Y-%m-%d").to_string();
    let time_str = bj.format("%H:%M").to_string();
    let entry = rt
        .session_ticks
        .entry(quote.symbol.clone())
        .or_insert_with(|| (trade_date.clone(), Vec::new()));
    if entry.0 != trade_date {
        entry.0 = trade_date;
        entry.1.clear();
    }
    if let Some(last) = entry.1.last_mut() {
        if last.time == time_str {
            last.price = quote.price;
            return;
        }
    }
    entry.1.push(IntradayPoint {
        time: time_str,
        price: quote.price,
        avg_price: None,
        volume: None,
    });
    if entry.1.len() > 241 {
        let excess = entry.1.len() - 241;
        entry.1.drain(0..excess);
    }
}

fn format_hhmm(raw: &str) -> Option<String> {
    let digits = raw.trim();
    if digits.len() == 4 && digits.bytes().all(|b| b.is_ascii_digit()) {
        Some(format!("{}:{}", &digits[0..2], &digits[2..4]))
    } else if digits.len() == 5 && digits.as_bytes()[2] == b':' {
        Some(digits.to_string())
    } else {
        None
    }
}

fn format_yyyymmdd(raw: &str) -> String {
    let t = raw.trim();
    if t.len() == 8 && t.bytes().all(|b| b.is_ascii_digit()) {
        format!("{}-{}-{}", &t[0..4], &t[4..6], &t[6..8])
    } else {
        t.to_string()
    }
}

fn valid_avg_price(candidate: f64, ref_price: f64) -> Option<f64> {
    if !candidate.is_finite() || candidate <= 0.0 || !ref_price.is_finite() || ref_price <= 0.0 {
        return None;
    }
    let ratio = candidate / ref_price;
    if (0.5..=2.0).contains(&ratio) {
        Some((candidate * 1000.0).round() / 1000.0)
    } else {
        None
    }
}

fn is_index_symbol(symbol: &str) -> bool {
    let lower = symbol.to_ascii_lowercase();
    lower.starts_with("sh000") || lower.starts_with("sz399")
}

/// Pure parser for Tencent (`web.ifzq.gtimg.cn/appstock/app/minute/query?code=...`) JSON.
pub fn parse_tencent_intraday(
    body: &str,
    symbol: &str,
    fallback_prev_close: f64,
    now_iso: &str,
) -> Option<StockIntraday> {
    let sym = symbol.trim().to_ascii_lowercase();
    let root: Value = serde_json::from_str(body).ok()?;
    let node = root.get("data")?.get(&sym)?;
    let data_obj = node.get("data")?;
    let rows = data_obj.get("data")?.as_array()?;
    let trade_date = data_obj
        .get("date")
        .and_then(|v| v.as_str())
        .map(format_yyyymmdd)
        .unwrap_or_default();

    let qt_prev_close = node
        .get("qt")
        .and_then(|v| v.get(&sym))
        .and_then(|v| v.as_array())
        .and_then(|arr| arr.get(4))
        .and_then(|v| v.as_str())
        .map(parse_f64_or_zero)
        .unwrap_or(0.0);

    let index_flag = is_index_symbol(&sym);
    let mut points: Vec<IntradayPoint> = Vec::with_capacity(rows.len());
    let mut prev_committed_cum_vol: Option<f64> = None;
    let mut cur_cum_vol: Option<f64> = None;
    for row in rows {
        let Some(line) = row.as_str() else {
            continue;
        };
        let parts: Vec<&str> = line.split_whitespace().collect();
        if parts.len() < 2 {
            continue;
        }
        let Some(time) = format_hhmm(parts[0]) else {
            continue;
        };
        let price = parse_f64_or_zero(parts[1]);
        if price <= 0.0 || !price.is_finite() {
            continue;
        }
        let raw_cum_vol = if parts.len() >= 3 {
            let v = parse_f64_or_zero(parts[2]);
            if v.is_finite() && v >= 0.0 {
                Some(v)
            } else {
                None
            }
        } else {
            None
        };
        let avg_price = if !index_flag && parts.len() >= 4 {
            let cum_vol = parse_f64_or_zero(parts[2]);
            let cum_amt = parse_f64_or_zero(parts[3]);
            if cum_vol > 0.0 && cum_amt > 0.0 {
                // Tencent reports shares or lots depending on security type; accept only realistic ratio.
                valid_avg_price(cum_amt / (cum_vol * 100.0), price)
                    .or_else(|| valid_avg_price(cum_amt / cum_vol, price))
            } else {
                None
            }
        } else {
            None
        };

        if let Some(last) = points.last_mut() {
            if last.time == time {
                let minute_vol =
                    raw_cum_vol.map(|cv| (cv - prev_committed_cum_vol.unwrap_or(0.0)).max(0.0));
                last.price = price;
                last.avg_price = avg_price;
                last.volume = minute_vol;
                if raw_cum_vol.is_some() {
                    cur_cum_vol = raw_cum_vol;
                }
                continue;
            }
        }
        if let Some(prev_cv) = cur_cum_vol {
            prev_committed_cum_vol = Some(prev_cv);
        }
        let minute_vol =
            raw_cum_vol.map(|cv| (cv - prev_committed_cum_vol.unwrap_or(0.0)).max(0.0));
        if raw_cum_vol.is_some() {
            cur_cum_vol = raw_cum_vol;
        }
        points.push(IntradayPoint {
            time,
            price,
            avg_price,
            volume: minute_vol,
        });
    }

    if points.is_empty() {
        return None;
    }

    let prev_close = if fallback_prev_close.is_finite() && fallback_prev_close > 0.0 {
        fallback_prev_close
    } else if qt_prev_close.is_finite() && qt_prev_close > 0.0 {
        qt_prev_close
    } else {
        points[0].price
    };

    Some(StockIntraday {
        symbol: sym,
        prev_close,
        trade_date,
        points,
        source: "tencent".into(),
        fetched_at: now_iso.to_string(),
    })
}

/// Pure parser for Eastmoney (`push2his.eastmoney.com/api/qt/stock/trends2/get`) JSON.
pub fn parse_eastmoney_intraday(
    body: &str,
    symbol: &str,
    fallback_prev_close: f64,
    now_iso: &str,
) -> Option<StockIntraday> {
    let sym = symbol.trim().to_ascii_lowercase();
    let root: Value = serde_json::from_str(body).ok()?;
    let data = root.get("data")?;
    let trends = data.get("trends")?.as_array()?;
    let em_prev_close = data.get("preClose").map(json_f64).unwrap_or(0.0);
    let index_flag = is_index_symbol(&sym);

    let mut trade_date = String::new();
    let mut points: Vec<IntradayPoint> = Vec::with_capacity(trends.len());
    for row in trends {
        let Some(line) = row.as_str() else {
            continue;
        };
        let parts: Vec<&str> = line.split(',').collect();
        if parts.len() < 3 {
            continue;
        }
        let dt = parts[0].trim();
        let (date_part, time_part) = dt.split_once(' ').unwrap_or(("", dt));
        if trade_date.is_empty() && !date_part.is_empty() {
            trade_date = date_part.to_string();
        }
        let Some(time) = format_hhmm(time_part) else {
            continue;
        };
        let close_p = parse_f64_or_zero(parts[2]);
        let price = if close_p > 0.0 {
            close_p
        } else {
            parse_f64_or_zero(parts[1])
        };
        if price <= 0.0 || !price.is_finite() {
            continue;
        }
        let volume = if parts.len() >= 6 {
            let v = parse_f64_or_zero(parts[5]);
            if v.is_finite() && v >= 0.0 {
                Some(v)
            } else {
                None
            }
        } else {
            None
        };
        let avg_price = if !index_flag && parts.len() >= 8 {
            valid_avg_price(parse_f64_or_zero(parts[7]), price)
        } else {
            None
        };
        if let Some(last) = points.last_mut() {
            if last.time == time {
                last.price = price;
                last.avg_price = avg_price;
                last.volume = volume;
                continue;
            }
        }
        points.push(IntradayPoint {
            time,
            price,
            avg_price,
            volume,
        });
    }

    if points.is_empty() {
        return None;
    }

    let prev_close = if fallback_prev_close.is_finite() && fallback_prev_close > 0.0 {
        fallback_prev_close
    } else if em_prev_close.is_finite() && em_prev_close > 0.0 {
        em_prev_close
    } else {
        points[0].price
    };

    Some(StockIntraday {
        symbol: sym,
        prev_close,
        trade_date,
        points,
        source: "eastmoney".into(),
        fetched_at: now_iso.to_string(),
    })
}

async fn fetch_intraday_remote(
    client: &reqwest::Client,
    symbol: &str,
    fallback_prev_close: f64,
) -> Option<StockIntraday> {
    let now_iso = Utc::now().to_rfc3339();
    // 1. Tencent minute query
    let tencent_url = format!("https://web.ifzq.gtimg.cn/appstock/app/minute/query?code={symbol}");
    if let Ok(resp) = client
        .get(&tencent_url)
        .header("Referer", "https://gu.qq.com/")
        .send()
        .await
    {
        if resp.status().is_success() {
            if let Ok(body) = resp.text().await {
                if let Some(parsed) =
                    parse_tencent_intraday(&body, symbol, fallback_prev_close, &now_iso)
                {
                    return Some(parsed);
                }
            }
        }
    }

    // 2. Eastmoney trends2 fallback
    if let Some(secid) = to_eastmoney_secid(symbol) {
        let em_url = format!(
            "https://push2his.eastmoney.com/api/qt/stock/trends2/get?fields1=f1,f2,f3,f4,f5,f6,f7,f8,f9,f10,f11,f12,f13&fields2=f51,f52,f53,f54,f55,f56,f57,f58&ndays=1&iscr=0&secid={secid}"
        );
        if let Ok(resp) = client
            .get(&em_url)
            .header("Referer", "https://quote.eastmoney.com/")
            .send()
            .await
        {
            if resp.status().is_success() {
                if let Ok(body) = resp.text().await {
                    if let Some(parsed) =
                        parse_eastmoney_intraday(&body, symbol, fallback_prev_close, &now_iso)
                    {
                        return Some(parsed);
                    }
                }
            }
        }
    }
    None
}

fn intraday_cache_ttl() -> Duration {
    if is_a_share_trading_time() {
        Duration::from_secs(45)
    } else {
        Duration::from_secs(600)
    }
}

pub async fn fetch_stock_intraday(
    app: &AppHandle,
    symbol: &str,
    force: bool,
) -> Result<StockIntraday, String> {
    let normalized = normalize_a_share_symbol(symbol)?;
    let (client, runtime, cached, fresh, fallback_prev_close, fallback_session) = {
        let state = app.state::<AppState>();
        let rt = state.market_runtime.lock().map_err(|e| e.to_string())?;
        let ttl = intraday_cache_ttl();
        let is_fresh = !force
            && rt
                .intraday_fetched_at
                .get(&normalized)
                .map(|t| t.elapsed() < ttl)
                .unwrap_or(false)
            && rt.intraday.contains_key(&normalized);
        let prev = rt
            .quotes
            .get(&normalized)
            .map(|q| q.prev_close)
            .unwrap_or(0.0);
        let ticks = rt.session_ticks.get(&normalized).cloned();
        (
            state.http_client.clone(),
            Arc::clone(&state.market_runtime),
            rt.intraday.get(&normalized).cloned(),
            is_fresh,
            prev,
            ticks,
        )
    };

    if fresh {
        if let Some(hit) = cached {
            return Ok(hit);
        }
    }

    if let Some(remote) = fetch_intraday_remote(&client, &normalized, fallback_prev_close).await {
        if let Ok(mut rt) = runtime.lock() {
            rt.intraday.insert(normalized.clone(), remote.clone());
            rt.intraday_fetched_at
                .insert(normalized.clone(), Instant::now());
        }
        return Ok(remote);
    }

    if let Some((trade_date, pts)) = fallback_session {
        if pts.len() >= 2 {
            let prev = if fallback_prev_close > 0.0 {
                fallback_prev_close
            } else {
                pts[0].price
            };
            return Ok(StockIntraday {
                symbol: normalized,
                prev_close: prev,
                trade_date,
                points: pts,
                source: "session".into(),
                fetched_at: Utc::now().to_rfc3339(),
            });
        }
    }

    if let Some(stale) = cached {
        return Ok(stale);
    }

    Ok(StockIntraday {
        symbol: normalized,
        prev_close: fallback_prev_close.max(0.0),
        trade_date: String::new(),
        points: Vec::new(),
        source: "empty".into(),
        fetched_at: Utc::now().to_rfc3339(),
    })
}

pub async fn fetch_market_intraday_batch(
    app: &AppHandle,
    symbols: Vec<String>,
) -> Result<HashMap<String, StockIntraday>, String> {
    let mut unique = Vec::new();
    let mut seen = HashSet::new();
    for s in symbols {
        if let Ok(norm) = normalize_a_share_symbol(&s) {
            if seen.insert(norm.clone()) {
                unique.push(norm);
                if unique.len() >= 20 {
                    break;
                }
            }
        }
    }

    let mut out = HashMap::new();
    let mut to_fetch = Vec::new();
    {
        let state = app.state::<AppState>();
        let rt = state.market_runtime.lock().map_err(|e| e.to_string())?;
        let ttl = intraday_cache_ttl();
        for sym in &unique {
            let fresh = rt
                .intraday_fetched_at
                .get(sym)
                .map(|t| t.elapsed() < ttl)
                .unwrap_or(false);
            if fresh {
                if let Some(hit) = rt.intraday.get(sym) {
                    out.insert(sym.clone(), hit.clone());
                    continue;
                }
            }
            if to_fetch.len() < 12 {
                to_fetch.push(sym.clone());
            } else if let Some(stale) = rt.intraday.get(sym) {
                out.insert(sym.clone(), stale.clone());
            }
        }
    }

    for sym in to_fetch {
        if let Ok(series) = fetch_stock_intraday(app, &sym, false).await {
            if !series.points.is_empty() {
                out.insert(sym, series);
            }
        }
    }
    Ok(out)
}

pub fn build_market_snapshot(app: &AppHandle) -> Result<MarketSnapshot, String> {
    let state = app.state::<AppState>();
    let (watchlist, alerts, alert_logs, config) = {
        let guard = state.storage.lock().map_err(|e| e.to_string())?;
        (
            guard.list_watchlist()?,
            guard.list_price_alerts()?,
            guard.list_price_alert_logs(40)?,
            guard.load_config().market,
        )
    };
    let (quotes, active_source, last_refresh_at, last_error, source_health) = {
        let rt = state.market_runtime.lock().map_err(|e| e.to_string())?;
        let mut q_list = Vec::new();
        for item in &watchlist {
            if let Some(q) = rt.quotes.get(&item.symbol) {
                q_list.push(q.clone());
            }
        }
        (
            q_list,
            rt.active_source.clone(),
            rt.last_refresh_at.clone(),
            rt.last_error.clone(),
            rt.ordered_health(),
        )
    };
    Ok(MarketSnapshot {
        watchlist,
        quotes,
        alerts,
        alert_logs,
        config,
        active_source,
        last_refresh_at,
        last_error,
        is_trading_time: is_a_share_trading_time(),
        source_health,
    })
}

pub async fn refresh_market_now(app: &AppHandle) -> Result<MarketSnapshot, String> {
    let state = app.state::<AppState>();
    // Serialize overlapping refreshes (background timer + manual click + add-stock auto-refresh).
    // Once queued inside the critical section, alert checks read the latest last_triggered_at so a
    // single price breach never triggers duplicate notifications or duplicate note entries.
    let _refresh_permit = state.market_refresh_lock.lock().await;
    let (symbols, client, runtime) = {
        let guard = state.storage.lock().map_err(|e| e.to_string())?;
        let mut seen = HashSet::new();
        let mut syms: Vec<String> = Vec::new();
        // Poll visible watchlist stocks AND any hidden/alert-only stock that still has an enabled alert.
        if let Ok(list) = guard.list_watchlist() {
            for w in list {
                if !w.hidden && seen.insert(w.symbol.clone()) {
                    syms.push(w.symbol);
                }
            }
        }
        if let Ok(alerts) = guard.list_price_alerts() {
            for a in alerts {
                if a.enabled && seen.insert(a.symbol.clone()) {
                    syms.push(a.symbol);
                }
            }
        }
        (
            syms,
            state.http_client.clone(),
            Arc::clone(&state.market_runtime),
        )
    };

    if symbols.is_empty() {
        return build_market_snapshot(app);
    }

    match fetch_quotes_with_failover(&client, &symbols, &runtime).await {
        Ok((quotes, used_source)) => {
            let now_iso = Utc::now().to_rfc3339();
            let now_utc = Utc::now();
            let in_trading_window = is_a_share_trading_time_at(now_utc);
            {
                if let Ok(mut rt) = runtime.lock() {
                    let active_set: HashSet<&str> = symbols.iter().map(|s| s.as_str()).collect();
                    rt.quotes.retain(|sym, _| active_set.contains(sym.as_str()));
                    for q in &quotes {
                        rt.quotes.insert(q.symbol.clone(), q.clone());
                        if in_trading_window {
                            record_session_tick(&mut rt, q, now_utc);
                        }
                    }
                    rt.active_source = Some(used_source);
                    rt.last_refresh_at = Some(now_iso.clone());
                    rt.last_error = (quotes.len() < symbols.len()).then(||
                        format!("{} 只股票暂无报价，已尝试全部行情源", symbols.len() - quotes.len()));
                }
            }

            let mut fired_logs: Vec<PriceAlertLog> = Vec::new();
            let mut note_created = false;
            {
                let quote_map: HashMap<&str, &StockQuote> =
                    quotes.iter().map(|q| (q.symbol.as_str(), q)).collect();
                if let Ok(mut guard) = state.storage.lock() {
                    for q in &quotes {
                        guard.update_watch_stock_name(&q.symbol, &q.name);
                    }
                    if let Ok(alerts) = guard.list_price_alerts() {
                        for alert in alerts {
                            let Some(quote) = quote_map.get(alert.symbol.as_str()) else {
                                continue;
                            };
                            if !should_trigger_alert(&alert, quote, now_utc) {
                                continue;
                            }
                            let disable_after = alert.repeat_mode == "once";
                            let _ = guard.mark_alert_triggered(
                                &alert.id,
                                quote.price,
                                &now_iso,
                                disable_after,
                            );
                            if let Ok(log) = guard.insert_price_alert_log(
                                &alert,
                                quote.price,
                                quote.change_pct,
                                &now_iso,
                            ) {
                                fired_logs.push(log);
                            }
                            if alert.write_to_note {
                                let cond_label = format_alert_condition(&alert.condition, alert.threshold);
                                let memo = if alert.note.is_empty() {
                                    String::new()
                                } else {
                                    format!("（{}）", alert.note)
                                };
                                let summary = format!(
                                    "触发 {cond_label}，现价 {price:.2}（{pct:+.2}%）{memo}",
                                    price = quote.price,
                                    pct = quote.change_pct
                                );
                                if guard
                                    .append_market_alert_to_daily_note(
                                        &alert.symbol,
                                        &quote.name,
                                        &summary,
                                    )
                                    .is_ok()
                                {
                                    note_created = true;
                                }
                            }
                        }
                    }
                }
            }

            for log in &fired_logs {
                let cond_label = format_alert_condition(&log.condition, log.threshold);
                let memo_line = if log.note.is_empty() {
                    String::new()
                } else {
                    format!(" · {}", log.note)
                };
                let body = format!(
                    "{} ({}) 现价 {:.2} ({:+.2}%)，达到 {}{}",
                    log.stock_name,
                    log.symbol.to_ascii_uppercase(),
                    log.triggered_price,
                    log.triggered_change_pct,
                    cond_label,
                    memo_line
                );
                let _ = app
                    .notification()
                    .builder()
                    .title("自命不凡 · 价格提醒")
                    .body(&body)
                    .show();
                let _ = app.emit("bq://market-alert-fired", log);
            }
            if note_created {
                let _ = app.emit("bq://notes-changed", ());
            }

            let snap = build_market_snapshot(app)?;
            let _ = app.emit("bq://market-updated", &snap);
            Ok(snap)
        }
        Err(err) => {
            if let Ok(mut rt) = runtime.lock() {
                rt.quotes.clear();
                rt.active_source = None;
                rt.last_refresh_at = None;
                rt.last_error = Some(err.clone());
            }
            let snap = build_market_snapshot(app)?;
            let _ = app.emit("bq://market-updated", &snap);
            Err(err)
        }
    }
}

/// Spawns the lightweight background A-share quote monitor.
/// Sleeps with zero network traffic when idle (no visible stocks and no enabled alerts,
/// manual mode, off-hours, or hub hidden with no active alerts).
pub fn spawn_market_monitor(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let mut last_tick = Instant::now() - Duration::from_secs(600);
        loop {
            tokio::time::sleep(Duration::from_secs(1)).await;

            let hub_visible = app
                .get_webview_window("hub")
                .and_then(|w| w.is_visible().ok())
                .unwrap_or(false);

            let (interval_secs, trading_only, has_visible_stocks, has_enabled_alerts) = {
                let state = app.state::<AppState>();
                let Ok(guard) = state.storage.lock() else {
                    continue;
                };
                let cfg = guard.load_config().market;
                let has_visible_stocks = guard
                    .list_watchlist()
                    .map(|v| v.iter().any(|w| !w.hidden))
                    .unwrap_or(false);
                let has_enabled_alerts = guard
                    .list_price_alerts()
                    .map(|v| v.iter().any(|a| a.enabled))
                    .unwrap_or(false);
                (
                    cfg.refresh_interval_secs,
                    cfg.trading_hours_only,
                    has_visible_stocks,
                    has_enabled_alerts,
                )
            };

            if (!has_visible_stocks && !has_enabled_alerts) || interval_secs == 0 {
                continue;
            }
            if trading_only && !is_a_share_trading_time() {
                continue;
            }
            if !hub_visible && !has_enabled_alerts {
                continue;
            }
            if last_tick.elapsed() < Duration::from_secs(interval_secs.max(5)) {
                continue;
            }

            last_tick = Instant::now();
            let _ = refresh_market_now(&app).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    #[test]
    fn normalize_a_share_symbols() {
        assert_eq!(normalize_a_share_symbol("600519").unwrap(), "sh600519");
        assert_eq!(normalize_a_share_symbol("510300").unwrap(), "sh510300");
        assert_eq!(normalize_a_share_symbol("000858").unwrap(), "sz000858");
        assert_eq!(normalize_a_share_symbol("300750").unwrap(), "sz300750");
        assert_eq!(normalize_a_share_symbol("830799").unwrap(), "bj830799");
        assert_eq!(normalize_a_share_symbol("920001").unwrap(), "bj920001");
        assert_eq!(normalize_a_share_symbol("SH600519").unwrap(), "sh600519");
        assert_eq!(normalize_a_share_symbol("600519.ss").unwrap(), "sh600519");
        assert_eq!(normalize_a_share_symbol("000001.SZ").unwrap(), "sz000001");
        assert!(normalize_a_share_symbol("AAPL").is_err());
        assert!(normalize_a_share_symbol("12345").is_err());
    }

    #[test]
    fn trading_hours_beijing_time() {
        // Monday 2026-12-28 09:30 BJT == 01:30 UTC
        let morning = Utc.with_ymd_and_hms(2026, 12, 28, 1, 30, 0).unwrap();
        assert!(is_a_share_trading_time_at(morning));

        // Monday 12:00 BJT == 04:00 UTC (lunch break)
        let lunch = Utc.with_ymd_and_hms(2026, 12, 28, 4, 0, 0).unwrap();
        assert!(!is_a_share_trading_time_at(lunch));

        // Monday 14:30 BJT == 06:30 UTC
        let afternoon = Utc.with_ymd_and_hms(2026, 12, 28, 6, 30, 0).unwrap();
        assert!(is_a_share_trading_time_at(afternoon));

        // Monday 16:00 BJT == 08:00 UTC (after close)
        let closed = Utc.with_ymd_and_hms(2026, 12, 28, 8, 0, 0).unwrap();
        assert!(!is_a_share_trading_time_at(closed));

        // Saturday 10:00 BJT == 02:00 UTC
        let weekend = Utc.with_ymd_and_hms(2026, 12, 26, 2, 0, 0).unwrap();
        assert!(!is_a_share_trading_time_at(weekend));
    }

    #[test]
    fn fallback_retries_only_unresolved_symbols() {
        let mut missing = vec!["sh600519".to_string(),"sz000002".to_string()];
        let mut accepted = HashMap::new();
        let row = |symbol:&str,price:f64,source:&str| StockQuote {
            symbol:symbol.into(),name:"测试".into(),price,prev_close:9.,open:10.,high:10.,low:9.,
            change:1.,change_pct:11.,volume:100.,turnover:30.,turnover_rate:None,volume_ratio:None,
            updated_at:"now".into(),source:source.into()
        };
        merge_quotes(&mut missing,&mut accepted,vec![row("sh600519",10.,"tencent"),
            row("sz000002",0.,"tencent"),row("sz000001",1.,"tencent")]);
        assert_eq!(missing,vec!["sz000002"]);
        merge_quotes(&mut missing,&mut accepted,vec![row("sz000002",11.,"sina"),row("sh600519",8.,"sina")]);
        assert!(missing.is_empty());
        assert_eq!(accepted.len(),2);
        assert_eq!(accepted["sh600519"].price,10.);
        assert_eq!(accepted["sz000002"].source,"sina");
    }

    #[test]
    fn parse_tencent_and_zero_price_guard() {
        let mut f = vec!["0"; 52];
        f[1] = "贵州茅台";
        f[2] = "600519";
        f[3] = "1528.50";
        f[4] = "1510.00";
        f[5] = "1512.00";
        f[31] = "18.50";
        f[32] = "1.23";
        f[33] = "1535.00";
        f[34] = "1508.00";
        f[36] = "23456";
        f[37] = "356789";
        f[38] = "1.85";
        f[49] = "1.32";
        let line1 = format!("v_sh600519=\"{}\";", f.join("~"));

        // Suspended stock with 0.00 current price
        let mut s = vec!["0"; 40];
        s[1] = "停牌股";
        s[3] = "0.00";
        s[4] = "12.34";
        s[31] = "-12.34";
        s[32] = "-100.00";
        let line2 = format!("v_sz000002=\"{}\";", s.join("~"));

        let parsed = parse_tencent_quotes(&format!("{line1}\n{line2}"), "2026-12-28T06:00:00Z");
        assert_eq!(parsed.len(), 2);
        assert_eq!(parsed[0].symbol, "sh600519");
        assert_eq!(parsed[0].name, "贵州茅台");
        assert!((parsed[0].price - 1528.50).abs() < 1e-6);
        assert!((parsed[0].change_pct - 1.23).abs() < 1e-6);
        assert_eq!(parsed[0].turnover_rate, Some(1.85));
        assert_eq!(parsed[0].volume_ratio, Some(1.32));
        assert_eq!(parsed[1].price, 12.34);
        assert_eq!(parsed[1].change_pct, 0.0);
        assert_eq!(parsed[1].turnover_rate, None);
    }

    #[test]
    fn parse_sina_quotes_sample() {
        let body = r#"var hq_str_sz300750="宁德时代,260.00,258.00,264.50,266.00,259.00,264.40,264.50,12345600,3250000000.00";"#;
        let parsed = parse_sina_quotes(body, "2026-12-28T06:00:00Z");
        assert_eq!(parsed.len(), 1);
        assert_eq!(parsed[0].symbol, "sz300750");
        assert_eq!(parsed[0].name, "宁德时代");
        assert!((parsed[0].price - 264.50).abs() < 1e-6);
        assert!((parsed[0].change - 6.50).abs() < 1e-6);
        assert!((parsed[0].volume - 123456.0).abs() < 1e-6);
        assert!((parsed[0].turnover - 325000.0).abs() < 1e-6);
    }

    #[test]
    fn parse_eastmoney_quotes_with_dashes() {
        let body = r#"{
            "data": {
                "diff": [
                    {"f12":"000001","f13":1,"f14":"上证指数","f2":3380.12,"f3":0.45,"f4":15.10,"f5":120000,"f6":5000000000,"f8":"-","f10":"-","f15":3390.0,"f16":3360.0,"f17":3370.0,"f18":3365.02},
                    {"f12":"000001","f13":0,"f14":"平安银行","f2":11.65,"f3":1.30,"f4":0.15,"f5":850000,"f6":990000000,"f8":2.45,"f10":1.68,"f15":11.70,"f16":11.48,"f17":11.52,"f18":11.50},
                    {"f12":"600519","f13":1,"f14":"贵州茅台","f2":"-","f3":"-","f4":"-","f5":"-","f6":"-","f15":"-","f16":"-","f17":"-","f18":1500.0}
                ]
            }
        }"#;
        let req = vec![
            "sh000001".to_string(),
            "sz000001".to_string(),
            "sh600519".to_string(),
        ];
        let parsed = parse_eastmoney_quotes(body, &req, "2026-12-28T06:00:00Z");
        assert_eq!(parsed.len(), 3);
        assert_eq!(parsed[0].symbol, "sh000001");
        assert_eq!(parsed[0].name, "上证指数");
        assert!((parsed[0].price - 3380.12).abs() < 1e-6);
        assert_eq!(parsed[0].turnover_rate, None);
        assert_eq!(parsed[0].volume_ratio, None);
        assert_eq!(parsed[1].symbol, "sz000001");
        assert_eq!(parsed[1].name, "平安银行");
        assert!((parsed[1].price - 11.65).abs() < 1e-6);
        assert_eq!(parsed[1].turnover_rate, Some(2.45));
        assert_eq!(parsed[1].volume_ratio, Some(1.68));
        assert_eq!(parsed[2].symbol, "sh600519");
        assert_eq!(parsed[2].price, 1500.0);
        assert_eq!(parsed[2].change_pct, 0.0);
    }

    #[test]
    fn alert_trigger_conditions_and_repeat_modes() {
        let q = StockQuote {
            symbol: "sh600519".into(),
            name: "贵州茅台".into(),
            price: 1550.0,
            prev_close: 1500.0,
            open: 1505.0,
            high: 1555.0,
            low: 1500.0,
            change: 50.0,
            change_pct: 3.33,
            volume: 1000.0,
            turnover: 10000.0,
            turnover_rate: None,
            volume_ratio: None,
            updated_at: "2026-12-28T06:00:00Z".into(),
            source: "tencent".into(),
        };
        let now = Utc.with_ymd_and_hms(2026, 12, 28, 6, 0, 0).unwrap();
        let base = |cond: &str, thr: f64, mode: &str, last: Option<String>| PriceAlert {
            id: "a1".into(),
            symbol: "sh600519".into(),
            stock_name: "贵州茅台".into(),
            condition: cond.into(),
            threshold: thr,
            repeat_mode: mode.into(),
            cooldown_minutes: 30,
            note: String::new(),
            write_to_note: false,
            enabled: true,
            last_triggered_at: last,
            last_triggered_price: None,
            created_at: "2026-12-28T01:00:00Z".into(),
        };

        assert!(should_trigger_alert(&base("price_gte", 1550.0, "once", None), &q, now));
        assert!(!should_trigger_alert(&base("price_gte", 1551.0, "once", None), &q, now));
        assert!(should_trigger_alert(&base("price_lte", 1550.0, "once", None), &q, now));
        assert!(should_trigger_alert(&base("change_pct_gte", 3.0, "once", None), &q, now));
        assert!(!should_trigger_alert(&base("change_pct_lte", 3.0, "once", None), &q, now));

        // once blocks repeat if already triggered
        assert!(!should_trigger_alert(
            &base("price_gte", 1500.0, "once", Some("2026-12-27T06:00:00Z".into())),
            &q,
            now
        ));
        // daily blocks same Beijing date, allows next Beijing day
        assert!(!should_trigger_alert(
            &base("price_gte", 1500.0, "daily", Some("2026-12-28T01:30:00Z".into())),
            &q,
            now
        ));
        assert!(should_trigger_alert(
            &base("price_gte", 1500.0, "daily", Some("2026-12-27T15:00:00Z".into())),
            &q,
            now
        ));
        // cooldown 30 mins
        assert!(!should_trigger_alert(
            &base("price_gte", 1500.0, "cooldown", Some("2026-12-28T05:45:00Z".into())),
            &q,
            now
        ));
        assert!(should_trigger_alert(
            &base("price_gte", 1500.0, "cooldown", Some("2026-12-28T05:29:00Z".into())),
            &q,
            now
        ));
    }

    #[test]
    fn parse_tencent_intraday_formats_and_avg_guard() {
        // Individual stock (lots * 100 -> shares)
        let stock_json = r#"{
            "code": 0,
            "data": {
                "sh600519": {
                    "data": {
                        "date": "20261230",
                        "data": [
                            "0930 1518.00 100 15180000.00",
                            "0931 1522.00 200 30400000.00",
                            "0931 1524.00 250 38010000.00",
                            "0932 1526.00 310 47166000.00"
                        ]
                    },
                    "qt": {
                        "sh600519": ["1", "贵州茅台", "600519", "1526.00", "1515.00"]
                    }
                }
            }
        }"#;
        let parsed = parse_tencent_intraday(stock_json, "sh600519", 0.0, "2026-12-30T06:00:00Z").unwrap();
        assert_eq!(parsed.trade_date, "2026-12-30");
        assert_eq!(parsed.prev_close, 1515.0);
        assert_eq!(parsed.source, "tencent");
        assert_eq!(parsed.points.len(), 3); // deduplicated 09:31
        assert_eq!(parsed.points[0].time, "09:30");
        assert_eq!(parsed.points[0].avg_price, Some(1518.0));
        assert_eq!(parsed.points[0].volume, Some(100.0));
        assert_eq!(parsed.points[1].price, 1524.0);
        assert_eq!(parsed.points[1].avg_price, Some(1520.4));
        assert_eq!(parsed.points[1].volume, Some(150.0)); // 250 - 100 without double counting
        assert_eq!(parsed.points[2].time, "09:32");
        assert_eq!(parsed.points[2].volume, Some(60.0)); // 310 - 250

        // Index returns None for avg_price even when cum_vol/amt present, while keeping volume
        let idx_json = r#"{
            "code": 0,
            "data": {
                "sh000001": {
                    "data": {
                        "date": "20261230",
                        "data": ["0930 3380.00 10000 500000000.00"]
                    },
                    "qt": {
                        "sh000001": ["1", "上证指数", "000001", "3380.00", "3365.00"]
                    }
                }
            }
        }"#;
        let idx_parsed = parse_tencent_intraday(idx_json, "sh000001", 3369.18, "2026-12-30T06:00:00Z").unwrap();
        assert_eq!(idx_parsed.prev_close, 3369.18);
        assert_eq!(idx_parsed.points[0].avg_price, None);
        assert_eq!(idx_parsed.points[0].volume, Some(10000.0));
    }

    #[test]
    fn parse_eastmoney_intraday_sample() {
        let em_json = r#"{
            "data": {
                "preClose": 268.3,
                "trends": [
                    "2026-12-30 09:30,267.00,267.50,268.00,266.80,1200,32000000.0,267.25",
                    "2026-12-30 13:00,266.00,264.15,266.20,263.80,5000,132500000.0,265.10"
                ]
            }
        }"#;
        let parsed = parse_eastmoney_intraday(em_json, "sz300750", 0.0, "2026-12-30T06:00:00Z").unwrap();
        assert_eq!(parsed.trade_date, "2026-12-30");
        assert_eq!(parsed.prev_close, 268.3);
        assert_eq!(parsed.source, "eastmoney");
        assert_eq!(parsed.points.len(), 2);
        assert_eq!(parsed.points[0].time, "09:30");
        assert_eq!(parsed.points[0].price, 267.5);
        assert_eq!(parsed.points[0].avg_price, Some(267.25));
        assert_eq!(parsed.points[0].volume, Some(1200.0));
        assert_eq!(parsed.points[1].time, "13:00");
        assert_eq!(parsed.points[1].price, 264.15);
        assert_eq!(parsed.points[1].volume, Some(5000.0));
    }
}
