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
    /// 运行中的 notify watcher；动态追加根目录时使用。
    watcher: Option<notify::RecommendedWatcher>,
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

    /// 启动 watcher 线程（幂等：已运行则忽略）。db_path 用于补扫时开独立连接；
    /// app 用于补扫成功后 emit "files://changed"（前端实时刷新自动版本）。
    pub fn start(&self, roots: Vec<String>, db_path: String, app: tauri::AppHandle) {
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
        std::thread::spawn(move || mgr.run(roots, db_path, app));
    }

    /// 动态把新的任务目录纳入监听（新建任务/绑定目录后调用）。
    /// 运行中立即 watch 并加入补扫根；未运行则并入待监听根。
    pub fn add_roots(&self, roots: Vec<String>) {
        let mut g = self.inner.lock().unwrap();
        for r in roots {
            if r.trim().is_empty() || g.watched_roots.iter().any(|x| x == &r) {
                continue;
            }
            if let Some(w) = g.watcher.as_mut() {
                let _ = notify::Watcher::watch(
                    w,
                    std::path::Path::new(&r),
                    notify::RecursiveMode::Recursive,
                );
            }
            g.watched_roots.push(r);
        }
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

    fn run(&self, roots: Vec<String>, db_path: String, app: tauri::AppHandle) {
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
            g.watcher = Some(watcher);
        }

        while !self.stop_flag() {
            // 等待首个事件
            match rx.recv_timeout(Duration::from_millis(200)) {
                Ok(Ok(_)) => {}
                Ok(Err(_)) => continue,
                Err(RecvTimeoutError::Timeout) => continue,
                Err(RecvTimeoutError::Disconnected) => break,
            }
            {
                let mut g = self.inner.lock().unwrap();
                g.last_event_at = Some(now_str());
                g.pending_rescan = true;
            }
            // 稳定判定：去抖 500ms + 静默 5s，期间每次新事件重置静默窗口；
            // 直到连续 5s 无新事件才视为保存稳定并补扫。
            // （旧实现遇到静默期内新事件会直接 continue 等待新事件，保存结束后事件不再来 → 永不补扫）
            let mut stable = false;
            while !self.stop_flag() {
                // 去抖：吞掉 500ms 内后续事件
                let debounce_end = Instant::now() + Duration::from_millis(500);
                while Instant::now() < debounce_end {
                    let left = debounce_end.saturating_duration_since(Instant::now());
                    if rx.recv_timeout(left).is_err() {
                        break;
                    }
                }
                // 静默窗口：5s 内无事件 → 稳定
                match rx.recv_timeout(Duration::from_millis(5000)) {
                    Ok(Ok(_)) | Ok(Err(_)) => {
                        // 仍在变动：刷新事件时间并继续等待下一轮稳定
                        let mut g = self.inner.lock().unwrap();
                        g.last_event_at = Some(now_str());
                        continue;
                    }
                    Err(RecvTimeoutError::Timeout) => {
                        stable = true;
                        break;
                    }
                    Err(RecvTimeoutError::Disconnected) => break,
                }
            }
            if !stable {
                continue;
            }
            // 锁定重试 + 补扫（读取最新监听根，涵盖运行中新绑定的目录）
            let roots_now = {
                let g = self.inner.lock().unwrap();
                g.watched_roots.clone()
            };
            self.rescan(&db_path, &roots_now, &app);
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
    fn rescan(&self, db_path: &str, roots: &[String], app: &tauri::AppHandle) {
        for attempt in 0..3 {
            match rescan_once(db_path, roots, app) {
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

fn rescan_once(db_path: &str, roots: &[String], app: &tauri::AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    use tauri::Emitter;
    let conn = crate::db::open(std::path::Path::new(db_path))?;
    for root in roots {
        let workspaces: Vec<(i64, i64)> = {
            let mut stmt = conn.prepare(
                "SELECT id, task_id FROM workspace WHERE root_path = ?1 AND mode = 'primary'",
            )?;
            let rows = stmt.query_map([root], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)))?;
            rows.collect::<rusqlite::Result<Vec<_>>>()?
        };
        for (workspace_id, task_id) in workspaces {
            let mut progress = |p: Progress| {
                let _ = p;
            };
            crate::services::file::scan_workspace_sync(&conn, task_id, &mut progress, &|| false)?;
            // 补扫成功 → 通知前端实时刷新（自动版本）；轮询兜底
            let last_scan_at = now_str();
            let _ = app.emit(
                "files://changed",
                serde_json::json!({ "workspaceId": workspace_id, "taskId": task_id, "lastScanAt": last_scan_at }),
            );
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn add_roots_appends_unique_roots() {
        let mgr = WatchManager::default();
        mgr.add_roots(vec!["/tmp/ws-a".into(), "/tmp/ws-b".into()]);
        mgr.add_roots(vec!["/tmp/ws-a".into(), "/tmp/ws-c".into(), "  ".into()]);
        let status = mgr.status();
        assert_eq!(
            status.watched_roots,
            vec![
                "/tmp/ws-a".to_string(),
                "/tmp/ws-b".to_string(),
                "/tmp/ws-c".to_string()
            ]
        );
    }
}
