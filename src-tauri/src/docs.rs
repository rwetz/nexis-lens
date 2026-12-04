//! Documents that are not text: raw bytes for the viewers that parse files in
//! the webview (PDF, .pptx, .docx, media), and a LibreOffice round-trip for
//! the formats nothing in the browser can read (.ppt, .doc, .odp, .xls, …).

use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::UNIX_EPOCH;
use tauri::Manager;

/// Decks and PDFs run far larger than source files; still refuse the absurd.
const MAX_DOC_BYTES: u64 = 256 * 1024 * 1024;

/// The file's bytes, sent as a raw IPC response (an ArrayBuffer in the
/// webview, no JSON number array).
#[tauri::command]
pub async fn read_binary_file(path: String) -> Result<tauri::ipc::Response, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let meta = std::fs::metadata(&path).map_err(|e| format!("{path}: {e}"))?;
        if meta.is_dir() {
            return Err(format!("{path} is a directory"));
        }
        if meta.len() > MAX_DOC_BYTES {
            return Err(format!(
                "{path} is {:.0} MB — too large to present (limit {} MB)",
                meta.len() as f64 / 1_048_576.0,
                MAX_DOC_BYTES / 1_048_576
            ));
        }
        let bytes = std::fs::read(&path).map_err(|e| format!("{path}: {e}"))?;
        Ok(tauri::ipc::Response::new(bytes))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Where LibreOffice's command-line binary lives, if it is installed.
fn find_soffice() -> Option<PathBuf> {
    let names: &[&str] = if cfg!(windows) { &["soffice.exe", "soffice.com"] } else { &["soffice", "libreoffice"] };
    if let Some(path) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path) {
            for n in names {
                let p = dir.join(n);
                if p.is_file() {
                    return Some(p);
                }
            }
        }
    }
    let fixed: &[&str] = if cfg!(windows) {
        &[
            r"C:\Program Files\LibreOffice\program\soffice.exe",
            r"C:\Program Files (x86)\LibreOffice\program\soffice.exe",
        ]
    } else if cfg!(target_os = "macos") {
        &["/Applications/LibreOffice.app/Contents/MacOS/soffice"]
    } else {
        &["/usr/bin/soffice", "/usr/lib/libreoffice/program/soffice", "/snap/bin/libreoffice"]
    };
    fixed.iter().map(PathBuf::from).find(|p| p.is_file())
}

/// Convert an office document to PDF with LibreOffice and return the PDF's
/// path. Results are cached by path, size and modification time, so opening
/// the same deck again is instant and an edited deck converts afresh.
#[tauri::command]
pub async fn convert_to_pdf(app: tauri::AppHandle, path: String) -> Result<String, String> {
    let cache = app
        .path()
        .app_cache_dir()
        .map_err(|e| e.to_string())?
        .join("converted");
    tauri::async_runtime::spawn_blocking(move || {
        let src = Path::new(&path);
        let meta = std::fs::metadata(src).map_err(|e| format!("{path}: {e}"))?;
        let mtime = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let mut h = std::collections::hash_map::DefaultHasher::new();
        (&path, meta.len(), mtime).hash(&mut h);
        let out_dir = cache.join(format!("{:016x}", h.finish()));
        let stem = src.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_else(|| "document".into());
        let pdf = out_dir.join(format!("{stem}.pdf"));
        if pdf.is_file() {
            return Ok(pdf.display().to_string());
        }

        let soffice = find_soffice().ok_or_else(|| {
            "Opening this format needs LibreOffice (free, libreoffice.org). Install it, or save the file as .pdf or .pptx.".to_string()
        })?;
        std::fs::create_dir_all(&out_dir).map_err(|e| e.to_string())?;
        // A private profile, so a LibreOffice window the user has open does
        // not swallow the headless run.
        let profile = out_dir.join("profile");
        let profile_url = format!("file:///{}", profile.display().to_string().replace('\\', "/").trim_start_matches('/'));
        let mut cmd = Command::new(&soffice);
        cmd.arg(format!("-env:UserInstallation={profile_url}"))
            .args(["--headless", "--norestore", "--convert-to", "pdf", "--outdir"])
            .arg(&out_dir)
            .arg(src);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        }
        let out = cmd.output().map_err(|e| format!("LibreOffice: {e}"))?;
        let _ = std::fs::remove_dir_all(&profile);
        if !pdf.is_file() {
            let err = String::from_utf8_lossy(&out.stderr);
            return Err(format!("LibreOffice could not convert {path}. {}", err.trim()));
        }
        Ok(pdf.display().to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}
