use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::{
    atomic::{AtomicBool, AtomicU64, Ordering},
    Mutex,
};
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow};

#[derive(Clone, Serialize)]
pub struct FrameInfo {
    id: String,
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    colors: HashMap<String, String>,
    theme: String,
    preferences: Preferences,
    windows: Vec<WindowRegion>,
    monitors: Vec<MonitorRegion>,
    #[serde(rename="coordinateSpace")]
    coordinate_space: &'static str,
}
#[derive(Clone, Serialize, Deserialize)]
struct MonitorRegion {
    x: i32, y: i32, w: i32, h: i32,
}
#[derive(Clone, Serialize, Deserialize)]
struct WindowRegion {
    x: i32,
    y: i32,
    w: i32,
    h: i32,
    title: String,
    /// Native window handle or number; stays in the backend.
    #[serde(default, skip_serializing)]
    handle: i64,
}
#[derive(Clone, Deserialize, Serialize)]
pub struct Backdrop {
    fill: String,
    padding: f64,
    shadow: bool,
    round: bool,
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Preferences {
    version: u32,
    color: String,
    width: u32,
    tool: String,
    selection_mode: String,
    save_folder: String,
    save_format: String,
    use_default_name: bool,
    ask_save_folder: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    backdrop: Option<Backdrop>,
    backdrop_windows: bool,
    extra_tools: Vec<String>,
    theme: String,
    colors: HashMap<String, String>,
}
impl Default for Preferences {
    fn default() -> Self {
        Self {
            version: 1,
            color: "#FF4757".into(),
            width: 3,
            tool: "hand".into(),
            selection_mode: "area".into(),
            save_folder: String::new(),
            save_format: "png".into(),
            use_default_name: false,
            ask_save_folder: false,
            backdrop: None,
            backdrop_windows: false,
            extra_tools: Vec::new(),
            theme: "graphite".into(),
            colors: HashMap::new(),
        }
    }
}
struct Frame {
    info: FrameInfo,
    bgra: Option<Vec<u8>>,
    ready: bool,
    placed: bool,
}
#[derive(Default)]
pub struct Screenshots {
    frame: Mutex<Option<Frame>>,
    busy: AtomicBool,
    stopped: AtomicBool,
    closing: AtomicBool,
    colors: Mutex<(String, HashMap<String, String>)>,
    hotkey: AtomicBool,
    error: Mutex<String>,
    saving: Mutex<()>,
    standalone: AtomicBool,
    quitting: AtomicBool,
    status_write: Mutex<()>,
    host_ready: AtomicBool,
    window_generation: AtomicU64,
}
impl Screenshots {
    pub fn stop(&self) {
        self.stopped.store(true, Ordering::Release);
        #[cfg(target_os="macos")]
        crate::macos::stop_capture_hotkey();
        self.clear();
    }
    fn clear(&self) {
        *self.frame.lock().unwrap() = None;
        self.busy.store(false, Ordering::Release);
    }
}

#[cfg(windows)]
fn capture() -> Result<Frame, String> {
    use windows_sys::Win32::{Graphics::Gdi::*, UI::WindowsAndMessaging::*};
    unsafe {
        let x = GetSystemMetrics(SM_XVIRTUALSCREEN);
        let y = GetSystemMetrics(SM_YVIRTUALSCREEN);
        let width = GetSystemMetrics(SM_CXVIRTUALSCREEN);
        let height = GetSystemMetrics(SM_CYVIRTUALSCREEN);
        if width <= 0 || height <= 0 || width as u64 * height as u64 > 32_000_000 {
            return Err("Desktop capture exceeds the 32 megapixel limit".into());
        }
        let screen = GetDC(std::ptr::null_mut());
        if screen.is_null() {
            return Err("Cannot access the desktop".into());
        }
        let memory = CreateCompatibleDC(screen);
        let mut info: BITMAPINFO = std::mem::zeroed();
        info.bmiHeader.biSize = std::mem::size_of::<BITMAPINFOHEADER>() as u32;
        info.bmiHeader.biWidth = width;
        info.bmiHeader.biHeight = -height;
        info.bmiHeader.biPlanes = 1;
        info.bmiHeader.biBitCount = 32;
        info.bmiHeader.biCompression = BI_RGB;
        let mut bits = std::ptr::null_mut();
        let bitmap = CreateDIBSection(
            screen,
            &info,
            DIB_RGB_COLORS,
            &mut bits,
            std::ptr::null_mut(),
            0,
        );
        if memory.is_null() || bitmap.is_null() || bits.is_null() {
            if !bitmap.is_null() {
                DeleteObject(bitmap);
            }
            if !memory.is_null() {
                DeleteDC(memory);
            }
            ReleaseDC(std::ptr::null_mut(), screen);
            return Err("Cannot allocate capture surface".into());
        }
        let old = SelectObject(memory, bitmap);
        if old.is_null() || old as isize == -1 {
            DeleteObject(bitmap);
            DeleteDC(memory);
            ReleaseDC(std::ptr::null_mut(), screen);
            return Err("Cannot select capture surface".into());
        }
        let copied = BitBlt(
            memory,
            0,
            0,
            width,
            height,
            screen,
            x,
            y,
            SRCCOPY | CAPTUREBLT,
        );
        let flushed = GdiFlush();
        // Access DIB memory only after GDI finishes. Preserve BGRA until the pixel
        // request, so channel conversion cannot delay the selection overlay.
        let bgra = if copied != 0 && flushed != 0 {
            Some(
                std::slice::from_raw_parts(bits.cast::<u8>(), width as usize * height as usize * 4)
                    .to_vec(),
            )
        } else {
            None
        };
        SelectObject(memory, old);
        DeleteObject(bitmap);
        DeleteDC(memory);
        ReleaseDC(std::ptr::null_mut(), screen);
        let bgra = bgra.ok_or("Desktop capture failed")?;
        static NEXT: AtomicU64 = AtomicU64::new(1);
        Ok(Frame {
            info: FrameInfo {
                id: NEXT.fetch_add(1, Ordering::Relaxed).to_string(),
                x,
                y,
                width: width as u32,
                height: height as u32,
                colors: HashMap::new(),
                theme: "graphite".into(),
                preferences: Preferences::default(),
                windows: window_regions(x, y, width, height),
                monitors: monitor_regions(x, y),
                coordinate_space: "physical",
            },
            bgra: Some(bgra),
            ready: false,
            placed: false,
        })
    }
}
#[cfg(windows)]
fn monitor_regions(origin_x: i32, origin_y: i32) -> Vec<MonitorRegion> {
    use windows_sys::Win32::{Foundation::*, Graphics::Gdi::*};
    unsafe extern "system" fn collect(monitor: HMONITOR, _: HDC, _: *mut RECT, data: LPARAM) -> i32 {
        let result = &mut *(data as *mut Vec<MonitorRegion>);
        let mut info: MONITORINFO = std::mem::zeroed();
        info.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
        if GetMonitorInfoW(monitor, &mut info) != 0 {
            let r = info.rcWork;
            result.push(MonitorRegion { x: r.left, y: r.top, w: r.right - r.left, h: r.bottom - r.top });
        }
        1
    }
    let mut result: Vec<MonitorRegion> = Vec::new();
    unsafe { EnumDisplayMonitors(std::ptr::null_mut(), std::ptr::null(), Some(collect), &mut result as *mut _ as isize); }
    for region in &mut result { region.x -= origin_x; region.y -= origin_y; }
    result
}
#[cfg(target_os="macos")]
fn capture()->Result<Frame,String>{
 let (image,bgra)=crate::macos::capture()?;let regions=crate::macos::regions()?;
 let mut windows:Vec<WindowRegion>=serde_json::from_value(regions["windows"].clone()).map_err(|_|"Invalid window regions")?;
 for window in &mut windows{let right=window.x.saturating_add(window.w).saturating_sub(image.x).clamp(0,image.width as i32);let bottom=window.y.saturating_add(window.h).saturating_sub(image.y).clamp(0,image.height as i32);window.x=window.x.saturating_sub(image.x).clamp(0,image.width as i32);window.y=window.y.saturating_sub(image.y).clamp(0,image.height as i32);window.w=right-window.x;window.h=bottom-window.y;}
 windows.retain(|w|w.w>=2&&w.h>=2);
 let mut monitors:Vec<MonitorRegion>=serde_json::from_value(regions["monitors"].clone()).map_err(|_|"Invalid monitor regions")?;for monitor in &mut monitors{monitor.x-=image.x;monitor.y-=image.y;}
 static NEXT:AtomicU64=AtomicU64::new(1);
 Ok(Frame{info:FrameInfo{id:format!("mac-{}",NEXT.fetch_add(1,Ordering::Relaxed)),x:image.x,y:image.y,width:image.width,height:image.height,colors:HashMap::new(),theme:"graphite".into(),preferences:Preferences::default(),windows,monitors,coordinate_space:"logical"},bgra:Some(bgra),ready:false,placed:false})
}
#[cfg(not(any(windows,target_os="macos")))]
fn capture() -> Result<Frame, String> {
    Err("Desktop capture is available on Windows".into())
}

fn ensure_overlay(app: &AppHandle) -> Result<WebviewWindow, String> {
    if let Some(window) = app.get_webview_window("screenshot") {
        return Ok(window);
    }
    let state = app.state::<Screenshots>();
    if state.closing.load(Ordering::Acquire) || state.stopped.load(Ordering::Acquire) {
        return Err("Application is closing".into());
    }
    state.host_ready.store(false, Ordering::Release);
    let generation = state.window_generation.fetch_add(1, Ordering::AcqRel) + 1;
    let window = tauri::WebviewWindowBuilder::new(
        app,
        "screenshot",
        tauri::WebviewUrl::App("index.html?capture=warm".into()),
    )
    .title("Shipshak")
    .transparent(true)
    .background_color(tauri::utils::config::Color(0, 0, 0, 0))
    .decorations(false)
    .shadow(false)
    .resizable(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .visible(false)
    .build()
    .map_err(|e| e.to_string())?;
    let owner = app.clone();
    window.on_window_event(move |event| {
        if matches!(event, tauri::WindowEvent::Destroyed) {
            let state = owner.state::<Screenshots>();
            if state.window_generation.load(Ordering::Acquire) == generation {
                state.host_ready.store(false, Ordering::Release);
                state.clear();
            }
        }
    });
    Ok(window)
}

async fn begin(app: AppHandle, menu_delay: bool) -> Result<(), String> {
    let state = app.state::<Screenshots>();
    if state.stopped.load(Ordering::Acquire) || state.closing.load(Ordering::Acquire) {
        return Err("Application is closing".into());
    }
    if state.busy.swap(true, Ordering::AcqRel) {
        return Ok(());
    }
    let result = async {
        if menu_delay {
            // Only the menu path waits for its native popup to disappear.
            tokio::time::sleep(std::time::Duration::from_millis(160)).await;
        }
        let preferences = load_preferences(&app)?;
        let mut frame = tauri::async_runtime::spawn_blocking(capture)
            .await
            .map_err(|e| e.to_string())??;
        if state.stopped.load(Ordering::Acquire) || state.closing.load(Ordering::Acquire) {
            return Err("Application is closing".into());
        }
        frame.info.preferences = preferences.clone();
        let (mut theme, mut colors) = state.colors.lock().unwrap().clone();
        if colors.is_empty() {
            theme = preferences.theme;
            colors = preferences.colors;
        }
        frame.info.colors = colors;
        if !theme.is_empty() {
            frame.info.theme = theme;
        }
        let id = frame.info.id.clone();
        let initial_info = frame.info.clone();
        *state.frame.lock().unwrap() = Some(frame);
        let window = ensure_overlay(&app)?;
        if state.closing.load(Ordering::Acquire) || state.stopped.load(Ordering::Acquire) {
            let _ = window.destroy();
            return Err("Application is closing".into());
        }
        place_overlay(&window, &initial_info)?;
        if let Some(frame) = state.frame.lock().unwrap().as_mut() {
            if frame.info.id == id {
                frame.placed = true;
            }
        }
        if state.host_ready.load(Ordering::Acquire) {
            app.emit_to("screenshot", "capture-start", &initial_info)
                .map_err(|e| e.to_string())?;
        }
        let owner = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_secs(15)).await;
            let state = owner.state::<Screenshots>();
            let waiting = state
                .frame
                .lock()
                .unwrap()
                .as_ref()
                .is_some_and(|f| f.info.id == id && !f.ready);
            if waiting {
                let _ = close(&owner);
                report_capture_error(&owner, "Capture window did not become ready".into());
            }
        });
        Ok(())
    }
    .await;
    if result.is_err() {
        state.clear();
        if let Some(window) = app.get_webview_window("screenshot") {
            let _ = window.destroy();
        }
    }
    result
}
pub fn close(app: &AppHandle) -> Result<(), String> {
    let state = app.state::<Screenshots>();
    let id = state
        .frame
        .lock()
        .unwrap()
        .as_ref()
        .map(|frame| frame.info.id.clone());
    if let Some(window) = app.get_webview_window("screenshot") {
        if state.standalone.load(Ordering::Acquire) && !state.quitting.load(Ordering::Acquire) {
            window.hide().map_err(|e| e.to_string())?;
            if let Some(id) = id {
                app.emit_to("screenshot", "capture-reset", id)
                    .map_err(|e| e.to_string())?;
            }
        } else {
            window.destroy().map_err(|e| e.to_string())?;
        }
    }
    state.clear();
    Ok(())
}
fn check(window: &WebviewWindow) -> Result<(), String> {
    if window.label() != "screenshot" {
        return Err("Capture window required".into());
    }
    Ok(())
}
#[tauri::command]
pub async fn screenshot_begin(app: AppHandle, window: WebviewWindow) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Main window required".into());
    }
    begin(app, false).await
}
#[tauri::command]
pub fn screenshot_host_ready(
    window: WebviewWindow,
    state: State<'_, Screenshots>,
) -> Result<Option<FrameInfo>, String> {
    check(&window)?;
    state.host_ready.store(true, Ordering::Release);
    Ok(state
        .frame
        .lock()
        .unwrap()
        .as_ref()
        .filter(|frame| frame.placed && !frame.ready)
        .map(|frame| frame.info.clone()))
}
#[tauri::command]
pub fn screenshot_info(
    window: WebviewWindow,
    state: State<'_, Screenshots>,
    id: String,
) -> Result<FrameInfo, String> {
    check(&window)?;
    state
        .frame
        .lock()
        .unwrap()
        .as_ref()
        .filter(|f| f.info.id == id)
        .map(|f| f.info.clone())
        .ok_or("Capture expired".into())
}
#[tauri::command]
pub async fn screenshot_pixels(
    window: WebviewWindow,
    state: State<'_, Screenshots>,
    id: String,
) -> Result<tauri::ipc::Response, String> {
    check(&window)?;
    let mut bytes = state
        .frame
        .lock()
        .unwrap()
        .as_mut()
        .filter(|frame| frame.info.id == id)
        .and_then(|frame| frame.bgra.take())
        .ok_or("Capture expired")?;
    tauri::async_runtime::spawn_blocking(move || {
        for pixel in bytes.chunks_exact_mut(4) {
            pixel.swap(0, 2);
            pixel[3] = 255;
        }
        tauri::ipc::Response::new(bytes)
    })
    .await
    .map_err(|e| e.to_string())
}
/// RGBA pixels of one listed window, drawn without the windows in front of it.
#[tauri::command]
pub async fn screenshot_window_pixels(
    window: WebviewWindow,
    state: State<'_, Screenshots>,
    id: String,
    index: usize,
) -> Result<tauri::ipc::Response, String> {
    check(&window)?;
    let (region, x, y) = {
        let frame = state.frame.lock().unwrap();
        let info = &frame
            .as_ref()
            .filter(|f| f.info.id == id)
            .ok_or("Capture expired")?
            .info;
        (
            info.windows.get(index).cloned().ok_or("Unknown window")?,
            info.x,
            info.y,
        )
    };
    tauri::async_runtime::spawn_blocking(move || {
        window_pixels(region.handle, region.x + x, region.y + y, region.w, region.h)
            .map(tauri::ipc::Response::new)
    })
    .await
    .map_err(|e| e.to_string())?
}
/// The rectangle is in desktop coordinates and lies inside the window.
#[cfg(windows)]
fn window_pixels(handle: i64, x: i32, y: i32, w: i32, h: i32) -> Result<Vec<u8>, String> {
    use windows_sys::Win32::{
        Foundation::RECT, Graphics::Gdi::*, Storage::Xps::PrintWindow, UI::HiDpi::*,
        UI::WindowsAndMessaging::*,
    };
    const PW_RENDERFULLCONTENT: u32 = 2;
    let hwnd = handle as windows_sys::Win32::Foundation::HWND;
    unsafe {
        // PrintWindow waits for the target, so an unresponsive one is skipped.
        if IsWindow(hwnd) == 0 || IsIconic(hwnd) != 0 || IsHungAppWindow(hwnd) != 0 {
            return Err("Window is not available".into());
        }
        // Windows scaled by the system draw at another size than they appear.
        let (mut dpi_x, mut dpi_y) = (0, 0);
        let monitor = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
        if GetDpiForMonitor(monitor, MDT_EFFECTIVE_DPI, &mut dpi_x, &mut dpi_y) != 0
            || dpi_x != GetDpiForWindow(hwnd)
        {
            return Err("Window uses system scaling".into());
        }
        let mut rect: RECT = std::mem::zeroed();
        if GetWindowRect(hwnd, &mut rect) == 0 {
            return Err("Window bounds unavailable".into());
        }
        let (width, height) = (rect.right - rect.left, rect.bottom - rect.top);
        let (left, top) = (x - rect.left, y - rect.top);
        if w < 1 || h < 1 || left < 0 || top < 0 || left + w > width || top + h > height
            || width as i64 * height as i64 > 32_000_000
        {
            return Err("Window moved after the capture".into());
        }
        let screen = GetDC(std::ptr::null_mut());
        if screen.is_null() {
            return Err("Cannot access the desktop".into());
        }
        let memory = CreateCompatibleDC(screen);
        ReleaseDC(std::ptr::null_mut(), screen);
        if memory.is_null() {
            return Err("Cannot allocate window surface".into());
        }
        let mut info: BITMAPINFO = std::mem::zeroed();
        info.bmiHeader.biSize = std::mem::size_of::<BITMAPINFOHEADER>() as u32;
        info.bmiHeader.biWidth = width;
        info.bmiHeader.biHeight = -height;
        info.bmiHeader.biPlanes = 1;
        info.bmiHeader.biBitCount = 32;
        info.bmiHeader.biCompression = BI_RGB;
        let mut bits = std::ptr::null_mut();
        let bitmap = CreateDIBSection(memory, &info, DIB_RGB_COLORS, &mut bits, std::ptr::null_mut(), 0);
        if bitmap.is_null() || bits.is_null() {
            DeleteDC(memory);
            return Err("Cannot allocate window surface".into());
        }
        let old = SelectObject(memory, bitmap);
        let drawn = PrintWindow(hwnd, memory, PW_RENDERFULLCONTENT) != 0 && GdiFlush() != 0;
        let mut pixels = Vec::new();
        if drawn {
            let all = std::slice::from_raw_parts(bits.cast::<u8>(), width as usize * height as usize * 4);
            pixels.reserve_exact(w as usize * h as usize * 4);
            for row in top..top + h {
                let start = (row as usize * width as usize + left as usize) * 4;
                for pixel in all[start..start + w as usize * 4].chunks_exact(4) {
                    pixels.extend_from_slice(&[pixel[2], pixel[1], pixel[0], 255]);
                }
            }
        }
        SelectObject(memory, old);
        DeleteObject(bitmap);
        DeleteDC(memory);
        // Protected windows report success but draw a single flat color.
        if !drawn || pixels.chunks_exact(4).all(|pixel| pixel == &pixels[..4]) {
            return Err("Window does not provide its content".into());
        }
        Ok(pixels)
    }
}
#[cfg(target_os = "macos")]
fn window_pixels(handle: i64, x: i32, y: i32, w: i32, h: i32) -> Result<Vec<u8>, String> {
    crate::macos::window_pixels(handle as u32, x, y, w, h)
}
#[cfg(not(any(windows, target_os = "macos")))]
fn window_pixels(_: i64, _: i32, _: i32, _: i32, _: i32) -> Result<Vec<u8>, String> {
    Err("Window capture is unavailable".into())
}
#[tauri::command]
pub fn screenshot_place(
    window: WebviewWindow,
    state: State<'_, Screenshots>,
    id: String,
) -> Result<(), String> {
    check(&window)?;
    let info = state
        .frame
        .lock()
        .unwrap()
        .as_ref()
        .filter(|f| f.info.id == id)
        .map(|f| f.info.clone())
        .ok_or("Capture expired")?;
    place_overlay(&window, &info)
}
fn place_overlay(window: &WebviewWindow, info: &FrameInfo) -> Result<(), String> {
    #[cfg(target_os="macos")]
    {window.set_position(tauri::LogicalPosition::new(info.x,info.y)).map_err(|e|e.to_string())?;window.set_size(tauri::LogicalSize::new(info.width,info.height)).map_err(|e|e.to_string())?;return Ok(())}
    #[cfg(not(target_os="macos"))]
    {
    window
        .set_position(tauri::PhysicalPosition::new(info.x, info.y))
        .map_err(|e| e.to_string())?;
    window
        .set_size(tauri::PhysicalSize::new(info.width, info.height))
        .map_err(|e| e.to_string())?;
    let origin = window.inner_position().map_err(|e| e.to_string())?;
    let outer = window.outer_position().map_err(|e| e.to_string())?;
    window
        .set_position(tauri::PhysicalPosition::new(
            outer.x + info.x - origin.x,
            outer.y + info.y - origin.y,
        ))
        .map_err(|e| e.to_string())?;
    Ok(())

    }
}

