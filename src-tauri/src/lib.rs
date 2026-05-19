use serde::{Deserialize, Serialize};
use std::{
    env, fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Mutex, OnceLock,
    },
    thread,
    time::Duration,
};
use tauri::{
    menu::MenuBuilder, tray::TrayIconBuilder, Emitter, Manager, PhysicalPosition, PhysicalSize,
    WebviewWindow, Window, WindowEvent,
};
use windows_sys::Win32::{
    Foundation::{GetLastError, ERROR_ALREADY_EXISTS, RECT},
    Graphics::{
        Dwm::{DwmGetWindowAttribute, DWMWA_EXTENDED_FRAME_BOUNDS},
        Gdi::{GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST},
    },
    System::Threading::{CreateMutexExW, CREATE_MUTEX_INITIAL_OWNER, SYNCHRONIZATION_SYNCHRONIZE},
    UI::WindowsAndMessaging::GetWindowRect,
};
use winreg::{enums::HKEY_CURRENT_USER, RegKey};

const STORE_FILE: &str = "tasks.json";
const SETTINGS_FILE: &str = "settings.json";
const WINDOW_FILE: &str = "window.json";
const RUN_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
const APP_RUN_NAME: &str = "DDL Sticky";
const SINGLE_INSTANCE_MUTEX: &str = "Local\\LayYDdlStickySingleInstance";
const DEFAULT_CALENDAR_WIDTH: u32 = 430;
const DEFAULT_CALENDAR_HEIGHT: u32 = 560;

static INSTANCE_MUTEX: OnceLock<usize> = OnceLock::new();

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum LayoutMode {
    Task,
    Calendar,
}

impl LayoutMode {
    fn from_str_normalized(value: &str) -> Self {
        if value == "calendar" {
            Self::Calendar
        } else {
            Self::Task
        }
    }
}

struct AppState {
    layout_mode: Mutex<LayoutMode>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Task {
    id: String,
    title: String,
    deadline: String,
    priority: Priority,
    done: bool,
    created_at: String,
    updated_at: String,
    completed_at: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "lowercase")]
enum Priority {
    Low,
    Medium,
    High,
    Urgent,
}

#[derive(Debug, Serialize, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
struct Store {
    active: Vec<Task>,
    history: Vec<Task>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct AppSettings {
    font_size: u8,
    auto_start: bool,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct WindowLayout {
    x: i32,
    y: i32,
    #[serde(default = "default_window_width")]
    width: u32,
    #[serde(default = "default_window_height")]
    height: u32,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct WindowLayouts {
    task: WindowLayout,
    calendar: WindowLayout,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            font_size: 14,
            auto_start: false,
        }
    }
}

fn atomic_write(path: &Path, content: &str) -> Result<(), String> {
    let tmp_path = path.with_extension("json.tmp");
    fs::write(&tmp_path, content).map_err(|err| format!("Cannot write temp file: {err}"))?;
    fs::rename(&tmp_path, path).map_err(|err| format!("Cannot save file: {err}"))?;
    Ok(())
}

fn data_path(app: &tauri::AppHandle, file_name: &str) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|err| format!("Cannot resolve app data directory: {err}"))?;
    fs::create_dir_all(&dir).map_err(|err| format!("Cannot create app data directory: {err}"))?;
    Ok(dir.join(file_name))
}

fn default_window_width() -> u32 {
    330
}

fn default_window_height() -> u32 {
    520
}

fn default_window_layout() -> WindowLayout {
    WindowLayout {
        x: 120,
        y: 120,
        width: default_window_width(),
        height: default_window_height(),
    }
}

fn default_calendar_layout() -> WindowLayout {
    WindowLayout {
        x: 120,
        y: 120,
        width: DEFAULT_CALENDAR_WIDTH,
        height: DEFAULT_CALENDAR_HEIGHT,
    }
}

fn current_layout_mode(app: &tauri::AppHandle) -> LayoutMode {
    app.state::<AppState>()
        .layout_mode
        .lock()
        .map(|mode| *mode)
        .unwrap_or(LayoutMode::Task)
}

fn set_current_layout_mode(app: &tauri::AppHandle, mode: LayoutMode) {
    if let Ok(mut current) = app.state::<AppState>().layout_mode.lock() {
        *current = mode;
    }
}

