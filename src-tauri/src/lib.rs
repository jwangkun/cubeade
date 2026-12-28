use std::fs;
use std::io::{Read, Write};
use std::net::{TcpStream};
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};
use tauri::Manager;

const DAEMON_PORT: u16 = 47800;
const DAEMON_URL: &str = "http://127.0.0.1:47800/";

fn http_get(path: &str) -> Option<String> {
    let hostport = "127.0.0.1:47800";
    let full = if path.starts_with('/') {
        path.to_string()
    } else {
        format!("/{}", path)
    };
    let addr = hostport
        .parse::<std::net::SocketAddr>()
        .ok()?;
    let mut stream = TcpStream::connect_timeout(&addr, Duration::from_millis(400)).ok()?;
    let _ = stream.set_read_timeout(Some(Duration::from_millis(600)));
    let req = format!(
        "GET {} HTTP/1.1\r\nHost: {}\r\nConnection: close\r\n\r\n",
        full, hostport
    );
    if stream
        .write_all(req.as_bytes())
        .is_err_and(|_| true)
    {
        return None;
    }
    let mut buf = [0u8; 4096];
    let mut all: Vec<u8> = Vec::new();
    loop {
        match stream.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => all.extend_from_slice(&buf[..n]),
            Err(_) => break,
        }
        if all.len() > 65536 {
            break;
        }
    }
    Some(String::from_utf8_lossy(&all).to_string())
}

fn daemon_healthy() -> bool {
    http_get("/api/health").map(|body| body.contains("\"ok\":true")).unwrap_or(false)
}

/// True when the running daemon predates the current app build (no `"apiVersion":2`).
fn daemon_outdated() -> bool {
    match http_get("/api/health") {
        Some(body) => !body.contains("\"apiVersion\":2"),
        None => false,
    }
}

fn home_dir() -> String {
    std::env::var("HOME")
        .or_else(|_| std::env::var("USERPROFILE"))
        .unwrap_or_default()
}

/// Kill the daemon started by an older app/CLI build so the new one can respawn.
fn kill_stale_daemon() {
    let home = home_dir();
    if home.is_empty() {
        return;
    }
    let info = match fs::read_to_string(format!("{home}/.cubeade/daemon.json")) {
        Ok(t) => t,
        Err(_) => return,
    };
    let pid: u32 = info
        .split('"')
        .skip_while(|x| *x != "pid")
        .nth(5)
        .and_then(|s| s.parse().ok())
        .unwrap_or(0);
    if pid > 1 {
        #[cfg(unix)]
        {
            let _ = Command::new("kill").args(["-TERM", &pid.to_string()]).output();
        }
        #[cfg(windows)]
        {
            let _ = Command::new("taskkill")
                .args(["/PID", &pid.to_string(), "/F"])
                .output();
        }
    }
}

fn find_node() -> Option<PathBuf> {
    let exe = if cfg!(windows) { "node.exe" } else { "node" };
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(p) = option_env!("CUBEADE_NODE") {
        candidates.push(PathBuf::from(p));
    }
    if let Ok(path) = std::env::var("PATH") {
        for dir in std::env::split_paths(&path) {
            candidates.push(dir.join(exe));
        }
    }
    let home = home_dir();
    for p in [
        format!("{home}/.local/bin/{exe}"),
        format!("{home}/.hermes/node/bin/{exe}"),
        format!("/opt/homebrew/bin/{exe}"),
        format!("/usr/local/bin/{exe}"),
        format!("/usr/bin/{exe}"),
        format!("C:/Program Files/nodejs/{exe}"),
    ] {
        candidates.push(PathBuf::from(p));
    }
    candidates.into_iter().find(|p| p.is_file())
}

/// Locate dist/cli/index.js: bundled resources first, then the repo checkout (dev).
fn cli_entry(app: &tauri::AppHandle) -> Option<PathBuf> {
    if let Ok(res) = app.path().resource_dir() {
        let p = res.join("app").join("dist").join("cli").join("index.js");
        if p.is_file() {
            return Some(p);
        }
    }
    let dev = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("dist")
        .join("cli")
        .join("index.js");
    if dev.is_file() {
        return dev.canonicalize().ok();
    }
    None
}

fn spawn_daemon(node: PathBuf, cli: PathBuf) {
    let app_root = cli
        .parent()
        .and_then(|p| p.parent())
        .and_then(|p| p.parent())
        .map(|p| p.to_path_buf());
    let home = home_dir();
    let log_dir = PathBuf::from(&home).join(".cubeade");
    let _ = fs::create_dir_all(&log_dir);
    let log = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(log_dir.join("daemon.log"))
        .ok();

    let mut cmd = Command::new(node);
    cmd.arg(&cli).arg("serve");
    if let Some(root) = app_root {
        cmd.current_dir(root);
    }
    if let Some(f) = log {
        if let Ok(err) = f.try_clone() {
            cmd.stdout(Stdio::from(f)).stderr(Stdio::from(err));
        }
    } else {
        cmd.stdout(Stdio::null()).stderr(Stdio::null());
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        unsafe {
            cmd.pre_exec(|| {
                extern "C" {
                    fn setsid() -> i32;
                }
                setsid();
                Ok(())
            });
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let _ = cmd.spawn();
}

fn ensure_daemon(app: &tauri::AppHandle) -> bool {
    if daemon_healthy() && !daemon_outdated() {
        return true;
    }
    if daemon_healthy() {
        kill_stale_daemon();
        let start = Instant::now();
        while start.elapsed() < Duration::from_secs(4) && daemon_healthy() {
            std::thread::sleep(Duration::from_millis(100));
        }
    }
    if let (Some(node), Some(cli)) = (find_node(), cli_entry(app)) {
        spawn_daemon(node, cli);
    }
    let start = Instant::now();
    while start.elapsed() < Duration::from_secs(15) {
        if daemon_healthy() {
            return true;
        }
        std::thread::sleep(Duration::from_millis(150));
    }
    false
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let _ = ensure_daemon(app.handle());
            let url: tauri::Url = DAEMON_URL.parse().expect("valid daemon url");
            tauri::WebviewWindowBuilder::new(app, "main", tauri::WebviewUrl::External(url))
                .title("CubeADE")
                .inner_size(960.0, 860.0)
                .min_inner_size(620.0, 600.0)
                .resizable(true)
                .build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running cubeade");
}
