use std::time::Duration;

fn valid_symbol(s: &str) -> bool {
    s.len() == 8 && ["sh", "sz", "bj"].iter().any(|prefix| s.starts_with(*prefix))
        && s.as_bytes()[2..].iter().all(u8::is_ascii_digit)
}

#[tauri::command]
pub async fn market_quotes(symbols: Vec<String>) -> Result<String, String> {
    if symbols.is_empty() || symbols.len() > 33 || !symbols.iter().all(|s| valid_symbol(s)) {
        return Err("股票代码无效".into());
    }
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(8))
        .redirect(reqwest::redirect::Policy::none())
        .build().map_err(|_| "无法初始化行情连接")?;
    client.get(format!("https://qt.gtimg.cn/q={}", symbols.join(",")))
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
