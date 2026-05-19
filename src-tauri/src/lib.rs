use serde::{Deserialize, Serialize};
use std::{fs, path::PathBuf};
use tauri::{
    menu::MenuBuilder,
    tray::TrayIconBuilder,
    Manager, WindowEvent,
};

const STORE_FILE: &str = "tasks.json";

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Task {
    id: String,
    title: String,
    deadline: String,
    priority: Priority,
    note: String,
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

fn store_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|err| format!("无法定位应用数据目录: {err}"))?;
    fs::create_dir_all(&dir).map_err(|err| format!("无法创建应用数据目录: {err}"))?;
    Ok(dir.join(STORE_FILE))
}

#[tauri::command]
fn load_store(app: tauri::AppHandle) -> Result<Store, String> {
    let path = store_path(&app)?;
    if !path.exists() {
        return Ok(Store::default());
    }

    let content = fs::read_to_string(&path).map_err(|err| format!("无法读取任务数据: {err}"))?;
    if content.trim().is_empty() {
        return Ok(Store::default());
    }

    serde_json::from_str(&content).map_err(|err| {
        let backup = path.with_extension("json.bak");
        let _ = fs::copy(&path, backup);
        format!("任务数据文件损坏，已尝试备份。错误: {err}")
    })
}

#[tauri::command]
fn save_store(app: tauri::AppHandle, store: Store) -> Result<(), String> {
    let path = store_path(&app)?;
    let tmp_path = path.with_extension("json.tmp");
    let content = serde_json::to_string_pretty(&store)
        .map_err(|err| format!("无法序列化任务数据: {err}"))?;

    fs::write(&tmp_path, content).map_err(|err| format!("无法写入临时任务文件: {err}"))?;
    fs::rename(&tmp_path, &path).map_err(|err| format!("无法保存任务数据: {err}"))?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let menu = MenuBuilder::new(app)
                .text("show", "显示")
                .text("hide", "隐藏")
                .separator()
                .text("quit", "退出")
                .build()?;

            let icon = app.default_window_icon().cloned();
            let mut tray = TrayIconBuilder::with_id("main")
                .menu(&menu)
                .show_menu_on_left_click(true)
                .tooltip("DDL 待办");

            if let Some(icon) = icon {
                tray = tray.icon(icon);
            }

            tray.build(app)?;
            Ok(())
        })
        .on_menu_event(|app, event| match event.id().as_ref() {
            "show" => {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.show();
                    let _ = window.set_focus();
                }
            }
            "hide" => {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.hide();
                }
            }
            "quit" => app.exit(0),
            _ => {}
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![load_store, save_store])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
