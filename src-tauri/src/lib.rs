// Abyssfire desktop shell.
//
// The game itself is the normal Vite build (`dist/`) — this shell only adds one
// thing: if a packaged music sidecar is shipped next to the app
// (`resources/music-server/onnx-music-server[.exe]`), start it and point the
// webview at it via the same `abyssfire_music_server` localStorage key the browser
// build uses. Without the sidecar the app boots exactly as before (procedural
// score, no network).
//
// Sidecar build: `node tools/mrt-desktop-embed/package.mjs` then
// `npm run tauri build -- --config src-tauri/tauri.sidecar.conf.json`.

use std::process::{Child, Command, Stdio};
use std::sync::Mutex;

use tauri::Manager;

/// Kept alive for the app's lifetime; killed on exit so no orphan process is left
/// serving (or playing) audio in the background.
struct MusicSidecar(Mutex<Option<Child>>);

const MUSIC_PORT: u16 = 8787;

fn sidecar_path(app: &tauri::AppHandle) -> Option<std::path::PathBuf> {
  let dir = app.path().resource_dir().ok()?.join("music-server");
  let name = if cfg!(windows) { "onnx-music-server.exe" } else { "onnx-music-server" };
  let path = dir.join(name);
  if path.exists() {
    Some(path)
  } else {
    None
  }
}

fn start_sidecar(app: &tauri::AppHandle) -> Option<Child> {
  let exe = sidecar_path(app)?;
  let workdir = exe.parent()?.to_path_buf();
  let child = Command::new(&exe)
    .current_dir(&workdir)
    .env("HOST", "127.0.0.1")
    .env("PORT", MUSIC_PORT.to_string())
    .stdout(Stdio::null())
    .stderr(Stdio::null())
    .spawn()
    .map_err(|error| {
      eprintln!("[music] failed to start sidecar: {error}");
      error
    })
    .ok()?;
  println!("[music] sidecar started on 127.0.0.1:{MUSIC_PORT} (pid {})", child.id());
  Some(child)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  tauri::Builder::default()
    .setup(|app| {
      if cfg!(debug_assertions) {
        app.handle().plugin(
          tauri_plugin_log::Builder::default()
            .level(log::LevelFilter::Info)
            .build(),
        )?;
      }

      let child = start_sidecar(app.handle());
      let enabled = child.is_some();
      app.manage(MusicSidecar(Mutex::new(child)));

      // Tell the game where the sidecar is (or leave it off entirely).
      if enabled {
        let script = format!(
          "try {{ localStorage.setItem('abyssfire_music_server', 'http://127.0.0.1:{MUSIC_PORT}'); }} catch (e) {{}}"
        );
        if let Some(window) = app.get_webview_window("main") {
          let _ = window.eval(&script);
        }
      }
      Ok(())
    })
    .build(tauri::generate_context!())
    .expect("error while building tauri application")
    .run(|app, event| {
      if let tauri::RunEvent::ExitRequested { .. } | tauri::RunEvent::Exit = event {
        if let Some(state) = app.try_state::<MusicSidecar>() {
          if let Ok(mut guard) = state.0.lock() {
            if let Some(mut child) = guard.take() {
              println!("[music] stopping sidecar (pid {})", child.id());
              let _ = child.kill();
              let _ = child.wait();
            }
          }
        }
      }
    });
}
