use crate::models::ScreenCaptureResult;
use crate::win32::capture_virtual_screen;
use image::ImageReader;
use std::io::Cursor;

#[derive(Default)]
pub struct PendingCapture {
    pub raw_png: Option<Vec<u8>>,
    pub meta: Option<ScreenCaptureResult>,
}

impl PendingCapture {
    pub fn capture_now(&mut self) -> Result<ScreenCaptureResult, String> {
        let (png_bytes, meta) = capture_virtual_screen()?;
        self.raw_png = Some(png_bytes);
        self.meta = Some(meta.clone());
        Ok(meta)
    }

    pub fn crop_region(&self, x: u32, y: u32, w: u32, h: u32) -> Result<Vec<u8>, String> {
        let png = self.raw_png.as_ref().ok_or("当前没有待裁剪的截屏缓存")?;
        if w < 4 || h < 4 {
            return Err("选区过小，请重新框选".into());
        }
        let img = ImageReader::new(Cursor::new(png))
            .with_guessed_format()
            .map_err(|e| e.to_string())?
            .decode()
            .map_err(|e| format!("截屏解码失败: {e}"))?;

        if img.width() == 0 || img.height() == 0 {
            return Err("截屏图像尺寸为空".into());
        }

        let clamped_x = x.min(img.width().saturating_sub(1));
        let clamped_y = y.min(img.height().saturating_sub(1));
        let clamped_w = w.min(img.width().saturating_sub(clamped_x)).max(1);
        let clamped_h = h.min(img.height().saturating_sub(clamped_y)).max(1);

        let cropped = img.crop_imm(clamped_x, clamped_y, clamped_w, clamped_h);
        let mut out = Vec::new();
        cropped
            .write_to(&mut Cursor::new(&mut out), image::ImageFormat::Png)
            .map_err(|e| format!("裁剪图片编码失败: {e}"))?;
        Ok(out)
    }

    pub fn clear(&mut self) {
        self.raw_png = None;
        self.meta = None;
    }
}
