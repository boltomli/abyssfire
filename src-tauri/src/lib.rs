// Abyssfire desktop shell.
//
// The game itself is the normal Vite build (`dist/`) — this shell only adds one
// thing: if a packaged music sidecar is shipped next to the app, start it and
// point the webview at it via the same `abyssfire_music_server` localStorage key
// the browser build uses. Without the sidecar the app boots exactly as before
// (procedural score, no network).
//
// Two sidecar flavours are supported:
//
//   MRT  resources/music-server/onnx-music-server[.exe]   (self-contained)
//   ACE  resources/music-server/server.mjs + resources/node/node[.exe]
//        + resources/acemusic/acemusic[.exe]              (the built-in form)
//
// The ACE flavour is the local ACE Music V1 Flash engine
// (docs/plans/2026-12-13-ace-builtin.md): the shell points the sidecar at the
// `acemusic` program and asks it to release the service before the app exits,
// so no model stays resident after the game closes.
//
// Sidecar build: `node tools/mrt-desktop-embed/package.mjs` then
// `npm run tauri build -- --config src-tauri/tauri.sidecar.conf.json`.
// ACE build:    `node tools/ace-desktop-embed/package.mjs` then
// `npm run tauri build -- --config src-tauri/tauri.ace.conf.json`.

use std::io::{Read, Write};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::Duration;

use tauri::Manager;

/// Kept alive for the app's lifetime; killed on exit so no orphan process is left
/// serving (or playing) audio in the background.
struct MusicSidecar {
  child: Mutex<Option<Child>>,
  /// The `acemusic` program, when the ACE flavour is bundled.
  ace_binary: Mutex<Option<PathBuf>>,
}

const MUSIC_PORT: u16 = 8787;
/// Where the ACE service listens (it moves to the next free port when taken).
const ACE_PORT: u16 = 23765;

fn is_windows() -> bool {
  cfg!(windows)
}

fn resource_dir(app: &tauri::AppHandle) -> Option<PathBuf> {
  app.path().resource_dir().ok()
}

/// The packaged MRT server: a self-contained executable.
fn packaged_sidecar(app: &tauri::AppHandle) -> Option<PathBuf> {
  let dir = resource_dir(app)?.join("music-server");
  let name = if is_windows() { "onnx-music-server.exe" } else { "onnx-music-server" };
  let path = dir.join(name);
  if path.exists() { Some(path) } else { None }
}

/// The ACE flavour: our Node sidecar (it drives the ACE service).
fn node_sidecar(app: &tauri::AppHandle) -> Option<(PathBuf, PathBuf)> {
  let resources = resource_dir(app)?;
  let script = resources.join("music-server").join("server.mjs");
  let node = resources.join("node").join(if is_windows() { "node.exe" } else { "node" });
  if script.exists() && node.exists() { Some((node, script)) } else { None }
}

/// The `acemusic` program: bundled with the app, pointed at by the
/// environment, or already installed on this machine.
fn acemusic_binary(app: &tauri::AppHandle) -> Option<PathBuf> {
  if let Ok(custom) = std::env::var("ACEMUSIC_BIN") {
    let path = PathBuf::from(custom);
    if path.exists() { return Some(path); }
  }
  if let Some(resources) = resource_dir(app) {
    let name = if is_windows() { "acemusic.exe" } else { "acemusic" };
    let bundled = resources.join("acemusic").join(name);
    if bundled.exists() { return Some(bundled); }
  }
  let name = if is_windows() { "acemusic.exe" } else { "acemusic" };
  let path = std::env::var("PATH").ok()?;
  for dir in path.split(if is_windows() { ";" } else { ":" }) {
    if dir.is_empty() { continue; }
    let candidate = PathBuf::from(dir).join(name);
    if candidate.exists() { return Some(candidate); }
  }
  None
}