#[tauri::command]
pub fn screenshot_ready(
    window: WebviewWindow,
    state: State<'_, Screenshots>,
    id: String,
) -> Result<(), String> {
    check(&window)?;
    if state
        .frame
        .lock()
        .unwrap()
        .as_ref()
        .is_none_or(|f| f.info.id != id)
    {
        return Err("Capture expired".into());
    }
    window.show().map_err(|e| e.to_string())?;
    window.set_focus().map_err(|e| e.to_string())?;
    if let Some(frame) = state.frame.lock().unwrap().as_mut() {
        frame.ready = true;
    }
    Ok(())
}
#[tauri::command]
pub fn screenshot_close(
    app: AppHandle,
    error: Option<String>,
    id: Option<String>,
) -> Result<(), String> {
    if let Some(id) = id {
        if app
            .state::<Screenshots>()
            .frame
            .lock()
            .unwrap()
            .as_ref()
            .is_none_or(|frame| frame.info.id != id)
        {
            return Ok(());
        }
    }
    if let Some(error) = error {
        report_capture_error(&app, error.chars().take(1000).collect());
    }
    close(&app)?;
    let state = app.state::<Screenshots>();
    if state.standalone.load(Ordering::Acquire) && state.quitting.load(Ordering::Acquire) {
        state.stop();
        app.exit(0);
    }
    Ok(())
}
#[tauri::command]
pub fn screenshot_prepare_close(state: State<'_, Screenshots>) {
    state.closing.store(true, Ordering::Release);
}
#[tauri::command]
pub fn screenshot_cancel_close(state: State<'_, Screenshots>) {
    state.closing.store(false, Ordering::Release);
}
#[tauri::command]
pub fn screenshot_appearance(
    window: WebviewWindow,
    state: State<'_, Screenshots>,
    theme: String,
    colors: HashMap<String, String>,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Main window required".into());
    }
    const KEYS: &[&str] = &[
        "--surface-root",
        "--surface-pane",
        "--surface-sidebar",
        "--surface-panel",
        "--surface-input",
        "--surface-menu",
        "--text-primary",
        "--text-secondary",
        "--text-muted",
        "--line",
        "--accent-color",
        "--surface-selected",
        "--overlay-color",
        "--overlay-opacity",
        "--disabled-opacity",
    ];
    if colors.len() > KEYS.len()
        || colors.iter().any(|(key, value)| {
            !KEYS.contains(&key.as_str()) || value.len() > 128 || value.contains([';', '{', '}'])
        })
    {
        return Err("Invalid capture appearance".into());
    }
    *state.colors.lock().unwrap() = (
        if theme == "light" {
            "light".into()
        } else {
            "graphite".into()
        },
        colors,
    );
    Ok(())
}
#[derive(Serialize)]
pub struct Status {
    hotkey: bool,
    error: String,
}
#[tauri::command]
pub fn screenshot_status(state: State<'_, Screenshots>) -> Status {
    Status {
        hotkey: state.hotkey.load(Ordering::Acquire),
        error: state.error.lock().unwrap().clone(),
    }
}

