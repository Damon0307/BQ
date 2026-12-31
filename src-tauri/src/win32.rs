use crate::models::ScreenCaptureResult;
use tauri::WebviewWindow;

/// Toggles mouse click-through so a note can act as a translucent desktop sticker.
pub fn set_click_through(window: &WebviewWindow, enabled: bool) -> Result<(), String> {
    window
        .set_ignore_cursor_events(enabled)
        .map_err(|e| format!("Failed to toggle click-through: {e}"))?;

    #[cfg(target_os = "windows")]
    {
        if let Ok(hwnd) = window.hwnd() {
            use windows::Win32::Foundation::HWND;
            use windows::Win32::UI::WindowsAndMessaging::{
                GetWindowLongW, SetWindowLongW, GWL_EXSTYLE, WS_EX_LAYERED, WS_EX_TRANSPARENT,
            };
            unsafe {
                let raw_hwnd = HWND(hwnd.0 as *mut std::ffi::c_void);
                let ex_style = GetWindowLongW(raw_hwnd, GWL_EXSTYLE);
                let new_style = if enabled {
                    ex_style | (WS_EX_LAYERED.0 as i32) | (WS_EX_TRANSPARENT.0 as i32)
                } else {
                    ex_style & !(WS_EX_TRANSPARENT.0 as i32)
                };
                SetWindowLongW(raw_hwnd, GWL_EXSTYLE, new_style);
            }
        }
    }

    Ok(())
}

/// Applies native Windows 11 rounded corners and subtle DWM styling when available.
#[cfg(target_os = "windows")]
pub fn apply_windows_window_polish(window: &WebviewWindow) {
    if let Ok(hwnd) = window.hwnd() {
        use windows::Win32::Foundation::HWND;
        use windows::Win32::Graphics::Dwm::{
            DwmSetWindowAttribute, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND,
        };
        unsafe {
            let raw_hwnd = HWND(hwnd.0 as *mut std::ffi::c_void);
            let pref = DWMWCP_ROUND;
            let _ = DwmSetWindowAttribute(
                raw_hwnd,
                DWMWA_WINDOW_CORNER_PREFERENCE,
                &pref as *const _ as *const std::ffi::c_void,
                std::mem::size_of_val(&pref) as u32,
            );
        }
    }
}

#[cfg(not(target_os = "windows"))]
pub fn apply_windows_window_polish(_window: &WebviewWindow) {}

/// Captures the full Windows virtual desktop via native GDI BitBlt (zero extra capture crates).
#[cfg(target_os = "windows")]
pub fn capture_virtual_screen() -> Result<(Vec<u8>, ScreenCaptureResult), String> {
    use base64::{engine::general_purpose::STANDARD as B64, Engine};
    use image::{ImageBuffer, Rgba};
    use std::io::Cursor;
    use windows::Win32::Foundation::HWND;
    use windows::Win32::Graphics::Gdi::{
        BitBlt, CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC,
        GetDIBits, ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS,
        HGDIOBJ, SRCCOPY,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        GetSystemMetrics, SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN, SM_XVIRTUALSCREEN,
        SM_YVIRTUALSCREEN,
    };

    unsafe {
        let origin_x = GetSystemMetrics(SM_XVIRTUALSCREEN);
        let origin_y = GetSystemMetrics(SM_YVIRTUALSCREEN);
        let width = GetSystemMetrics(SM_CXVIRTUALSCREEN).max(1) as u32;
        let height = GetSystemMetrics(SM_CYVIRTUALSCREEN).max(1) as u32;

        let buf_len = (width as usize)
            .checked_mul(height as usize)
            .and_then(|v| v.checked_mul(4))
            .ok_or("截屏尺寸溢出")?;

        let hdc_screen = GetDC(HWND::default());
        if hdc_screen.0.is_null() {
            return Err("无法获取屏幕 DC".into());
        }
        let hdc_mem = CreateCompatibleDC(hdc_screen);
        if hdc_mem.0.is_null() {
            let _ = ReleaseDC(HWND::default(), hdc_screen);
            return Err("无法创建内存兼容 DC".into());
        }
        let hbm = CreateCompatibleBitmap(hdc_screen, width as i32, height as i32);
        if hbm.0.is_null() {
            let _ = DeleteDC(hdc_mem);
            let _ = ReleaseDC(HWND::default(), hdc_screen);
            return Err("无法创建兼容位图".into());
        }
        let old = SelectObject(hdc_mem, HGDIOBJ(hbm.0));

        let blt_ok = BitBlt(
            hdc_mem,
            0,
            0,
            width as i32,
            height as i32,
            hdc_screen,
            origin_x,
            origin_y,
            SRCCOPY,
        );

        let mut bmi = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: width as i32,
                biHeight: -(height as i32), // top-down DIB
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };

        let mut bgra = vec![0u8; buf_len];
        let copied = GetDIBits(
            hdc_mem,
            hbm,
            0,
            height,
            Some(bgra.as_mut_ptr() as *mut std::ffi::c_void),
            &mut bmi,
            DIB_RGB_COLORS,
        );

        SelectObject(hdc_mem, old);
        let _ = DeleteObject(HGDIOBJ(hbm.0));
        let _ = DeleteDC(hdc_mem);
        let _ = ReleaseDC(HWND::default(), hdc_screen);

        if blt_ok.is_err() || copied == 0 {
            return Err("Win32 BitBlt 截屏失败".into());
        }

        // Convert BGRA to RGBA
        for chunk in bgra.chunks_exact_mut(4) {
            chunk.swap(0, 2);
            chunk[3] = 255;
        }

        let img: ImageBuffer<Rgba<u8>, Vec<u8>> =
            ImageBuffer::from_raw(width, height, bgra).ok_or("图像缓冲创建失败")?;
        let mut png_bytes = Vec::new();
        img.write_to(&mut Cursor::new(&mut png_bytes), image::ImageFormat::Png)
            .map_err(|e| format!("PNG 编码失败: {e}"))?;

        let meta = ScreenCaptureResult {
            image_base64: format!("data:image/png;base64,{}", B64.encode(&png_bytes)),
            width,
            height,
            origin_x,
            origin_y,
        };
        Ok((png_bytes, meta))
    }
}