fn load_window_layouts(app: &tauri::AppHandle) -> Result<Option<WindowLayouts>, String> {
    let path = data_path(app, WINDOW_FILE)?;
    if !path.exists() {
        return Ok(None);
    }

    let content =
        fs::read_to_string(&path).map_err(|err| format!("Cannot read window layout: {err}"))?;
    if content.trim().is_empty() {
        return Ok(None);
    }

    if let Ok(layouts) = serde_json::from_str::<WindowLayouts>(&content) {
        return Ok(Some(layouts));
    }

    serde_json::from_str::<WindowLayout>(&content)
        .map(|layout| {
            Some(WindowLayouts {
                task: layout.clone(),
                calendar: WindowLayout {
                    width: DEFAULT_CALENDAR_WIDTH,
                    height: DEFAULT_CALENDAR_HEIGHT,
                    ..layout
                },
            })
        })
        .map_err(|err| format!("Cannot parse window layout: {err}"))
}

fn load_window_layout(app: &tauri::AppHandle, mode: LayoutMode) -> Result<Option<WindowLayout>, String> {
    let Some(layouts) = load_window_layouts(app)? else {
        return Ok(None);
    };
    Ok(Some(match mode {
        LayoutMode::Calendar => layouts.calendar,
        LayoutMode::Task => layouts.task,
    }))
}

fn save_window_layout(
    app: &tauri::AppHandle,
    window: &WebviewWindow,
    mode: LayoutMode,
) -> Result<(), String> {
    if window
        .is_maximized()
        .map_err(|err| format!("Cannot read maximize state: {err}"))?
    {
        return Ok(());
    }

    let position = window
        .outer_position()
        .map_err(|err| format!("Cannot get window position: {err}"))?;
    let size = window
        .outer_size()
        .map_err(|err| format!("Cannot get window size: {err}"))?;
    let layout = WindowLayout {
        x: position.x,
        y: position.y,
        width: size.width,
        height: size.height,
    };
    save_window_layout_value(app, mode, layout)
}

fn save_window_layout_value(
    app: &tauri::AppHandle,
    mode: LayoutMode,
    layout: WindowLayout,
) -> Result<(), String> {
    let mut layouts = load_window_layouts(app)?.unwrap_or_else(|| match mode {
        LayoutMode::Calendar => WindowLayouts {
            task: default_window_layout(),
            calendar: layout.clone(),
        },
        LayoutMode::Task => WindowLayouts {
            task: layout.clone(),
            calendar: WindowLayout {
                x: layout.x,
                y: layout.y,
                width: DEFAULT_CALENDAR_WIDTH,
                height: DEFAULT_CALENDAR_HEIGHT,
            },
        },
    });
    match mode {
        LayoutMode::Calendar => layouts.calendar = layout,
        LayoutMode::Task => layouts.task = layout,
    }

    let path = data_path(app, WINDOW_FILE)?;
    let content = serde_json::to_string_pretty(&layouts)
        .map_err(|err| format!("Cannot serialize window layout: {err}"))?;
    atomic_write(&path, &content)
}

fn restore_window_layout(
    app: &tauri::AppHandle,
    window: &WebviewWindow,
    mode: LayoutMode,
) -> Result<(), String> {
    let fallback = match mode {
        LayoutMode::Calendar => default_calendar_layout(),
        LayoutMode::Task => default_window_layout(),
    };
    let layout = load_window_layout(app, mode)?.unwrap_or(fallback);
    let width = layout.width.clamp(150, 2400);
    let height = layout.height.clamp(90, 1600);
    let layout = clamp_layout_to_monitor(window, layout.x, layout.y, width, height);
    window
        .set_size(PhysicalSize::new(layout.width, layout.height))
        .map_err(|err| format!("Cannot restore window size: {err}"))?;
    window
        .set_position(PhysicalPosition::new(layout.x, layout.y))
        .map_err(|err| format!("Cannot restore window position: {err}"))?;
    Ok(())
}