pub fn start_hotkey(app: AppHandle) {
    #[cfg(target_os = "macos")]
    {
        static HOTKEY_APP: std::sync::OnceLock<AppHandle> = std::sync::OnceLock::new();
        extern "C" fn capture_hotkey() {
            if let Some(app) = HOTKEY_APP.get() {
                request_capture(app, false);
            }
        }
        let _ = HOTKEY_APP.set(app.clone());
        let state = app.state::<Screenshots>();
        match crate::macos::start_capture_hotkey(capture_hotkey) {
            Ok(()) => state.hotkey.store(true, Ordering::Release),
            Err(error) => {
                state.hotkey.store(false, Ordering::Release);
                *state.error.lock().unwrap() = error;
            }
        }
        publish_status(&app, true);
    }

    #[cfg(windows)]
    std::thread::spawn(move || {
        use windows_sys::Win32::UI::{
            Input::KeyboardAndMouse::{
                RegisterHotKey, UnregisterHotKey, MOD_NOREPEAT, VK_SNAPSHOT,
            },
            WindowsAndMessaging::*,
        };
        unsafe {
            let registered = RegisterHotKey(
                std::ptr::null_mut(),
                0x501,
                MOD_NOREPEAT,
                VK_SNAPSHOT as u32,
            ) != 0;
            let state = app.state::<Screenshots>();
            state.hotkey.store(registered, Ordering::Release);
            if !registered {
                *state.error.lock().unwrap() = "Print Screen is unavailable. Use Capture screen in the tray menu; check Windows Snipping Tool's Print Screen setting or other capture apps.".into();
                if let Some(tray) = app.tray_by_id("shipshak") {
                    let _ = tray.set_tooltip(Some(
                        "Shipshak: Print Screen unavailable; right-click to capture",
                    ));
                }
            }
            publish_status(&app, true);
            while !state.stopped.load(Ordering::Acquire) {
                let mut message: MSG = std::mem::zeroed();
                while PeekMessageW(&mut message, std::ptr::null_mut(), 0, 0, PM_REMOVE) != 0 {
                    if message.message == WM_HOTKEY && message.wParam == 0x501 {
                        let owner = app.clone();
                        tauri::async_runtime::spawn(async move {
                            if let Err(error) = begin(owner.clone(), false).await {
                                report_capture_error(&owner, error);
                            }
                        });
                    }
                }
                // Wake immediately for a hotkey; otherwise only to observe shutdown.
                MsgWaitForMultipleObjects(0, std::ptr::null(), 0, 250, QS_ALLINPUT);
            }
            if registered {
                UnregisterHotKey(std::ptr::null_mut(), 0x501);
            }
        }
    });
}

