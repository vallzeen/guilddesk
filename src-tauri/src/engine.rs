use std::{
    fs::{self, OpenOptions},
    io::{self, Read, Write},
    net::{SocketAddr, TcpStream},
    process::{Child, Command, Stdio},
    sync::Mutex,
    thread,
    time::{Duration, Instant},
};
use tauri::Manager;

const ENGINE_ADDRESS: &str = "127.0.0.1:47821";
pub struct EngineState(pub Mutex<Option<ManagedEngine>>);

fn node_path(path: std::path::PathBuf) -> std::path::PathBuf {
    #[cfg(windows)]
    {
        use std::path::{Component, PathBuf, Prefix};
        let mut components = path.components();
        if let Some(Component::Prefix(prefix)) = components.next() {
            // Node 24 tidak dapat me-resolve entry point dengan prefix verbatim Windows.
            let root = match prefix.kind() {
                Prefix::VerbatimDisk(drive) => Some(PathBuf::from(format!("{}:\\", drive as char))),
                Prefix::VerbatimUNC(server, share) => {
                    let mut root = PathBuf::from(r"\\");
                    root.push(server);
                    root.push(share);
                    Some(root)
                }
                _ => None,
            };
            if let Some(mut root) = root {
                root.extend(components);
                return root;
            }
        }
    }
    path
}

// Hanya proses yang dibuat aplikasi ini dimiliki dan dihentikan oleh guard.
pub struct ManagedEngine {
    child: Child,
    #[cfg(windows)]
    job: Option<windows_job::Job>,
}

fn engine_running() -> io::Result<bool> {
    let address: SocketAddr = ENGINE_ADDRESS.parse().unwrap();
    engine_running_at(address)
}

fn engine_running_at(address: SocketAddr) -> io::Result<bool> {
    let mut stream = match TcpStream::connect_timeout(&address, Duration::from_millis(300)) {
        Ok(stream) => stream,
        // Windows dapat menunda penolakan loopback melewati batas connect_timeout.
        Err(error)
            if matches!(
                error.kind(),
                io::ErrorKind::ConnectionRefused | io::ErrorKind::TimedOut
            ) =>
        {
            return Ok(false);
        }
        Err(error) => return Err(error),
    };
    stream.set_read_timeout(Some(Duration::from_millis(800)))?;
    stream.set_write_timeout(Some(Duration::from_millis(800)))?;
    stream
        .write_all(b"GET /health HTTP/1.0\r\nHost: 127.0.0.1:47821\r\nConnection: close\r\n\r\n")?;
    let mut response = String::new();
    stream.take(8192).read_to_string(&mut response)?;
    let (headers, body) = response.split_once("\r\n\r\n").unwrap_or_default();
    let healthy = headers
        .lines()
        .next()
        .is_some_and(|line| line.contains(" 200 "))
        && serde_json::from_str::<serde_json::Value>(body).is_ok_and(|value| value["ok"] == true);
    if !healthy {
        return Err(io::Error::other(
            "Port 47821 dipakai layanan lain atau engine belum sehat. Tutup layanan tersebut lalu buka GuildDesk kembali.",
        ));
    }
    Ok(true)
}

