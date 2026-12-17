mod engine;

use std::sync::Mutex;
use tauri::Manager;
use tauri_plugin_dialog::DialogExt;

#[tauri::command]
fn greet(name: &str) -> String {
    format!("Hello, {}! You've been greeted from Rust!", name)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![greet])
        .setup(|app| {
            let child = if !cfg!(debug_assertions) {
                match engine::start(app) {
                    Ok(child) => child,
                    Err(error) => {
                        app.dialog()
                            .message(error.to_string())
                            .title("GuildDesk — engine gagal dimulai")
                            .kind(tauri_plugin_dialog::MessageDialogKind::Error)
                            .blocking_show();
                        return Err(error);
                    }
                }
            } else {
                None
            };
            app.manage(engine::EngineState(Mutex::new(child)));
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            if matches!(
                event,
                tauri::RunEvent::Exit | tauri::RunEvent::ExitRequested { .. }
            ) {
                engine::stop(app);
            }
        });
}
