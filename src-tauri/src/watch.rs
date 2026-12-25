use crate::models::{Progress, WatchStatus};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{channel, RecvTimeoutError};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

fn now_str() -> String {
    chrono::Utc::now().format("%Y-%m-%d %H:%M:%S").to_string()
}

#[derive(Default)]
struct WatchInner {
    running: bool,
    watched_roots: Vec<String>,
    last_event_at: Option<String>,
    pending_rescan: bool,
    last_scan_at: Option<String>,
}

/// 文件监听管理：notify 监听已绑定主目录；事件去抖(500ms)+静默稳定(5s)后触发补扫。
#[derive(Clone, Default)]
pub struct WatchManager {
    inner: Arc<Mutex<WatchInner>>,
    stop: Arc<AtomicBool>,
}

impl WatchManager {
    pub fn status(&self) -> WatchStatus {
        let g = self.inner.lock().unwrap();
        WatchStatus {
            running: g.running,
            watched_roots: g.watched_roots.clone(),
            last_event_at: g.last_event_at.clone(),
            pending_rescan: g.pending_rescan,
            last_scan_at: g.last_scan_at.clone(),
        }
    }

    /// 启动 watcher 线程（幂等：已运行则忽略）。db_path 用于补扫时开独立连接。
    pub fn start(&self, roots: Vec<String>, db_path: String) {
        {
            let mut g = self.inner.lock().unwrap();
            if g.running {
                return;
            }
            g.watched_roots = roots.clone();
        }
        self.stop.store(false, Ordering::Relaxed);
        let mgr = self.clone();
        let db_path = db_path;
        std::thread::spawn(move || mgr.run(roots, db_path));
    }

    /// 停止监听（供后续关闭/换根时调用；当前由进程退出自然释放）。
    #[allow(dead_code)]
    pub fn stop(&self) {
        self.stop.store(true, Ordering::Relaxed);
        let mut g = self.inner.lock().unwrap();
        g.running = false;
    }

    fn stop_flag(&self) -> bool {
        self.stop.load(Ordering::Relaxed)
    }

    fn run(&self, roots: Vec<String>, db_path: String) {
        let (tx, rx) = channel::<notify::Result<notify::Event>>();
        let mut watcher = match notify::recommended_watcher(move |res| {
            let _ = tx.send(res);
        }) {
            Ok(w) => w,
            Err(e) => {
                let mut g = self.inner.lock().unwrap();
                g.running = false;
                g.pending_rescan = true;
                let _ = e;
                return;
            }
        };
        for r in &roots {
            let _ = notify::Watcher::watch(&mut watcher, std::path::Path::new(r), notify::RecursiveMode::Recursive);
        }
        {
            let mut g = self.inner.lock().unwrap();
            g.running = true;
        }

        while !self.stop_flag() {
            let first = match rx.recv_timeout(Duration::from_millis(200)) {
                Ok(Ok(_ev)) => true,
                Ok(Err(_)) => false,
                Err(RecvTimeoutError::Timeout) => continue,
                Err(RecvTimeoutError::Disconnected) => break,
            };
            if !first {
                continue;
            }
            {
                let mut g = self.inner.lock().unwrap();
                g.last_event_at = Some(now_str());
                g.pending_rescan = true;
            }
            // 去抖：吞掉 500ms 内后续事件
            let deadline = Instant::now() + Duration::from_millis(500);
            while Instant::now() < deadline {
                let left = deadline.saturating_duration_since(Instant::now());
                let _ = rx.recv_timeout(left);
            }
            // 稳定：再观察 5s，期间无新事件才判定稳定
            let mut quiet = true;
            let quiet_end = Instant::now() + Duration::from_millis(5000);
            while Instant::now() < quiet_end {
                let left = quiet_end.saturating_duration_since(Instant::now());
                if rx.recv_timeout(left).is_ok() {
                    quiet = false;
                }
            }
            if !quiet {
                continue; // 仍在变动，重新去抖
            }
            // 锁定重试 + 补扫
            self.rescan(&db_path, &roots);
            {
                let mut g = self.inner.lock().unwrap();
                g.pending_rescan = false;
                g.last_scan_at = Some(now_str());
            }
        }
            // 结束时置 running=false
            let mut g = self.inner.lock().unwrap();
            g.running = false;
    }

    /// 对每个工作目录执行一次补扫（复用 scan_workspace 逻辑）。
    fn rescan(&self, db_path: &str, roots: &[String]) {
        for attempt in 0..3 {
            match rescan_once(db_path, roots) {
                Ok(()) => return,
                Err(e) => {
                    if attempt == 2 {
                        let _ = e;
                    } else {
                        std::thread::sleep(Duration::from_millis(500));
                    }
                }
            }
        }
    }
}

fn rescan_once(db_path: &str, roots: &[String]) -> Result<(), Box<dyn std::error::Error>> {
    let conn = crate::db::open(std::path::Path::new(db_path))?;
    for root in roots {
        let tasks: Vec<i64> = {
            let mut stmt = conn.prepare(
                "SELECT task_id FROM workspace WHERE root_path = ?1 AND mode = 'primary'",
            )?;
            let rows = stmt.query_map([root], |r| r.get::<_, i64>(0))?;
            rows.collect::<rusqlite::Result<Vec<_>>>()?
        };
        for task_id in tasks {
            let mut progress = |p: Progress| {
                let _ = p;
                // watcher 内部补扫无需对外推送进度；如需可在此发事件。
            };
            crate::services::file::scan_workspace_sync(&conn, task_id, &mut progress, &|| false)?;
        }
    }
    Ok(())
}