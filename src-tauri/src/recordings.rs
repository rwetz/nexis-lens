// Gesture session recordings (see src/modules/gestures/recorder.ts): raw hand
// landmarks plus what the recogniser and dispatcher made of them, saved as
// JSON for offline tuning. They stay on this machine, in the app data folder.

use tauri::Manager;

/// Write `json` to `<app data>/gesture-recordings/<name>.json`; returns the path.
#[tauri::command]
pub fn save_gesture_recording(app: tauri::AppHandle, name: String, json: String) -> Result<String, String> {
    let safe: String = name
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect();
    if safe.is_empty() {
        return Err("Recording name is empty.".into());
    }
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("gesture-recordings");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join(format!("{safe}.json"));
    std::fs::write(&path, json).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().into_owned())
}
