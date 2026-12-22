//! Owned Shipshak macOS capture ABI.
use std::ffi::{c_int,c_void};
unsafe extern "C" {
 fn shipshak_free(pointer:*mut c_void);
 fn shipshak_macos_capture(frame:*mut Capture)->c_int;
 fn shipshak_macos_capture_hotkey_start(callback:extern "C" fn())->c_int;
 fn shipshak_macos_capture_hotkey_stop();
 fn shipshak_regions(length:*mut usize)->*mut u8;
 fn shipshak_macos_window(window:u32,x:c_int,y:c_int,width:u32,height:u32,length:*mut usize)->*mut u8;
}
pub fn start_capture_hotkey(callback:extern "C" fn())->Result<(),String>{let result=unsafe{shipshak_macos_capture_hotkey_start(callback)};if result==0{Ok(())}else{Err(format!("Command-9 is unavailable (macOS status {result})"))}}
pub fn stop_capture_hotkey(){unsafe{shipshak_macos_capture_hotkey_stop()};}
pub fn regions()->Result<serde_json::Value,String>{let mut length=0;let pointer=unsafe{shipshak_regions(&mut length)};if pointer.is_null(){return Err("Cannot read desktop regions".into())}let allocation=Allocation(pointer);if length==0||length>2097152{return Err("Invalid desktop regions size".into())}serde_json::from_slice(unsafe{std::slice::from_raw_parts(allocation.0,length)}).map_err(|_|"Invalid desktop regions".into())}
struct Allocation(*mut u8);
impl Drop for Allocation {
    fn drop(&mut self) { unsafe { shipshak_free(self.0.cast()) }; }
}

#[repr(C)]
#[derive(Default)]
pub struct Capture {
    pub x: c_int, pub y: c_int, pub width: u32, pub height: u32,
    pixels: *mut u8, length: usize,
}
pub fn capture() -> Result<(Capture, Vec<u8>), String> {
    let mut frame = Capture::default();
    match unsafe { shipshak_macos_capture(&mut frame) } {
        1 => {},
        -2 => return Err("Allow Shipshak in System Preferences > Security & Privacy > Screen Recording, then restart Shipshak and retry".into()),
        -3 => return Err("Desktop capture exceeds the 32 megapixel limit".into()),
        _ => return Err("Cannot capture the macOS desktop".into()),
    }
    if frame.pixels.is_null() { return Err("Desktop pixels unavailable".into()); }
    let allocation = Allocation(frame.pixels);
    let expected = u64::from(frame.width) * u64::from(frame.height) * 4;
    if expected == 0 || expected > 128_000_000 || expected != frame.length as u64 {
        return Err("Invalid desktop frame dimensions".into());
    }
    let pixels = unsafe { std::slice::from_raw_parts(allocation.0, frame.length) }.to_vec();
    frame.pixels = std::ptr::null_mut();
    Ok((frame, pixels))
}

/// RGBA pixels of one window without the windows in front of it.
pub fn window_pixels(window: u32, x: i32, y: i32, w: i32, h: i32) -> Result<Vec<u8>, String> {
    if w < 1 || h < 1 || i64::from(w) * i64::from(h) > 32_000_000 {
        return Err("Invalid window size".into());
    }
    let mut length = 0;
    let pointer = unsafe { shipshak_macos_window(window, x, y, w as u32, h as u32, &mut length) };
    if pointer.is_null() { return Err("Window does not provide its content".into()); }
    let allocation = Allocation(pointer);
    if length != w as usize * h as usize * 4 { return Err("Invalid window pixels".into()); }
    let mut pixels = unsafe { std::slice::from_raw_parts(allocation.0, length) }.to_vec();
    // Premultiplied BGRA to straight RGBA; rounded corners stay transparent.
    for pixel in pixels.chunks_exact_mut(4) {
        pixel.swap(0, 2);
        let alpha = u32::from(pixel[3]);
        if alpha != 0 && alpha != 255 {
            for channel in &mut pixel[..3] { *channel = (u32::from(*channel) * 255 / alpha).min(255) as u8; }
        }
    }
    Ok(pixels)
}