fn clamp_layout_to_monitor(
    window: &WebviewWindow,
    x: i32,
    y: i32,
    width: u32,
    height: u32,
) -> WindowLayout {
    let Some(monitor) = window.current_monitor().ok().flatten().or_else(|| {
        window
            .primary_monitor()
            .ok()
            .flatten()
    }) else {
        return WindowLayout {
            x,
            y,
            width,
            height,
        };
    };

    let work_area = monitor.work_area();
    let monitor_position = &work_area.position;
    let monitor_size = &work_area.size;
    let safe_width = width.clamp(150.min(monitor_size.width), monitor_size.width);
    let safe_height = height.clamp(90.min(monitor_size.height), monitor_size.height);
    let max_x = monitor_position.x + monitor_size.width as i32 - safe_width as i32;
    let max_y = monitor_position.y + monitor_size.height as i32 - safe_height as i32;
    let safe_max_x = max_x.max(monitor_position.x);
    let safe_max_y = max_y.max(monitor_position.y);

    WindowLayout {
        x: x.clamp(monitor_position.x, safe_max_x),
        y: y.clamp(monitor_position.y, safe_max_y),
        width: safe_width,
        height: safe_height,
    }
}

fn center_window_on_monitor(window: &WebviewWindow) -> Result<(), String> {
    let monitor = window
        .current_monitor()
        .map_err(|err| format!("Cannot get current monitor: {err}"))?
        .or_else(|| window.primary_monitor().ok().flatten())
        .ok_or("Cannot find monitor")?;
    let work_area = monitor.work_area();
    let monitor_position = &work_area.position;
    let monitor_size = &work_area.size;
    let size = window
        .outer_size()
        .map_err(|err| format!("Cannot get window size: {err}"))?;

    let x = monitor_position.x + ((monitor_size.width as i32 - size.width as i32) / 2).max(0);
    let y = monitor_position.y + ((monitor_size.height as i32 - size.height as i32) / 2).max(0);
    window
        .set_position(PhysicalPosition::new(x, y))
        .map_err(|err| format!("Cannot center window: {err}"))?;
    Ok(())
}

fn show_sticky_window(window: &WebviewWindow) {
    let _ = window.set_skip_taskbar(true);
    let _ = window.show();
    let _ = window.set_focus();
}

#[tauri::command]
fn load_store(app: tauri::AppHandle) -> Result<Store, String> {
    let path = data_path(&app, STORE_FILE)?;
    if !path.exists() {
        return Ok(Store::default());
    }

    let content =
        fs::read_to_string(&path).map_err(|err| format!("Cannot read task data: {err}"))?;
    if content.trim().is_empty() {
        return Ok(Store::default());
    }

    serde_json::from_str(&content).map_err(|err| {
        let backup = path.with_extension("json.bak");
        let _ = fs::copy(&path, backup);
        format!("Task data is corrupted. A backup was attempted. Error: {err}")
    })
}

#[tauri::command]
fn save_store(app: tauri::AppHandle, store: Store) -> Result<(), String> {
    let path = data_path(&app, STORE_FILE)?;
    let content = serde_json::to_string_pretty(&store)
        .map_err(|err| format!("Cannot serialize task data: {err}"))?;
    atomic_write(&path, &content)
}

#[tauri::command]
fn load_settings(app: tauri::AppHandle) -> Result<AppSettings, String> {
    let path = data_path(&app, SETTINGS_FILE)?;
    if !path.exists() {
        return Ok(AppSettings::default());
    }

    let content = fs::read_to_string(&path).map_err(|err| format!("Cannot read settings: {err}"))?;
    if content.trim().is_empty() {
        return Ok(AppSettings::default());
    }

    serde_json::from_str(&content).map_err(|err| format!("Cannot parse settings: {err}"))
}

#[tauri::command]
fn save_settings(app: tauri::AppHandle, settings: AppSettings) -> Result<(), String> {
    let path = data_path(&app, SETTINGS_FILE)?;
    let previous_auto_start = load_settings_from_path(&path).map(|s| s.auto_start);
    let content = serde_json::to_string_pretty(&settings)
        .map_err(|err| format!("Cannot serialize settings: {err}"))?;
    atomic_write(&path, &content)?;
    if previous_auto_start != Some(settings.auto_start) {
        set_auto_start(settings.auto_start)?;
    }
    Ok(())
}

fn load_settings_from_path(path: &Path) -> Option<AppSettings> {
    if !path.exists() {
        return None;
    }
    let content = fs::read_to_string(path).ok()?;
    if content.trim().is_empty() {
        return None;
    }
    serde_json::from_str(&content).ok()
}

#[tauri::command]
fn snap_to_edge(window: tauri::WebviewWindow) -> Result<(), String> {
    snap_webview_window_to_horizontal_edge(&window)
}