#[cfg(windows)]
fn window_regions(x: i32, y: i32, width: i32, height: i32) -> Vec<WindowRegion> {
    use windows_sys::Win32::{Foundation::RECT, Graphics::Dwm::*, UI::WindowsAndMessaging::*};
    let mut result = Vec::new();
    let mut seen = std::collections::HashSet::new();
    unsafe {
        let mut window = GetTopWindow(std::ptr::null_mut());
        while !window.is_null() && seen.insert(window as usize) && seen.len() <= 512 {
            let current = window;
            window = GetWindow(window, GW_HWNDNEXT);
            if IsWindowVisible(current) == 0
                || IsIconic(current) != 0
                || current == GetShellWindow()
                || current == GetDesktopWindow()
            {
                continue;
            }
            let mut class = [0u16; 128];
            let count = GetClassNameW(current, class.as_mut_ptr(), class.len() as i32);
            if [
                "Progman",
                "WorkerW",
                "Shell_TrayWnd",
                "Shell_SecondaryTrayWnd",
            ]
            .contains(&String::from_utf16_lossy(&class[..count.max(0) as usize]).as_str())
            {
                continue;
            }
            let mut cloaked = 0u32;
            if DwmGetWindowAttribute(
                current,
                DWMWA_CLOAKED as u32,
                (&mut cloaked as *mut u32).cast(),
                4,
            ) >= 0
                && cloaked != 0
            {
                continue;
            }
            let mut rect: RECT = std::mem::zeroed();
            if DwmGetWindowAttribute(
                current,
                DWMWA_EXTENDED_FRAME_BOUNDS as u32,
                (&mut rect as *mut RECT).cast(),
                std::mem::size_of::<RECT>() as u32,
            ) < 0
                && GetWindowRect(current, &mut rect) == 0
            {
                continue;
            }
            let left = (rect.left - x).clamp(0, width);
            let top = (rect.top - y).clamp(0, height);
            let right = (rect.right - x).clamp(0, width);
            let bottom = (rect.bottom - y).clamp(0, height);
            if right - left < 2 || bottom - top < 2 {
                continue;
            }
            let mut title = [0u16; 256];
            let count = GetWindowTextW(current, title.as_mut_ptr(), title.len() as i32);
            result.push(WindowRegion {
                x: left,
                y: top,
                w: right - left,
                h: bottom - top,
                title: String::from_utf16_lossy(&title[..count.max(0) as usize]),
                handle: current as i64,
            });
        }
    }
    result
}