pub fn start(app: &tauri::App) -> Result<Option<ManagedEngine>, Box<dyn std::error::Error>> {
    if engine_running()? {
        return Ok(None);
    }
    let data_dir = match std::env::var_os("GUILDDESK_DATA_DIR") {
        Some(path) => std::path::PathBuf::from(path),
        None => app.path().data_dir()?.join("GuildDesk"),
    };
    if !data_dir.is_absolute() {
        return Err("GUILDDESK_DATA_DIR harus berupa path absolut.".into());
    }
    fs::create_dir_all(&data_dir)?;
    let resources = node_path(app.path().resource_dir()?.join("engine"));
    let log = OpenOptions::new()
        .create(true)
        .append(true)
        .open(data_dir.join("engine.log"))?;
    let mut command = Command::new(resources.join("node.exe"));
    command
        .arg(resources.join("app").join("engine").join("index.js"))
        .current_dir(&data_dir)
        .env("NODE_ENV", "production")
        .env("GUILDDESK_DATA_DIR", &data_dir)
        .env("GUILDDESK_MANAGED", "1")
        .env_remove("NODE_OPTIONS")
        .env_remove("NODE_PATH")
        .stdin(Stdio::piped())
        .stdout(Stdio::from(log.try_clone()?))
        .stderr(Stdio::from(log));
    // Runtime bawaan juga tersedia bagi tool terminal engine.
    let mut paths = vec![resources.clone()];
    if let Some(path) = std::env::var_os("PATH") {
        paths.extend(std::env::split_paths(&path));
    }
    command.env("PATH", std::env::join_paths(paths)?);
    hide_console(&mut command);
    let child = command.spawn()?;
    let mut managed = ManagedEngine {
        child,
        #[cfg(windows)]
        job: None,
    };
    #[cfg(windows)]
    {
        managed.job = Some(windows_job::Job::assign(&managed.child)?);
    }
    // Kegagalan awal dilaporkan melalui dialog; UI tetap memiliki retry untuk startup normal.
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        if let Some(status) = managed.child.try_wait()? {
            return Err(format!(
                "Engine berhenti saat startup ({status}). Lihat {}.",
                data_dir.join("engine.log").display()
            )
            .into());
        }
        match engine_running() {
            Ok(true) => return Ok(Some(managed)),
            Ok(false) => {}
            Err(error) if Instant::now() >= deadline => return Err(error.into()),
            Err(_) => {}
        }
        if Instant::now() >= deadline {
            return Err(format!(
                "Engine tidak siap dalam 10 detik. Lihat {}.",
                data_dir.join("engine.log").display()
            )
            .into());
        }
        thread::sleep(Duration::from_millis(100));
    }
}

impl Drop for ManagedEngine {
    fn drop(&mut self) {
        if let Some(mut stdin) = self.child.stdin.take() {
            let _ = stdin.write_all(b"shutdown\n");
        }
        let deadline = Instant::now() + Duration::from_secs(3);
        while matches!(self.child.try_wait(), Ok(None)) && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(50));
        }
        // Job Object menutup seluruh pohon proses, termasuk turunan yang masih hidup setelah Node selesai.
        #[cfg(windows)]
        drop(self.job.take());
        if matches!(self.child.try_wait(), Ok(None)) {
            if let Err(error) = self.child.kill() {
                eprintln!("Gagal menghentikan engine: {error}");
            }
        }
        if let Err(error) = self.child.wait() {
            eprintln!("Gagal menunggu engine berhenti: {error}");
        }
    }
}

pub fn stop(app: &tauri::AppHandle) {
    if let Some(state) = app.try_state::<EngineState>() {
        match state.0.lock() {
            Ok(mut child) => drop(child.take()),
            Err(error) => eprintln!("Gagal mengakses state engine saat shutdown: {error}"),
        }
    }
}

