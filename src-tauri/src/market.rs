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

#[tauri::command]
pub async fn market_popup(app: tauri::AppHandle, window: tauri::WebviewWindow, body: String) -> Result<(), String> {
    use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};
    if window.label() != "hub" || body.is_empty() || body.len() > 8192 {
        return Err("提醒内容无效".into());
    }
    let state = app.state::<crate::windows::AppState>();
    if *state.boss_active.lock().map_err(|e|e.to_string())? { return Ok(()); }
    let monitor = window.current_monitor().ok().flatten()
        .or_else(|| app.primary_monitor().ok().flatten()).ok_or("无法获取屏幕位置")?;
    let scale = monitor.scale_factor();
    let x = (monitor.position().x as f64 + monitor.size().width as f64) / scale - 380.;
    let y = (monitor.position().y as f64 + monitor.size().height as f64) / scale - 220.;
    let encoded = body.bytes().map(|b| format!("%{b:02X}")).collect::<String>();
    let url = WebviewUrl::App(format!("index.html#market-alert?text={encoded}").into());
    let label = format!("market-alert-{}",uuid::Uuid::new_v4());
    let popup = WebviewWindowBuilder::new(&app, &label, url)
        .title("BQ 到价提醒").inner_size(356.,132.).position(x,y)
        .focused(false).decorations(false).resizable(false)
        .always_on_top(true).skip_taskbar(true).build().map_err(|e|e.to_string())?;
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(12));
        let _ = popup.destroy();
    });
    Ok(())
}