const COLOR_KEYS: &[&str] = &[
    "--surface-root",
    "--surface-pane",
    "--surface-sidebar",
    "--surface-panel",
    "--surface-input",
    "--surface-menu",
    "--text-primary",
    "--text-secondary",
    "--text-muted",
    "--line",
    "--accent-color",
    "--surface-selected",
    "--overlay-color",
    "--overlay-opacity",
    "--disabled-opacity",
];
fn validate_preferences(value: &Preferences) -> Result<(), String> {
    if !["png", "jpg"].contains(&value.save_format.as_str())
        || value.save_folder.len() > 4096
        || value.save_folder.chars().any(char::is_control)
        || (!value.save_folder.is_empty()
            && !std::path::Path::new(&value.save_folder).is_absolute())
        || value.version != 1
        || value.color.len() != 7
        || !value.color.starts_with('#')
        || !value.color[1..].bytes().all(|b| b.is_ascii_hexdigit())
        || ![2, 3, 5, 8].contains(&value.width)
        || !["hand", "pen", "line", "arrow", "rect"].contains(&value.tool.as_str())
        || value.backdrop.as_ref().is_some_and(|b| {
            !["lagoon", "dusk", "sky", "meadow", "berry", "sand", "light", "dark"]
                .contains(&b.fill.as_str())
                || !(0.0..=0.5).contains(&b.padding)
        })
        || value.extra_tools.len() > 3
        || value
            .extra_tools
            .iter()
            .any(|tool| !["text", "step", "blur"].contains(&tool.as_str()))
        || !["area", "window"].contains(&value.selection_mode.as_str())
        || !["light", "graphite"].contains(&value.theme.as_str())
        || value.colors.len() > COLOR_KEYS.len()
        || value.colors.iter().any(|(key, v)| {
            !COLOR_KEYS.contains(&key.as_str())
                || v.len() > 128
                || v.contains([';', '{', '}'])
                || v.to_lowercase().contains("url(")
        })
    {
        return Err("Invalid capture preferences; original preserved".into());
    }
    Ok(())
}

/// Turns copied text into a file name that Windows and macOS both accept.
fn capture_filename(text: &str) -> Result<String, String> {
    let mut name = String::new();
    let mut chars = text.trim().chars().peekable();
    while let Some(c) = chars.next() {
        let next = match c {
            // "Title: subtitle" reads better as "Title - subtitle".
            ':' if chars.peek().is_some_and(|c| c.is_whitespace()) => " -",
            ':' | '/' | '\\' | '|' => "-",
            '<' | '>' | '"' | '?' | '*' => continue,
            c if c.is_control() || c.is_whitespace() => " ",
            c => {
                name.push(c);
                continue;
            }
        };
        // Collapse runs, so "https://" does not leave "---".
        if !(next == " " && name.ends_with(' ')) && !(next == "-" && name.ends_with('-')) {
            name.push_str(if next == " -" && name.ends_with(' ') { "-" } else { next });
        }
    }
    let lower = name.to_ascii_lowercase();
    if let Some(extension) = [".png", ".jpg", ".jpeg"].iter().find(|e| lower.ends_with(**e)) {
        name.truncate(name.len() - extension.len());
    }
    let mut units = 0;
    let name: String = name
        .chars()
        .take_while(|c| {
            units += c.len_utf16();
            units <= 180
        })
        .collect();
    let name = name.trim_matches(|c: char| c.is_whitespace() || c == '-').trim_end_matches(['.', ' ']);
    if name.is_empty() {
        return Err("Copy a name as text first, or choose Date and time in the Save menu".into());
    }
    let stem = name.split('.').next().unwrap_or("").trim_end().to_ascii_uppercase();
    let reserved = ["CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$"].contains(&stem.as_str())
        || stem
            .strip_prefix("COM")
            .or_else(|| stem.strip_prefix("LPT"))
            .is_some_and(|n| ["1", "2", "3", "4", "5", "6", "7", "8", "9", "¹", "²", "³"].contains(&n));
    // Windows keeps these names for devices.
    Ok(if reserved { format!("_{name}") } else { name.to_owned() })
}