#[tauri::command]
fn hide_window(window: tauri::WebviewWindow) -> Result<(), String> {
    let app = window.app_handle().clone();
    let mode = current_layout_mode(&app);
    save_window_layout(&app, &window, mode)?;
    window.hide().map_err(|err| format!("Cannot hide window: {err}"))
}

#[tauri::command]
fn minimize_window(window: tauri::WebviewWindow) -> Result<(), String> {
    window
        .minimize()
        .map_err(|err| format!("Cannot minimize window: {err}"))
}

#[tauri::command]
fn toggle_maximize(window: tauri::WebviewWindow) -> Result<(), String> {
    if window
        .is_maximized()
        .map_err(|err| format!("Cannot read maximize state: {err}"))?
    {
        window
            .unmaximize()
            .map_err(|err| format!("Cannot restore window: {err}"))
    } else {
        window
            .maximize()
            .map_err(|err| format!("Cannot maximize window: {err}"))
    }
}

#[tauri::command]
fn set_layout_locked(window: tauri::WebviewWindow, locked: bool) -> Result<(), String> {
    window
        .set_resizable(!locked)
        .map_err(|err| format!("Cannot update window lock: {err}"))
}

#[tauri::command]
fn start_window_drag(window: tauri::WebviewWindow) -> Result<(), String> {
    window
        .start_dragging()
        .map_err(|err| format!("Cannot start window drag: {err}"))
}

#[tauri::command]
fn switch_window_layout(
    window: tauri::WebviewWindow,
    from_mode: String,
    to_mode: String,
) -> Result<(), String> {
    let app = window.app_handle().clone();
    let from_mode = LayoutMode::from_str_normalized(&from_mode);
    let to_mode = LayoutMode::from_str_normalized(&to_mode);
    save_window_layout(&app, &window, from_mode)?;
    restore_window_layout(&app, &window, to_mode)?;
    set_current_layout_mode(&app, to_mode);
    Ok(())
}

#[tauri::command]
fn set_window_layout_mode(app: tauri::AppHandle, mode: String) {
    set_current_layout_mode(&app, LayoutMode::from_str_normalized(&mode));
}

fn snap_webview_window_to_horizontal_edge(window: &tauri::WebviewWindow) -> Result<(), String> {
    if snap_webview_window_to_native_edge(window)? {
        return Ok(());
    }

    let monitor = window
        .current_monitor()
        .map_err(|err| format!("Cannot get current monitor: {err}"))?
        .or_else(|| window.primary_monitor().ok().flatten())
        .ok_or("Cannot find monitor")?;
    let position = window
        .outer_position()
        .map_err(|err| format!("Cannot get window position: {err}"))?;
    let size = window
        .outer_size()
        .map_err(|err| format!("Cannot get window size: {err}"))?;

    if let Some(x) = snapped_x(monitor, position, size) {
        window
            .set_position(PhysicalPosition::new(x, position.y))
            .map_err(|err| format!("Cannot snap window: {err}"))?;
    }

    Ok(())
}

fn snap_window_to_horizontal_edge(window: &Window) -> Result<(), String> {
    if snap_window_to_native_edge(window)? {
        return Ok(());
    }

    let monitor = window
        .current_monitor()
        .map_err(|err| format!("Cannot get current monitor: {err}"))?
        .or_else(|| window.primary_monitor().ok().flatten())
        .ok_or("Cannot find monitor")?;
    let position = window
        .outer_position()
        .map_err(|err| format!("Cannot get window position: {err}"))?;
    let size = window
        .outer_size()
        .map_err(|err| format!("Cannot get window size: {err}"))?;

    if let Some(x) = snapped_x(monitor, position, size) {
        window
            .set_position(PhysicalPosition::new(x, position.y))
            .map_err(|err| format!("Cannot snap window: {err}"))?;
    }

    Ok(())
}

fn snapped_x(
    monitor: tauri::Monitor,
    position: PhysicalPosition<i32>,
    size: tauri::PhysicalSize<u32>,
) -> Option<i32> {
    let work_area = monitor.work_area();
    let monitor_position = &work_area.position;
    let monitor_size = &work_area.size;
    let threshold = 36;

    let left = monitor_position.x;
    let monitor_right = monitor_position.x + monitor_size.width as i32;
    let right = monitor_right - size.width as i32;
    let window_right = position.x + size.width as i32;

    if (position.x - left).abs() <= threshold {
        return Some(left);
    }
    if (window_right - monitor_right).abs() <= threshold {
        return Some(right);
    }

    None
}