/// Starts the music sidecar. Returns the child and the ACE program (if any).
fn start_sidecar(app: &tauri::AppHandle) -> (Option<Child>, Option<PathBuf>) {
  // The MRT flavour: a self-contained executable.
  if let Some(exe) = packaged_sidecar(app) {
    let Some(workdir) = exe.parent().map(|dir| dir.to_path_buf()) else {
      return (None, None);
    };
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
      .ok();
    if let Some(child) = &child {
      println!("[music] sidecar started on 127.0.0.1:{MUSIC_PORT} (pid {})", child.id());
    }
    return (child, None);
  }

  // The ACE flavour: our Node sidecar, pointed at the ACE program.
  let Some((node, script)) = node_sidecar(app) else {
    return (None, None);
  };
  let Some(workdir) = script.parent().map(|dir| dir.to_path_buf()) else {
    return (None, None);
  };
  let ace = acemusic_binary(app);
  let mut command = Command::new(&node);
  command
    .arg(&script)
    .arg("--ace")
    .current_dir(&workdir)
    .env("HOST", "127.0.0.1")
    .env("PORT", MUSIC_PORT.to_string())
    // The resources folder may be read-only, so the takes are cached in the
    // user's temp directory instead.
    .env("MRT_CACHE_DIR", std::env::temp_dir().join("abyssfire-music-cache"))
    .stdout(Stdio::null())
    .stderr(Stdio::null());
  if let Some(binary) = &ace {
    command
      .env("ACEMUSIC_BIN", binary)
      .env("ACE_URL", format!("http://127.0.0.1:{ACE_PORT}"))
      .env("ACE_AUTOSTART", "1");
  }
  let child = command
    .spawn()
    .map_err(|error| {
      eprintln!("[music] failed to start the ACE sidecar: {error}");
      error
    })
    .ok();
  if let Some(child) = &child {
    println!(
      "[music] ACE sidecar started on 127.0.0.1:{MUSIC_PORT} (pid {}) — program: {}",
      child.id(),
      ace.as_ref().map(|p| p.display().to_string()).unwrap_or_else(|| "not installed".into()),
    );
  }
  (child, ace)
}

/// A tiny HTTP POST (no dependencies): the shell asks the sidecar to release
/// the ACE service before the app exits.
fn http_post(base: &str, path: &str) -> bool {
  let rest = base.strip_prefix("http://").unwrap_or(base);
  let (host, port) = match rest.split_once(':') {
    Some((host, port)) => (host, port.parse::<u16>().unwrap_or(80)),
    None => (rest, 80),
  };
  let address = format!("{host}:{port}");
  let mut stream = match TcpStream::connect(&address) {
    Ok(stream) => stream,
    Err(error) => {
      eprintln!("[music] could not reach {address}: {error}");
      return false;
    }
  };
  let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));
  let request = format!(
    "POST {path} HTTP/1.0\r\nHost: {address}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
  );
  if stream.write_all(request.as_bytes()).is_err() {
    return false;
  }
  let mut response = String::new();
  let _ = stream.read_to_string(&mut response);
  response.starts_with("HTTP/1.0 200") || response.starts_with("HTTP/1.1 200")
}

/// Last resort: stop the ACE service through the program itself.
fn stop_ace_program(binary: Option<&PathBuf>) {
  let Some(binary) = binary else { return; };
  let _ = Command::new(binary)
    .arg("service")
    .arg("stop")
    .stdout(Stdio::null())
    .stderr(Stdio::null())
    .status();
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

      let (child, ace) = start_sidecar(app.handle());
      let enabled = child.is_some();
      app.manage(MusicSidecar {
        child: Mutex::new(child),
        ace_binary: Mutex::new(ace.clone()),
      });

      // Tell the game where the sidecar is (or leave it off entirely).
      if enabled {
        let mut script = format!(
          "try {{ localStorage.setItem('abyssfire_music_server', 'http://127.0.0.1:{MUSIC_PORT}'); }} catch (e) {{}}"
        );
        // The ACE flavour defaults to the ACE bed pack; the game falls back to
        // the shipped MRT pack when that pack was never built.
        if ace.is_some() {
          script.push_str(
            "try { localStorage.setItem('abyssfire_bgm_pack', 'ace'); } catch (e) {}",
          );
        }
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
          // The ACE service lives in the sidecar; ask it to release the models
          // before the sidecar goes away.
          let ace = state.ace_binary.lock().ok().and_then(|value| value.clone());
          if ace.is_some()
            && !http_post(&format!("http://127.0.0.1:{MUSIC_PORT}"), "/ace/stop")
          {
            stop_ace_program(ace.as_ref());
          }
          if let Ok(mut guard) = state.child.lock() {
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

/// The path of a program inside a resource folder (kept for the packagers).
#[allow(dead_code)]
fn resource_program(dir: &Path, name: &str) -> PathBuf {
  dir.join(if is_windows() { format!("{name}.exe") } else { name.to_string() })
}