#[tauri::command]
pub async fn screenshot_save_image(
    app: AppHandle,
    window: WebviewWindow,
    id: String,
    png: Vec<u8>,
    format: String,
) -> Result<String, String> {
    use tauri_plugin_clipboard_manager::ClipboardExt;
    if window.label() != "screenshot" {
        return Err("Capture window required".into());
    }
    if !["png", "jpg"].contains(&format.as_str()) {
        return Err("Invalid capture format".into());
    }
    let preferences = load_preferences(&app)?;
    let name = if preferences.use_default_name {
        #[cfg(windows)]
        {
            let mut now: windows_sys::Win32::Foundation::SYSTEMTIME = unsafe { std::mem::zeroed() };
            unsafe { windows_sys::Win32::System::SystemInformation::GetLocalTime(&mut now); }
            format!("Shipshak-{:04}{:02}{:02}-{:02}{:02}{:02}", now.wYear, now.wMonth, now.wDay, now.wHour, now.wMinute, now.wSecond)
        }
        #[cfg(not(windows))]
        {
            // Same local-time name as Windows; libc is always linked on macOS.
            #[repr(C)]
            struct Tm { sec: i32, min: i32, hour: i32, mday: i32, mon: i32, year: i32, wday: i32, yday: i32, isdst: i32, gmtoff: std::ffi::c_long, zone: *const std::ffi::c_char }
            extern "C" { fn localtime_r(time: *const i64, result: *mut Tm) -> *mut Tm; }
            let seconds = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_err(|e| e.to_string())?.as_secs() as i64;
            let mut now: Tm = unsafe { std::mem::zeroed() };
            if unsafe { localtime_r(&seconds, &mut now) }.is_null() { return Err("Local time unavailable".into()); }
            format!("Shipshak-{:04}{:02}{:02}-{:02}{:02}{:02}", now.year + 1900, now.mon + 1, now.mday, now.hour, now.min, now.sec)
        }
    } else {
        capture_filename(&app.clipboard().read_text().map_err(|_| "Copy a filename as text first")?)?
    };
    tauri::async_runtime::spawn_blocking(move || {
        use std::io::Write;
        let state = app.state::<Screenshots>();
        // Retain the capture and fence dismissal/quit until publication finishes.
        let frame = state.frame.lock().unwrap();
        let frame = frame
            .as_ref()
            .filter(|f| f.info.id == id && f.ready)
            .ok_or("Capture is no longer ready")?;
        if state.stopped.load(Ordering::Acquire) || state.closing.load(Ordering::Acquire) {
            return Err("Capture is closing".into());
        }
        let folder = std::path::Path::new(&preferences.save_folder);
        if preferences.save_folder.is_empty() || !folder.is_dir() {
            return Err("Choose an existing save folder in Capture settings first".into());
        }
        if png.len() > 140_000_000 || !png.starts_with(b"\x89PNG\r\n\x1a\n") {
            return Err("Invalid capture PNG".into());
        }
        let mut decoder = png::Decoder::new(std::io::Cursor::new(&png));
        decoder.set_limits(png::Limits { bytes: 140_000_000 });
        let mut reader = decoder.read_info().map_err(|e| e.to_string())?;
        let info = reader.info();
        if info.bit_depth != png::BitDepth::Eight
            || ![png::ColorType::Rgb, png::ColorType::Rgba].contains(&info.color_type)
            || info.width == 0
            || info.height == 0
            // A backdrop makes the image larger than the captured desktop.
            || info.width > 65_535
            || info.height > 65_535
            || info.width as u64 * info.height as u64 > 32_000_000
        {
            return Err("Invalid capture dimensions".into());
        }
        let mut pixels = vec![0; reader.output_buffer_size().ok_or("Capture exceeds limit")?];
        let output = reader.next_frame(&mut pixels).map_err(|e| e.to_string())?;
        let data = if format == "jpg" {
            let rgb = if output.color_type == png::ColorType::Rgba {
                pixels[..output.buffer_size()]
                    .chunks_exact(4)
                    .flat_map(|p| {
                        let alpha = u32::from(p[3]);
                        [p[0], p[1], p[2]].map(|c| {
                            ((u32::from(c) * alpha + 255 * (255 - alpha) + 127) / 255) as u8
                        })
                    })
                    .collect::<Vec<_>>()
            } else {
                pixels[..output.buffer_size()].to_vec()
            };
            let mut jpeg = Vec::new();
            image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 90)
                .encode(
                    &rgb,
                    output.width,
                    output.height,
                    image::ExtendedColorType::Rgb8,
                )
                .map_err(|e| e.to_string())?;
            jpeg
        } else {
            png
        };
        for suffix in 0..10_000 {
            let filename = if suffix == 0 {
                format!("{name}.{format}")
            } else {
                format!("{name}-{suffix}.{format}")
            };
            let path = folder.join(filename);
            match std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&path)
            {
                Ok(mut file) => {
                    file.write_all(&data)
                        .and_then(|_| file.sync_all())
                        .map_err(|e| {
                            format!(
                                "Save failed; inspect {} before retrying: {e}",
                                path.display()
                            )
                        })?;
                    return Ok(path.to_string_lossy().into_owned());
                }
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(e) => return Err(format!("Could not save image: {e}")),
            }
        }
        Err("Too many same-name captures in this folder".into())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(windows)]