#[cfg(windows)]
fn snap_webview_window_to_native_edge(window: &tauri::WebviewWindow) -> Result<bool, String> {
    let hwnd = window.hwnd().map_err(|err| format!("Cannot get hwnd: {err}"))?;
    let Some(x) = native_snapped_x(hwnd.0 as _)? else {
        return Ok(false);
    };
    let position = window
        .outer_position()
        .map_err(|err| format!("Cannot get window position: {err}"))?;

    window
        .set_position(PhysicalPosition::new(x, position.y))
        .map_err(|err| format!("Cannot snap window: {err}"))?;
    Ok(true)
}

#[cfg(windows)]
fn snap_window_to_native_edge(window: &Window) -> Result<bool, String> {
    let hwnd = window.hwnd().map_err(|err| format!("Cannot get hwnd: {err}"))?;
    let Some(x) = native_snapped_x(hwnd.0 as _)? else {
        return Ok(false);
    };
    let position = window
        .outer_position()
        .map_err(|err| format!("Cannot get window position: {err}"))?;

    window
        .set_position(PhysicalPosition::new(x, position.y))
        .map_err(|err| format!("Cannot snap window: {err}"))?;
    Ok(true)
}

#[cfg(not(windows))]
fn snap_webview_window_to_native_edge(_: &tauri::WebviewWindow) -> Result<bool, String> {
    Ok(false)
}

#[cfg(not(windows))]
fn snap_window_to_native_edge(_: &Window) -> Result<bool, String> {
    Ok(false)
}

#[cfg(windows)]
fn native_snapped_x(hwnd: windows_sys::Win32::Foundation::HWND) -> Result<Option<i32>, String> {
    let threshold = 36;
    let mut window_rect = empty_rect();
    let mut frame_rect = empty_rect();
    let mut monitor_info = MONITORINFO {
        cbSize: std::mem::size_of::<MONITORINFO>() as u32,
        rcMonitor: empty_rect(),
        rcWork: empty_rect(),
        dwFlags: 0,
    };

    let got_window_rect = unsafe { GetWindowRect(hwnd, &mut window_rect) } != 0;
    let got_frame_rect = unsafe {
        DwmGetWindowAttribute(
            hwnd,
            DWMWA_EXTENDED_FRAME_BOUNDS as u32,
            &mut frame_rect as *mut RECT as *mut _,
            std::mem::size_of::<RECT>() as u32,
        )
    } >= 0;
    let monitor = unsafe { MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST) };
    let got_monitor =
        !monitor.is_null() && unsafe { GetMonitorInfoW(monitor, &mut monitor_info) } != 0;

    if !got_window_rect || !got_frame_rect || !got_monitor {
        return Ok(None);
    }

    let monitor_left = monitor_info.rcWork.left;
    let monitor_right = monitor_info.rcWork.right;

    if (frame_rect.left - monitor_left).abs() <= threshold {
        return Ok(Some(window_rect.left + monitor_left - frame_rect.left));
    }

    if (frame_rect.right - monitor_right).abs() <= threshold {
        return Ok(Some(window_rect.left + monitor_right - frame_rect.right));
    }

    Ok(None)
}

#[cfg(windows)]
fn empty_rect() -> RECT {
    RECT {
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
    }
}

fn set_auto_start(enabled: bool) -> Result<(), String> {
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let (key, _) = hkcu
        .create_subkey(RUN_KEY)
        .map_err(|err| format!("Cannot open startup registry key: {err}"))?;

    if enabled {
        let exe = env::current_exe().map_err(|err| format!("Cannot locate exe: {err}"))?;
        key.set_value(APP_RUN_NAME, &format!("\"{}\"", exe.display()))
            .map_err(|err| format!("Cannot enable auto start: {err}"))?;
    } else {
        let _ = key.delete_value(APP_RUN_NAME);
    }

    Ok(())
}

