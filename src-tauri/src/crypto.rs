use aes_gcm::{
    aead::{Aead, KeyInit},
    Aes256Gcm, Nonce,
};
use argon2::Argon2;
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use rand::RngCore;

const HEADER: &str = "<!-- BQ-ENCRYPTED-V1 -->";
const FOOTER: &str = "<!-- /BQ-ENCRYPTED-V1 -->";

pub fn is_encrypted_block(content: &str) -> bool {
    let trimmed = content.trim();
    trimmed.starts_with(HEADER) && trimmed.ends_with(FOOTER)
}

fn derive_key(password: &str, salt: &[u8]) -> Result<[u8; 32], String> {
    let mut key = [0u8; 32];
    Argon2::default()
        .hash_password_into(password.as_bytes(), salt, &mut key)
        .map_err(|e| format!("Key derivation failed: {e}"))?;
    Ok(key)
}

pub fn encrypt_content(plaintext: &str, password: &str) -> Result<String, String> {
    if password.is_empty() {
        return Err("密码不能为空".to_string());
    }
    let mut salt = [0u8; 16];
    let mut nonce_bytes = [0u8; 12];
    rand::thread_rng().fill_bytes(&mut salt);
    rand::thread_rng().fill_bytes(&mut nonce_bytes);

    let key = derive_key(password, &salt)?;
    let cipher = Aes256Gcm::new_from_slice(&key).map_err(|e| format!("Cipher init error: {e}"))?;
    let ciphertext = cipher
        .encrypt(Nonce::from_slice(&nonce_bytes), plaintext.as_bytes())
        .map_err(|e| format!("Encryption failed: {e}"))?;

    Ok(format!(
        "{HEADER}\nsalt:{}\nnonce:{}\ncipher:{}\n{FOOTER}",
        B64.encode(salt),
        B64.encode(nonce_bytes),
        B64.encode(ciphertext)
    ))
}

pub fn decrypt_content(armored: &str, password: &str) -> Result<String, String> {
    if !is_encrypted_block(armored) {
        return Ok(armored.to_string());
    }
    let mut salt_b64 = None;
    let mut nonce_b64 = None;
    let mut cipher_b64 = None;

    for line in armored.lines().map(str::trim) {
        if let Some(v) = line.strip_prefix("salt:") {
            salt_b64 = Some(v);
        } else if let Some(v) = line.strip_prefix("nonce:") {
            nonce_b64 = Some(v);
        } else if let Some(v) = line.strip_prefix("cipher:") {
            cipher_b64 = Some(v);
        }
    }

    let salt = B64
        .decode(salt_b64.ok_or("加密数据缺少 salt")?)
        .map_err(|_| "无效的 salt 编码")?;
    let nonce_bytes = B64
        .decode(nonce_b64.ok_or("加密数据缺少 nonce")?)
        .map_err(|_| "无效的 nonce 编码")?;
    let ciphertext = B64
        .decode(cipher_b64.ok_or("加密数据缺少密文")?)
        .map_err(|_| "无效的密文编码")?;

    if nonce_bytes.len() != 12 {
        return Err("无效的加密随机数长度".to_string());
    }

    let key = derive_key(password, &salt)?;
    let cipher = Aes256Gcm::new_from_slice(&key).map_err(|e| format!("Cipher init error: {e}"))?;
    let plaintext = cipher
        .decrypt(Nonce::from_slice(&nonce_bytes), ciphertext.as_ref())
        .map_err(|_| "密码错误或密文已损坏".to_string())?;

    String::from_utf8(plaintext).map_err(|_| "解密结果不是有效 UTF-8 文本".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrip_encrypt_decrypt() {
        let secret = "水墨丹青密码备忘：server=10.0.0.1\n- [ ] 修改密钥";
        let encrypted = encrypt_content(secret, "my-secret-pass").unwrap();
        assert!(is_encrypted_block(&encrypted));
        assert!(!encrypted.contains("10.0.0.1"));

        let decrypted = decrypt_content(&encrypted, "my-secret-pass").unwrap();
        assert_eq!(decrypted, secret);

        assert!(decrypt_content(&encrypted, "wrong-pass").is_err());
    }
}
