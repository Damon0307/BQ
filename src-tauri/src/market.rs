use std::time::Duration;
use tauri::Emitter;

// Drive the Hub from a native clock even when Windows throttles hidden JS timers.
pub fn start_clock(app: tauri::AppHandle) {
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_secs(5));
        let _ = app.emit_to("hub", "bq://market-tick", ());
    });
}


fn valid_symbol(s: &str) -> bool {
    s.len() == 8 && ["sh", "sz", "bj"].iter().any(|prefix| s.starts_with(*prefix))
        && s.as_bytes()[2..].iter().all(u8::is_ascii_digit)
}

#[tauri::command]
pub async fn market_quotes(symbols: Vec<String>, sina: bool) -> Result<String, String> {
    if symbols.is_empty() || symbols.len() > 33 || !symbols.iter().all(|s| valid_symbol(s)) {
        return Err("股票代码无效".into());
    }
    static CLIENT: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    if CLIENT.get().is_none() {
        let client = reqwest::Client::builder()
        .timeout(Duration::from_millis(2100))
        .redirect(reqwest::redirect::Policy::none())
        .build().map_err(|_| "无法初始化行情连接")?;
        let _ = CLIENT.set(client);
    }
    let client = CLIENT.get().ok_or("连接不可用")?;
    let codes = symbols.join(",");
    let request = if sina {
        client.get(format!("https://hq.sinajs.cn/list={codes}"))
            .header("Referer", "https://finance.sina.com.cn/")
    } else {
        client.get(format!("https://qt.gtimg.cn/q={codes}"))
    };
    request.header("Cache-Control", "no-cache")
        .send().await.and_then(|r| r.error_for_status())
        .map_err(|_| "行情服务不可用")?
        .text_with_charset("gbk").await.map_err(|_| "行情读取失败".into())
}

#[cfg(test)]
mod tests {
    use super::valid_symbol;
    #[test]
    fn restrict_query() {
        assert!(valid_symbol("sz000001"));
        assert!(!valid_symbol("sh00000&"));
        assert!(!valid_symbol("沪00000"));
        assert!(!valid_symbol("sh600000,sz000001"));
    }
}