fn acquire_single_instance() -> bool {
    let mut name: Vec<u16> = SINGLE_INSTANCE_MUTEX.encode_utf16().collect();
    name.push(0);

    let (handle, last_error) = unsafe {
        let h = CreateMutexExW(
            std::ptr::null(),
            name.as_ptr(),
            CREATE_MUTEX_INITIAL_OWNER,
            SYNCHRONIZATION_SYNCHRONIZE,
        );
        (h, GetLastError())
    };
    if handle.is_null() {
        return false;
    }
    if last_error == ERROR_ALREADY_EXISTS {
        return false;
    }

    let _ = INSTANCE_MUTEX.set(handle as usize);
    true
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    if !acquire_single_instance() {
        return;
    }

    let layout_generation = Arc::new(AtomicU64::new(0));
    let layout_worker_scheduled = Arc::new(AtomicBool::new(false));

    tauri::Builder::default()
        .manage(AppState {
            layout_mode: Mutex::new(LayoutMode::Task),
        })
        .setup(|app| {
            let menu = MenuBuilder::new(app)
                .text("show", "显示")
                .text("settings", "设置")
                .text("hide", "隐藏")
                .text("reset", "复位窗口")
                .separator()
                .text("quit", "退出")
                .build()?;

            let icon = app.default_window_icon().cloned();
            let mut tray = TrayIconBuilder::with_id("main")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .tooltip("DDL Sticky");

            if let Some(icon) = icon {
                tray = tray.icon(icon);
            }

            tray.build(app)?;
            if let Some(window) = app.get_webview_window("main") {
                let _ = restore_window_layout(app.handle(), &window, LayoutMode::Task);
                show_sticky_window(&window);
            }
            Ok(())
        })
        .on_menu_event(|app, event| match event.id().as_ref() {
            "show" => {
                if let Some(window) = app.get_webview_window("main") {
                    show_sticky_window(&window);
                }
            }
            "settings" => {
                if let Some(window) = app.get_webview_window("main") {
                    show_sticky_window(&window);
                    let _ = window.emit("open-settings", ());
                }
            }
            "reset" => {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.set_skip_taskbar(true);
                    let _ = center_window_on_monitor(&window);
                    let mode = current_layout_mode(app);
                    let _ = save_window_layout(app, &window, mode);
                    show_sticky_window(&window);
                }
            }
            "hide" => {
                if let Some(window) = app.get_webview_window("main") {
                    let mode = current_layout_mode(app);
                    let _ = save_window_layout(app, &window, mode);
                    let _ = window.hide();
                }
            }
            "quit" => {
                if let Some(window) = app.get_webview_window("main") {
                    let mode = current_layout_mode(app);
                    let _ = save_window_layout(app, &window, mode);
                }
                app.exit(0);
            }
            _ => {}
        })
        .on_window_event(move |window, event| match event {
            WindowEvent::CloseRequested { api, .. } => {
                api.prevent_close();
                if let Some(webview_window) = window.app_handle().get_webview_window("main") {
                    let mode = current_layout_mode(window.app_handle());
                    let _ = save_window_layout(window.app_handle(), &webview_window, mode);
                }
                let _ = window.hide();
            }
            WindowEvent::Moved(_) | WindowEvent::Resized(_) => {
                let current = layout_generation.fetch_add(1, Ordering::Relaxed) + 1;
                if layout_worker_scheduled.swap(true, Ordering::AcqRel) {
                    return;
                }

                let generation = Arc::clone(&layout_generation);
                let worker_scheduled = Arc::clone(&layout_worker_scheduled);
                let window = window.clone();
                thread::spawn(move || {
                    let mut observed = current;
                    loop {
                        thread::sleep(Duration::from_millis(180));
                        let latest = generation.load(Ordering::Acquire);
                        if latest != observed {
                            observed = latest;
                            continue;
                        }

                        let _ = snap_window_to_horizontal_edge(&window);
                        if let Some(webview_window) =
                            window.app_handle().get_webview_window("main")
                        {
                            let mode = current_layout_mode(window.app_handle());
                            let _ = save_window_layout(
                                window.app_handle(),
                                &webview_window,
                                mode,
                            );
                        }

                        worker_scheduled.store(false, Ordering::Release);
                        let after = generation.load(Ordering::Acquire);
                        if after == observed {
                            break;
                        }
                        if worker_scheduled.swap(true, Ordering::AcqRel) {
                            break;
                        }
                        observed = after;
                    }
                });
            }
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            load_store,
            save_store,
            load_settings,
            save_settings,
            snap_to_edge,
            hide_window,
            minimize_window,
            toggle_maximize,
            set_layout_locked,
            start_window_drag,
            switch_window_layout,
            set_window_layout_mode
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