struct PreferenceGuard(windows_sys::Win32::Foundation::HANDLE);
#[cfg(windows)]
impl Drop for PreferenceGuard {
    fn drop(&mut self) {
        unsafe {
            windows_sys::Win32::System::Threading::ReleaseMutex(self.0);
            windows_sys::Win32::Foundation::CloseHandle(self.0);
        }
    }
}
#[cfg(windows)]
fn preference_guard() -> Result<PreferenceGuard, String> {
    use windows_sys::Win32::{Foundation::*, System::Threading::*};
    let name: Vec<u16> = "Local\\ShipshakPreferences"
        .encode_utf16()
        .chain(Some(0))
        .collect();
    unsafe {
        let handle = CreateMutexW(std::ptr::null(), 0, name.as_ptr());
        if handle.is_null() {
            return Err("Capture settings lock unavailable".into());
        }
        let wait = WaitForSingleObject(handle, 2000);
        if wait != WAIT_OBJECT_0 && wait != WAIT_ABANDONED {
            CloseHandle(handle);
            return Err("Capture settings are busy; try again".into());
        }
        Ok(PreferenceGuard(handle))
    }
}
fn load_preferences(app: &AppHandle) -> Result<Preferences, String> {
    #[cfg(windows)]
    let _guard = preference_guard()?;
    let path = app
        .path()
        .app_config_dir()
        .map_err(|e| e.to_string())?
        .join("capture-settings.json");
    if !path.exists() {
        return Ok(Preferences::default());
    }
    if std::fs::metadata(&path).map_err(|e| e.to_string())?.len() > 16 * 1024 {
        return Err("Capture settings exceed limit; original preserved".into());
    }
    let value: Preferences =
        serde_json::from_slice(&std::fs::read(path).map_err(|e| e.to_string())?)
            .map_err(|e| format!("Capture settings are damaged; original preserved: {e}"))?;
    validate_preferences(&value)?;
    Ok(value)
}
/// Opens one of the two project pages; the web view never supplies an address.
#[tauri::command]
pub fn open_project_page(window: WebviewWindow, issues: bool) -> Result<(), String> {
    if window.label() != "screenshot" {
        return Err("Capture window required".into());
    }
    let url = if issues {
        concat!(env!("CARGO_PKG_REPOSITORY"), "/issues")
    } else {
        env!("CARGO_PKG_REPOSITORY")
    };
    #[cfg(windows)]
    {
        let wide = |text: &str| text.encode_utf16().chain(Some(0)).collect::<Vec<u16>>();
        // ShellExecute reports success with a value above 32.
        let result = unsafe {
            windows_sys::Win32::UI::Shell::ShellExecuteW(
                std::ptr::null_mut(),
                wide("open").as_ptr(),
                wide(url).as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL,
            )
        };
        if result as isize <= 32 {
            return Err(format!("Could not open {url}"));
        }
    }
    #[cfg(target_os = "macos")]
    std::process::Command::new("open").arg(url).spawn().map_err(|e| format!("Could not open {url}: {e}"))?;
    Ok(())
}
#[tauri::command]
pub async fn screenshot_preferences(app: AppHandle) -> Result<Preferences, String> {
    tauri::async_runtime::spawn_blocking(move || load_preferences(&app))
        .await
        .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn screenshot_save_preferences(
    app: AppHandle,
    mut preferences: Preferences,
) -> Result<(), String> {
    validate_preferences(&preferences)?;
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<Screenshots>();
        let _saving = state.saving.lock().map_err(|e| e.to_string())?;
        #[cfg(windows)]
        let _guard = preference_guard()?;
        let (theme, colors) = state.colors.lock().unwrap().clone();
        if !colors.is_empty() {
            preferences.theme = if theme == "light" {
                "light".into()
            } else {
                "graphite".into()
            };
            preferences.colors = colors;
        }
        validate_preferences(&preferences)?;
        let path = app
            .path()
            .app_config_dir()
            .map_err(|e| e.to_string())?
            .join("capture-settings.json");
        crate::settings::write_with_limit(
            &path,
            &serde_json::to_value(preferences).map_err(|e| e.to_string())?,
            16 * 1024,
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

fn publish_status(app: &AppHandle, running: bool) {
    let state = app.state::<Screenshots>();
    if !state.standalone.load(Ordering::Acquire) {
        return;
    }
    let _writing = state.status_write.lock().unwrap();
    if let Ok(folder) = app.path().app_config_dir() {
        let value = serde_json::json!({ "version": 1, "pid": std::process::id(), "running": running, "hotkey": running && state.hotkey.load(Ordering::Acquire), "error": state.error.lock().unwrap().clone() });
        let _ =
            crate::settings::write_with_limit(&folder.join("capture-status.json"), &value, 4096);
    }
}
fn report_capture_error(app: &AppHandle, error: String) {
    use tauri_plugin_dialog::DialogExt;
    let state = app.state::<Screenshots>();
    let changed = {
        let mut previous = state.error.lock().unwrap();
        let changed = *previous != error;
        *previous = error.clone();
        changed
    };
    if state.standalone.load(Ordering::Acquire) {
        publish_status(app, true);
        if let Some(tray) = app.tray_by_id("shipshak") {
            let _ = tray.set_tooltip(Some(format!(
                "Shipshak: {}",
                error.chars().take(100).collect::<String>()
            )));
        }
        if changed {
            app.dialog().message(error).title("Shipshak").show(|_| {});
        }
    } else {
        let _ = app.emit_to("main", "capture-error", error);
    }
}
fn request_capture(app: &AppHandle, menu_delay: bool) {
    let owner = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(error) = begin(owner.clone(), menu_delay).await {
            report_capture_error(&owner, error);
        }
    });
}
fn request_quit(app: &AppHandle) {
    let state = app.state::<Screenshots>();
    state.closing.store(true, Ordering::Release);
    let ready = state
        .frame
        .lock()
        .unwrap()
        .as_ref()
        .is_some_and(|frame| frame.ready);
    if ready && app.get_webview_window("screenshot").is_some() {
        state.quitting.store(true, Ordering::Release);
        if app.emit_to("screenshot", "capture-quit", ()).is_ok() {
            return;
        }
    }
    state.stop();
    app.exit(0);
}
pub fn run_standalone() {
    #[cfg(target_os = "macos")]
    let _instance = {
        use std::os::unix::io::AsRawFd;
        use std::os::unix::fs::OpenOptionsExt;
        unsafe extern "C" { fn flock(fd: std::ffi::c_int, operation: std::ffi::c_int) -> std::ffi::c_int; }
        let Some(home) = std::env::var_os("HOME") else { return; };
        let folder = std::path::PathBuf::from(home).join("Library/Application Support/com.ekinyalgin.shipshak");
        if std::fs::create_dir_all(&folder).is_err() { return; }
        let Ok(file) = std::fs::OpenOptions::new().read(true).write(true).create(true).truncate(false).mode(0o600).open(folder.join("instance.lock")) else { return; };
        // LOCK_EX | LOCK_NB; the descriptor owns the lock until the app exits.
        if unsafe { flock(file.as_raw_fd(), 2 | 4) } != 0 { return; }
        file
    };

    #[cfg(windows)]
    let _instance = {
        use windows_sys::Win32::{Foundation::*, System::Threading::*};
        let name: Vec<u16> = "Local\\ShipshakInstance"
            .encode_utf16()
            .chain(Some(0))
            .collect();
        unsafe {
            let handle = CreateMutexW(std::ptr::null(), 1, name.as_ptr());
            if handle.is_null() {
                return;
            }
            if GetLastError() == ERROR_ALREADY_EXISTS {
                CloseHandle(handle);
                return;
            }
            PreferenceGuard(handle)
        }
    };
    use tauri::{
        menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem},
        tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    };
    use tauri_plugin_autostart::ManagerExt;
    use tauri_plugin_dialog::DialogExt;
    let mut context = tauri::generate_context!();
    context.config_mut().app.windows.clear();
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_autostart::init(tauri_plugin_autostart::MacosLauncher::LaunchAgent, None))
        .manage(Screenshots::default())
        .setup(|app| {
            app.state::<Screenshots>().standalone.store(true, Ordering::Release);
            let capture = MenuItem::with_id(app, "capture", "Capture screen", true, None::<&str>)?;
            let status = MenuItem::with_id(app, "status", "Status", true, None::<&str>)?;
            let autostart = CheckMenuItem::with_id(app, "autostart", if cfg!(target_os = "macos") { "Open at login" } else { "Start with Windows" }, true, app.autolaunch().is_enabled().unwrap_or(false), None::<&str>)?;
            let autostart_item = autostart.clone();
            let separator = PredefinedMenuItem::separator(app)?;
            let quit = MenuItem::with_id(app, "quit", "Quit Shipshak", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&capture, &status, &autostart, &separator, &quit])?;
            // The macOS menu bar tints a black template image for light and dark mode.
            #[cfg(target_os = "macos")]
            let icon = tauri::include_image!("icons/tray-template.png");
            #[cfg(not(target_os = "macos"))]
            let icon = app.default_window_icon().cloned().ok_or("Capture tray icon missing")?;
            TrayIconBuilder::with_id("shipshak").icon(icon).icon_as_template(cfg!(target_os = "macos")).tooltip(if cfg!(target_os="macos"){ "Shipshak · Command-9 to capture" }else{"Shipshak · Print Screen to capture"})
                .menu(&menu).show_menu_on_left_click(false)
                .on_tray_icon_event(|tray, event| {
                    if matches!(event, TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. }) { request_capture(tray.app_handle(), false); }
                })
                .on_menu_event(move |app, event| match event.id.as_ref() {
                    "capture" => request_capture(app, true),
                    "quit" => request_quit(app),
                    "autostart" => {
                        let manager = app.autolaunch();
                        let enabled = manager.is_enabled().unwrap_or(false);
                        let result = if enabled { manager.disable() } else { manager.enable() };
                        // The menu shows the real state, not the click.
                        let _ = autostart_item.set_checked(manager.is_enabled().unwrap_or(enabled));
                        if let Err(error) = result {
                            app.dialog().message(format!("Could not change the startup setting: {error}")).title("Shipshak").show(|_| {});
                        }
                    }
                    "status" => {
                        let state = app.state::<Screenshots>();
                        let error = state.error.lock().unwrap().clone();
                        let message = if error.is_empty() {
                            if state.hotkey.load(Ordering::Acquire) { if cfg!(target_os="macos"){"Command-9 is ready. Left-click the menu-bar icon to capture.".into()}else{"Print Screen is ready. Left-click the tray icon to capture.".into()} } else { "Capture shortcut is unavailable. Capture screen remains available in this menu.".into() }
                        } else { error };
                        app.dialog().message(message).title("Shipshak").show(|_| {});
                    },
                    _ => {}
                }).build(app)?;
            ensure_overlay(app.handle()).map_err(std::io::Error::other)?;
            start_hotkey(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![screenshot_host_ready,screenshot_info,screenshot_pixels,screenshot_window_pixels,screenshot_place,screenshot_ready,screenshot_close,screenshot_save_preferences,screenshot_save_image,open_project_page])
        .build(context).expect("Unable to start Shipshak")
        .run(|app, event| match event {
            tauri::RunEvent::ExitRequested { code: None, api, .. } => api.prevent_exit(),
            tauri::RunEvent::Exit => { app.state::<Screenshots>().stop(); publish_status(app, false); },
            _ => {}
        });
}


