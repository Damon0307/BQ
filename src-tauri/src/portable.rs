use crate::models::CustomFontInfo;
use std::fs;
use std::path::{Path, PathBuf};

/// Manages the self-contained portable data layout alongside BQ.exe.
#[derive(Debug, Clone)]
pub struct PortablePaths {
    pub root: PathBuf,
    pub data_dir: PathBuf,
    pub notes_dir: PathBuf,
    pub trash_dir: PathBuf,
    pub drafts_dir: PathBuf,
    pub assets_dir: PathBuf,
    pub backups_dir: PathBuf,
    pub exports_dir: PathBuf,
    pub fonts_dir: PathBuf,
    pub db_path: PathBuf,
    pub config_path: PathBuf,
}

impl PortablePaths {
    /// Resolves `./data` next to the running executable for genuine zero-install portability.
    /// Falls back to an explicit base directory if provided (e.g. in tests).
    pub fn resolve(override_root: Option<PathBuf>) -> Result<Self, String> {
        let root = if let Some(dir) = override_root {
            dir
        } else {
            let exe_dir = std::env::current_exe()
                .ok()
                .and_then(|p| p.parent().map(|d| d.to_path_buf()))
                .unwrap_or_else(|| std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")));

            if is_dir_writable(&exe_dir) {
                exe_dir
            } else {
                // Fallback only if executable resides in a read-only location such as Program Files.
                std::env::var_os("LOCALAPPDATA")
                    .or_else(|| std::env::var_os("HOME"))
                    .map(|base| PathBuf::from(base).join("BQNotes"))
                    .unwrap_or(exe_dir)
            }
        };

        let data_dir = root.join("data");
        let notes_dir = data_dir.join("notes");
        let trash_dir = data_dir.join("trash");
        let drafts_dir = data_dir.join("drafts");
        let assets_dir = data_dir.join("assets");
        let backups_dir = data_dir.join("backups");
        let exports_dir = data_dir.join("exports");
        let fonts_dir = data_dir.join("fonts");
        let db_path = data_dir.join("bq.db");
        let config_path = data_dir.join("config.json");

        for dir in [
            &data_dir,
            &notes_dir,
            &trash_dir,
            &drafts_dir,
            &assets_dir,
            &backups_dir,
            &exports_dir,
            &fonts_dir,
        ] {
            fs::create_dir_all(dir)
                .map_err(|e| format!("Failed to create portable directory {}: {e}", dir.display()))?;
        }

        Ok(Self {
            root,
            data_dir,
            notes_dir,
            trash_dir,
            drafts_dir,
            assets_dir,
            backups_dir,
            exports_dir,
            fonts_dir,
            db_path,
            config_path,
        })
    }

    /// Scans `./data/fonts` for user-supplied `.ttf`, `.otf`, or `.woff2` fonts
    /// (for example LXGW WenKai for the Chinese Ink Wash skin).
    pub fn discover_custom_fonts(&self) -> Vec<CustomFontInfo> {
        let mut fonts = Vec::new();
        let Ok(entries) = fs::read_dir(&self.fonts_dir) else {
            return fonts;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            let ext = path
                .extension()
                .and_then(|e| e.to_str())
                .map(|s| s.to_lowercase())
                .unwrap_or_default();
            if matches!(ext.as_str(), "ttf" | "otf" | "woff2" | "woff") {
                if let Some(stem) = path.file_stem().and_then(|s| s.to_str()) {
                    fonts.push(CustomFontInfo {
                        family: stem.to_string(),
                        path: path.to_string_lossy().to_string(),
                    });
                }
            }
        }
        fonts.sort_by(|a, b| a.family.cmp(&b.family));
        fonts
    }
}

fn is_dir_writable(dir: &Path) -> bool {
    let probe = dir.join(".bq_write_probe");
    match fs::write(&probe, b"ok") {
        Ok(_) => {
            let _ = fs::remove_file(&probe);
            true
        }
        Err(_) => false,
    }
}

/// Optional Windows auto-start registration. Cleanly removes the registry value when disabled
/// so portable users leave zero traces if they opt out.
#[cfg(target_os = "windows")]
pub fn set_windows_autostart(enabled: bool) -> Result<(), String> {
    use windows::core::PCWSTR;
    use windows::Win32::System::Registry::{
        RegCloseKey, RegDeleteValueW, RegOpenKeyExW, RegSetValueExW, HKEY_CURRENT_USER,
        KEY_SET_VALUE, REG_SZ,
    };

    let subkey: Vec<u16> = "Software\\Microsoft\\Windows\\CurrentVersion\\Run\0"
        .encode_utf16()
        .collect();
    let value_name: Vec<u16> = "BQPortableNotes\0".encode_utf16().collect();

    unsafe {
        let mut hkey = windows::Win32::System::Registry::HKEY::default();
        let status = RegOpenKeyExW(
            HKEY_CURRENT_USER,
            PCWSTR(subkey.as_ptr()),
            0,
            KEY_SET_VALUE,
            &mut hkey,
        );
        if status.is_err() {
            return Err(format!("Unable to open Run registry key: {:?}", status));
        }

        // Run in a closure so `?` early returns never skip RegCloseKey (avoiding HKEY handle leaks).
        let result = (|| -> Result<(), String> {
            if enabled {
                let exe = std::env::current_exe()
                    .map_err(|e| e.to_string())?
                    .to_string_lossy()
                    .to_string();
                let quoted = format!("\"{exe}\" --minimized\0");
                let wide: Vec<u16> = quoted.encode_utf16().collect();
                let bytes = std::slice::from_raw_parts(wide.as_ptr() as *const u8, wide.len() * 2);
                let s = RegSetValueExW(hkey, PCWSTR(value_name.as_ptr()), 0, REG_SZ, Some(bytes));
                if s.is_err() {
                    Err(format!("Failed to set autostart registry value: {:?}", s))
                } else {
                    Ok(())
                }
            } else {
                let _ = RegDeleteValueW(hkey, PCWSTR(value_name.as_ptr()));
                Ok(())
            }
        })();

        let _ = RegCloseKey(hkey);
        result
    }
}

#[cfg(not(target_os = "windows"))]
pub fn set_windows_autostart(_enabled: bool) -> Result<(), String> {
    Ok(())
}