fn hide_console(command: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    #[cfg(not(windows))]
    let _ = command;
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader};

    #[test]
    fn absent_listener_is_not_a_startup_error() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        drop(listener);
        assert!(!engine_running_at(address).unwrap());
    }

    #[test]
    fn node_accepts_canonical_resource_entry_path() {
        let resources = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/engine");
        let entry = fs::canonicalize(resources.join("app/engine/index.js")).unwrap();
        let mut command = Command::new(resources.join("node.exe"));
        command.arg("--check").arg(node_path(entry));
        hide_console(&mut command);
        let output = command.output().unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
    }

    #[test]
    fn shutdown_reaps_descendants_after_parent_exits_cleanly() {
        let node =
            std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/engine/node.exe");
        assert!(
            node.is_file(),
            "Jalankan npm run desktop:prepare sebelum tes Rust."
        );
        let script = r#"
            const {spawn} = require('node:child_process');
            spawn(process.execPath, ['-e', `
                const server = require('node:net').createServer();
                server.listen(0, '127.0.0.1', () => console.log(server.address().port));
            `], {stdio: ['ignore', 'inherit', 'ignore']});
            process.stdin.resume();
            process.stdin.once('data', () => process.exit(0));
        "#;
        let mut command = Command::new(node);
        command
            .args(["-e", script])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped());
        hide_console(&mut command);
        let child = command.spawn().unwrap();
        let mut managed = ManagedEngine { child, job: None };
        managed.job = Some(windows_job::Job::assign(&managed.child).unwrap());
        let mut port = String::new();
        BufReader::new(managed.child.stdout.take().unwrap())
            .read_line(&mut port)
            .unwrap();
        let address: SocketAddr = format!("127.0.0.1:{}", port.trim()).parse().unwrap();
        assert!(TcpStream::connect_timeout(&address, Duration::from_millis(500)).is_ok());
        drop(managed);
        let deadline = Instant::now() + Duration::from_secs(2);
        while TcpStream::connect_timeout(&address, Duration::from_millis(100)).is_ok() {
            assert!(
                Instant::now() < deadline,
                "Proses turunan masih hidup setelah shutdown."
            );
            thread::sleep(Duration::from_millis(20));
        }
    }
}

#[cfg(windows)]
mod windows_job {
    use super::*;
    use std::{ffi::c_void, mem::size_of, os::windows::io::AsRawHandle};

    #[repr(C)]
    #[derive(Default)]
    struct BasicLimits {
        process_time: i64,
        job_time: i64,
        flags: u32,
        min_working_set: usize,
        max_working_set: usize,
        active_process_limit: u32,
        affinity: usize,
        priority: u32,
        scheduling: u32,
    }

    #[repr(C)]
    #[derive(Default)]
    struct ExtendedLimits {
        basic: BasicLimits,
        io_counters: [u64; 6],
        process_memory: usize,
        job_memory: usize,
        peak_process_memory: usize,
        peak_job_memory: usize,
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn CreateJobObjectW(attributes: *const c_void, name: *const u16) -> *mut c_void;
        fn SetInformationJobObject(
            job: *mut c_void,
            class: i32,
            info: *const c_void,
            length: u32,
        ) -> i32;
        fn AssignProcessToJobObject(job: *mut c_void, process: *mut c_void) -> i32;
        fn CloseHandle(handle: *mut c_void) -> i32;
    }

    // Handle dimiliki guard ini; tidak pernah digunakan kembali setelah Drop.
    pub struct Job(isize);
    impl Job {
        pub fn assign(child: &Child) -> io::Result<Self> {
            // SAFETY: parameter null membuat Job Object tanpa nama dengan security default.
            let handle = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
            if handle.is_null() {
                return Err(io::Error::last_os_error());
            }
            let job = Self(handle as isize);
            let mut limits = ExtendedLimits::default();
            limits.basic.flags = 0x2000; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
            // SAFETY: layout repr(C) sesuai JOBOBJECT_EXTENDED_LIMIT_INFORMATION Windows SDK;
            // child serta handle job masih hidup sepanjang pemanggilan.
            unsafe {
                if SetInformationJobObject(
                    handle,
                    9,
                    &limits as *const _ as *const c_void,
                    size_of::<ExtendedLimits>() as u32,
                ) == 0
                    || AssignProcessToJobObject(handle, child.as_raw_handle()) == 0
                {
                    return Err(io::Error::last_os_error());
                }
            }
            Ok(job)
        }
    }
    impl Drop for Job {
        fn drop(&mut self) {
            // SAFETY: satu-satunya pemilik handle; penutupan membunuh seluruh anggota job.
            if unsafe { CloseHandle(self.0 as *mut c_void) } == 0 {
                eprintln!(
                    "Gagal menutup Job Object engine: {}",
                    io::Error::last_os_error()
                );
            }
        }
    }
}