pub fn self_check()->Result<serde_json::Value,String>{
 let mut preferences=Preferences::default();preferences.save_folder=format!("{}/fixture/ç ğ ı İ ö ş ü Ç Ğ I Ö Ş Ü",if cfg!(windows){"C:"}else{""});
 validate_preferences(&preferences)?;let raw=serde_json::to_vec(&preferences).map_err(|e|e.to_string())?;let restored:Preferences=serde_json::from_slice(&raw).map_err(|e|e.to_string())?;if restored.save_folder!=preferences.save_folder{return Err("UTF-8 preference round trip failed".into())}
 Ok(serde_json::json!({"ok":true,"platform":std::env::consts::OS,"nativeCapture":cfg!(any(windows,target_os="macos")),"shortcut":if cfg!(target_os="macos"){"Command-9"}else{"Print Screen"},"capturePerformed":false,"preferencesUtf8":true,"independent":true}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preferences_accept_old_files_and_validate_new_fields() {
        let old: Preferences = serde_json::from_str(r##"{"version":1,"color":"#ff2e3f","width":3}"##).unwrap();
        assert!(old.backdrop.is_none() && old.extra_tools.is_empty());
        validate_preferences(&old).unwrap();
        let raw = r#"{"backdrop":{"fill":"dusk","padding":0.08,"shadow":true,"round":false},"backdropWindows":true,"extraTools":["blur"]}"#;
        let new: Preferences = serde_json::from_str(raw).unwrap();
        validate_preferences(&new).unwrap();
        let saved = serde_json::to_value(&new).unwrap();
        assert_eq!(saved["backdrop"]["fill"], "dusk");
        assert_eq!(saved["extraTools"][0], "blur");
        let mut bad = new.clone();
        bad.extra_tools = vec!["other".into()];
        assert!(validate_preferences(&bad).is_err());
        let mut bad = new;
        bad.backdrop.as_mut().unwrap().padding = f64::NAN;
        assert!(validate_preferences(&bad).is_err());
    }

    #[test]
    fn copied_titles_become_safe_file_names() {
        for (text, expected) in [
            ("Göl Kenarında Yürüyüş", "Göl Kenarında Yürüyüş"),
            ("Dune: Part Two", "Dune - Part Two"),
            ("Dune : Part Two", "Dune - Part Two"),
            ("What is \"new\"? ", "What is new"),
            ("https://example.com/a/b", "https-example.com-a-b"),
            ("Two\r\nlines\tand  tabs", "Two lines and tabs"),
            ("photo.PNG", "photo"),
            ("Wait...", "Wait"),
            ("nul", "_nul"),
            ("com1.txt", "_com1.txt"),
            ("\u{0130}stanbul.jpeg", "\u{0130}stanbul"),
        ] {
            assert_eq!(capture_filename(text).unwrap(), expected);
        }
        for text in ["", "  ", "???", ":/", "...", ".png"] {
            assert!(capture_filename(text).is_err(), "{text}");
        }
        assert_eq!(capture_filename(&"ş".repeat(500)).unwrap().chars().count(), 180);
        assert_eq!(capture_filename(&"😀".repeat(500)).unwrap().chars().count(), 90);
    }

    // Uses its own window below all others, so it is normally covered; reads no user content.
    #[cfg(windows)]
    #[test]
    fn window_pixels_draws_and_crops_a_window() {
        use windows_sys::Win32::{Foundation::RECT, UI::WindowsAndMessaging::*};
        let wide = |text: &str| text.encode_utf16().chain(Some(0)).collect::<Vec<u16>>();
        unsafe {
            let window = CreateWindowExW(
                WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW, wide("STATIC").as_ptr(), wide("Shipshak test text").as_ptr(),
                WS_POPUP | WS_BORDER, 200, 200, 240, 120,
                std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null(),
            );
            assert!(!window.is_null());
            SetWindowPos(window, HWND_BOTTOM, 0, 0, 0, 0, SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW);
            // PrintWindow reads composed content, so paint and wait for the compositor.
            windows_sys::Win32::Graphics::Gdi::UpdateWindow(window);
            for _ in 0..3 { windows_sys::Win32::Graphics::Dwm::DwmFlush(); }
            let mut rect: RECT = std::mem::zeroed();
            GetWindowRect(window, &mut rect);
            let (w, h) = (rect.right - rect.left, rect.bottom - rect.top);
            let full = window_pixels(window as i64, rect.left, rect.top, w, h);
            let part = window_pixels(window as i64, rect.left + 2, rect.top + 2, 100, 20);
            let outside = window_pixels(window as i64, rect.left - 5, rect.top, w, h);
            DestroyWindow(window);
            let (full, part) = (full.unwrap(), part.unwrap());
            assert_eq!(full.len(), (w * h * 4) as usize);
            let start = ((2 * w + 2) * 4) as usize;
            assert_eq!(part[..400], full[start..start + 400]);
            assert!(outside.is_err());
            assert!(window_pixels(window as i64, rect.left, rect.top, w, h).is_err());
        }
    }
}