#[cfg(not(target_os = "windows"))]
pub fn capture_virtual_screen() -> Result<(Vec<u8>, ScreenCaptureResult), String> {
    use base64::{engine::general_purpose::STANDARD as B64, Engine};
    use image::{ImageBuffer, Rgba};
    use std::io::Cursor;

    // Provide a soft ink-wash canvas placeholder on non-Windows test hosts.
    let width = 1280u32;
    let height = 720u32;
    let img = ImageBuffer::from_fn(width, height, |x, y| {
        let r = (242u32.saturating_sub(y / 25)) as u8;
        let g = (237u32.saturating_sub(y / 28)) as u8;
        let b = (227u32.saturating_sub(x / 60)) as u8;
        Rgba([r, g, b, 255])
    });
    let mut png_bytes = Vec::new();
    img.write_to(&mut Cursor::new(&mut png_bytes), image::ImageFormat::Png)
        .map_err(|e| e.to_string())?;
    let meta = ScreenCaptureResult {
        image_base64: format!("data:image/png;base64,{}", B64.encode(&png_bytes)),
        width,
        height,
        origin_x: 0,
        origin_y: 0,
    };
    Ok((png_bytes, meta))
}

#[cfg(target_os = "windows")]
fn apply_execution_state(enabled: bool) {
    use windows::Win32::System::Power::{
        SetThreadExecutionState, ES_CONTINUOUS, ES_DISPLAY_REQUIRED, ES_SYSTEM_REQUIRED,
    };
    unsafe {
        if enabled {
            let _ = SetThreadExecutionState(
                ES_CONTINUOUS | ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED,
            );
        } else {
            let _ = SetThreadExecutionState(ES_CONTINUOUS);
        }
    }
}

#[cfg(not(target_os = "windows"))]
fn apply_execution_state(_enabled: bool) {}

/// Keeps Windows display and system awake on a dedicated OS thread so
/// `SetThreadExecutionState` is always set and cleared with matching thread affinity.
pub struct KeepAwakeController {
    tx: std::sync::mpsc::Sender<bool>,
    enabled: std::sync::Arc<std::sync::atomic::AtomicBool>,
}

impl KeepAwakeController {
    pub fn new(initial: bool) -> Self {
        let (tx, rx) = std::sync::mpsc::channel::<bool>();
        let enabled = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(initial));
        let _ = std::thread::Builder::new()
            .name("bq-keep-awake".into())
            .spawn(move || {
                let mut active = initial;
                if active {
                    apply_execution_state(true);
                }
                loop {
                    if active {
                        match rx.recv_timeout(std::time::Duration::from_secs(55)) {
                            Ok(next) => {
                                if next != active {
                                    active = next;
                                    apply_execution_state(active);
                                }
                            }
                            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                                apply_execution_state(true);
                            }
                            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                                apply_execution_state(false);
                                break;
                            }
                        }
                    } else {
                        match rx.recv() {
                            Ok(next) => {
                                if next != active {
                                    active = next;
                                    apply_execution_state(active);
                                }
                            }
                            Err(_) => {
                                apply_execution_state(false);
                                break;
                            }
                        }
                    }
                }
            });
        Self { tx, enabled }
    }

    pub fn set_enabled(&self, enabled: bool) {
        self.enabled
            .store(enabled, std::sync::atomic::Ordering::SeqCst);
        let _ = self.tx.send(enabled);
    }

    pub fn is_enabled(&self) -> bool {
        self.enabled.load(std::sync::atomic::Ordering::SeqCst)
    }
}

#[cfg(test)]
mod tests {
    use super::KeepAwakeController;

    #[test]
    fn keep_awake_controller_toggles_state() {
        let ctrl = KeepAwakeController::new(false);
        assert!(!ctrl.is_enabled());
        ctrl.set_enabled(true);
        assert!(ctrl.is_enabled());
        ctrl.set_enabled(false);
        assert!(!ctrl.is_enabled());
    }
}

