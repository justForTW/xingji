use crate::models::{Progress, WatchStatus};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{channel, RecvTimeoutError, TryRecvError};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// 单路径静默稳定窗口：某路径最后一次事件后 5s 无新事件即可补扫。
/// 其他路径的持续写入只刷新自身计时，不阻塞已稳定路径。
const PATH_STABLE: Duration = Duration::from_millis(5000);
/// 无待处理事件时的最长阻塞等待；保证 stop 标志 / 新事件都能及时响应。
const IDLE_WAIT: Duration = Duration::from_millis(200);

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

        // V1.1 P1 #8：按路径独立 5s 稳定去抖；稳定后只补扫「受影响 root」，
        // 无路径信息（notify 无法给出路径 / 后端错误）才回退全部 watched_roots。
        let mut debouncer = WatchDebouncer::new(PATH_STABLE);
        while !self.stop_flag() {
            // 1) 非阻塞排空已到达的事件，刷新各自路径的稳定计时。
            let mut disconnected = false;
            loop {
                match rx.try_recv() {
                    Ok(Ok(ev)) => {
                        debouncer.note(&ev.paths, Instant::now());
                        let mut g = self.inner.lock().unwrap();
                        g.last_event_at = Some(now_str());
                        g.pending_rescan = true;
                    }
                    Ok(Err(_)) => {
                        // 监听后端报错（含事件溢出）：无法得知路径，保守回退全量补扫，避免漏扫。
                        debouncer.note_full(Instant::now());
                        let mut g = self.inner.lock().unwrap();
                        g.pending_rescan = true;
                    }
                    Err(TryRecvError::Empty) => break,
                    Err(TryRecvError::Disconnected) => {
                        disconnected = true;
                        break;
                    }
                }
            }
            if disconnected {
                break;
            }

            // 2) 取出已稳定的路径（按路径独立计时，互不阻塞），只补扫受影响 root。
            let due = debouncer.take_due(Instant::now());
            if due.all || !due.paths.is_empty() {
                // 读取最新监听根，涵盖运行中新绑定的目录。
                let roots_now = { self.inner.lock().unwrap().watched_roots.clone() };
                let targets = if due.all {
                    roots_now.clone()
                } else {
                    affected_roots(&roots_now, &due.paths)
                };
                if !targets.is_empty() {
                    self.rescan(&db_path, &targets, &due.paths, due.all, &app);
                }
                let mut g = self.inner.lock().unwrap();
                g.pending_rescan = !debouncer.is_empty();
                if !targets.is_empty() {
                    g.last_scan_at = Some(now_str());
                }
            }

            // 3) 等到下一个稳定点（最多 200ms，保证 stop / 新事件及时响应）。
            let wait = match debouncer.next_due() {
                Some(due_at) => due_at
                    .saturating_duration_since(Instant::now())
                    .min(IDLE_WAIT),
                None => IDLE_WAIT,
            };
            match rx.recv_timeout(wait) {
                Ok(Ok(ev)) => {
                    debouncer.note(&ev.paths, Instant::now());
                    let mut g = self.inner.lock().unwrap();
                    g.last_event_at = Some(now_str());
                    g.pending_rescan = true;
                }
                Ok(Err(_)) => {
                    debouncer.note_full(Instant::now());
                    let mut g = self.inner.lock().unwrap();
                    g.pending_rescan = true;
                }
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => break,
            }
        }
        // 结束时置 running=false 并释放 watcher。
        let mut g = self.inner.lock().unwrap();
        g.running = false;
        g.watcher = None;
    }

    /// 对每个工作目录执行一次补扫：受影响文件走逐文件增量，目录/根路径/无法判定回退全量。
    fn rescan(
        &self,
        db_path: &str,
        roots: &[String],
        paths: &[PathBuf],
        all: bool,
        app: &tauri::AppHandle,
    ) {
        for attempt in 0..3 {
            match rescan_once(db_path, roots, paths, all, app) {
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

/// 路径是否落在某个 watched root 下（按路径组件比较，`/ws/a` 不会误匹配 `/ws/ab`）。
/// macOS `/tmp`→`/private/tmp`、`/var`→`/private/var` 的符号链接差异：原始前缀不匹配时，
/// 再规范化路径/父目录做一次兜底比较（删除事件的路径可能已不存在，用父目录规范化兜底）。
fn path_under_root(path: &Path, root: &str) -> bool {
    let root_path = Path::new(root);
    if path.starts_with(root_path) {
        return true;
    }
    // 规范化兜底（含缺失尾部）：覆盖 macOS `/tmp`→`/private/tmp` 符号链接差异、
    // root 自身事件，以及父目录已删除的深层路径。
    match (
        crate::services::file::canonicalize_lenient(path),
        crate::services::file::canonicalize_lenient(root_path),
    ) {
        (Some(p), Some(r)) => p.starts_with(&r),
        _ => false,
    }
}

/// 纯函数：由 notify 事件路径计算「受影响 watched roots」。
/// - paths 为空（无路径信息）→ 回退全部 roots（全量补扫兜底）；
/// - 有路径 → 只返回存在前缀匹配的 root（按 roots 原顺序、去重）；
/// - 没有任何匹配 → 空（无需补扫）。
fn affected_roots(roots: &[String], paths: &[PathBuf]) -> Vec<String> {
    if paths.is_empty() {
        return roots.to_vec();
    }
    let mut out: Vec<String> = Vec::new();
    for r in roots {
        if out.iter().any(|x| x == r) {
            continue;
        }
        if paths.iter().any(|p| path_under_root(p, r)) {
            out.push(r.clone());
        }
    }
    out
}

/// 稳定后补扫计划（纯数据，便于单测）：
/// - `incremental`：逐文件增量（按 root 分组，组内全部路径均可安全增量）；
/// - `full`：回退 `scan_workspace_sync` 全量的 root（含目录/根路径/无法判定路径，或 due.all）。
#[derive(Debug, Default, PartialEq, Eq)]
struct RescanPlan {
    /// (root, 该 root 下可增量的稳定路径)；按 roots 顺序、路径去重排序。
    incremental: Vec<(String, Vec<PathBuf>)>,
    /// 需全量补扫的 root；按 roots 顺序，去重。
    full: Vec<String>,
}

/// 单条稳定路径的增量可行性判定（约定见 `scan_paths_sync` 文档）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum DuePathKind {
    /// 现存普通文件（是否隐藏/忽略/快照目录由 scan_paths_sync 跳过，不影响增量）。
    File,
    /// 磁盘上已不存在，但 DB 曾登记为文件 → 可增量标记 missing。
    DeletedFile,
    /// 目录 / 根路径 / 符号链接或特殊文件 / 元数据不可读 / 无 DB 记录的消失路径 → 回退全量。
    NeedsFull,
}

fn classify_due_path(
    path: &Path,
    root: &str,
    was_tracked: &dyn Fn(&str, &Path) -> bool,
) -> DuePathKind {
    let root_path = Path::new(root);
    // 根目录自身事件（或 root 的祖先）→ 回退全量。
    if path == root_path || root_path.starts_with(path) {
        return DuePathKind::NeedsFull;
    }
    match std::fs::symlink_metadata(path) {
        Ok(meta) if meta.file_type().is_file() => DuePathKind::File,
        // 目录（新增/删除/重命名）、符号链接、设备等 → 回退全量。
        Ok(_) => DuePathKind::NeedsFull,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            // 已删除路径：只有 DB 登记过（确认是文件而非被删目录）才可增量；
            // 递归删除目录可能只上报目录路径（DB 无该目录记录）→ 无法判定 → 全量兜底，
            // 否则目录内未单独上报的文件会漏标 missing。
            if was_tracked(root, path) {
                DuePathKind::DeletedFile
            } else {
                DuePathKind::NeedsFull
            }
        }
        // 无权限等：无法判定 → 全量。
        Err(_) => DuePathKind::NeedsFull,
    }
}

fn unique_roots(roots: &[String]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for r in roots {
        if !out.iter().any(|x| x == r) {
            out.push(r.clone());
        }
    }
    out
}

/// 纯函数：把稳定后的 due 工作分成「逐文件增量」与「回退全量」两类。
/// - `all=true`（`due.all`，无路径事件/监听错误）→ 所有 roots 全量；
/// - 否则按 `path_under_root` 把路径分到各 root（不匹配的路径忽略）；
/// - 组内只要有一条是目录 / 根路径 / 无法判定 → 整个 root 回退全量（宁可多扫，不可漏扫）；
/// - 组内全部为现存普通文件或 DB 已登记的已删除文件 → 该 root 走逐文件增量。
fn plan_rescan(
    roots: &[String],
    paths: &[PathBuf],
    all: bool,
    was_tracked: &dyn Fn(&str, &Path) -> bool,
) -> RescanPlan {
    let mut plan = RescanPlan::default();
    let unique = unique_roots(roots);
    if all {
        plan.full = unique;
        return plan;
    }
    for root in unique {
        let mut group: Vec<PathBuf> = paths
            .iter()
            .filter(|p| path_under_root(p, &root))
            .cloned()
            .collect();
        if group.is_empty() {
            continue;
        }
        let needs_full = group
            .iter()
            .any(|p| classify_due_path(p, &root, was_tracked) == DuePathKind::NeedsFull);
        if needs_full {
            plan.full.push(root);
        } else {
            group.sort();
            group.dedup();
            plan.incremental.push((root, group));
        }
    }
    plan
}

/// 一批已稳定的补扫工作：`paths` 为已稳定路径；`all=true` 表示无路径事件到期、回退全量补扫。
#[derive(Debug, Default, PartialEq, Eq)]
struct DueWork {
    paths: Vec<PathBuf>,
    all: bool,
}

/// 按路径独立计时的稳定去抖器（纯数据结构，不触碰 notify/DB，便于单测）。
/// 每个路径在最后一次事件后静默 `stable` 才到期；其他路径的持续写入只刷新自身计时，
/// 不会阻塞已稳定路径。无路径事件单独计时，到期回退全部 roots。
#[derive(Debug)]
struct WatchDebouncer {
    stable: Duration,
    /// 待补扫路径 → 该路径最近一次事件时间。
    paths: HashMap<PathBuf, Instant>,
    /// 无路径信息事件（需全量回退）的最近一次事件时间。
    full_since: Option<Instant>,
}

impl WatchDebouncer {
    fn new(stable: Duration) -> Self {
        Self { stable, paths: HashMap::new(), full_since: None }
    }

    /// 记录一次事件：有路径 → 刷新这些路径的计时；无路径 → 刷新全量兜底计时。
    fn note(&mut self, paths: &[PathBuf], now: Instant) {
        if paths.is_empty() {
            self.full_since = Some(now);
            return;
        }
        for p in paths {
            self.paths.insert(p.clone(), now);
        }
    }

    /// 记录一次「路径未知」事件（监听后端错误 / 事件溢出），按全量兜底计时。
    fn note_full(&mut self, now: Instant) {
        self.full_since = Some(now);
    }

    /// 最近一个到期的稳定点；无待处理 → None。
    fn next_due(&self) -> Option<Instant> {
        let mut due: Option<Instant> = self.full_since.map(|t| t + self.stable);
        for t in self.paths.values() {
            let d = *t + self.stable;
            due = Some(match due {
                Some(cur) => cur.min(d),
                None => d,
            });
        }
        due
    }

    /// 取出此刻已稳定的工作（并移除）；`all=true` 时全量补扫已覆盖全部已知路径，一并清空。
    fn take_due(&mut self, now: Instant) -> DueWork {
        let all = match self.full_since {
            Some(t) if t + self.stable <= now => {
                self.full_since = None;
                true
            }
            _ => false,
        };
        if all {
            self.paths.clear();
            return DueWork { paths: Vec::new(), all: true };
        }
        let mut due: Vec<PathBuf> = self
            .paths
            .iter()
            .filter(|(_, t)| **t + self.stable <= now)
            .map(|(p, _)| p.clone())
            .collect();
        due.sort();
        for p in &due {
            self.paths.remove(p);
        }
        DueWork { paths: due, all: false }
    }

    fn is_empty(&self) -> bool {
        self.paths.is_empty() && self.full_since.is_none()
    }
}

fn workspaces_for_root(
    conn: &rusqlite::Connection,
    root: &str,
) -> Result<Vec<(i64, i64)>, Box<dyn std::error::Error>> {
    let mut stmt = conn.prepare(
        "SELECT id, task_id FROM workspace WHERE root_path = ?1 AND mode = 'primary'",
    )?;
    let rows = stmt.query_map([root], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)))?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

fn emit_files_changed(app: &tauri::AppHandle, workspace_id: i64, task_id: i64) {
    use tauri::Emitter;
    let _ = app.emit(
        "files://changed",
        serde_json::json!({ "workspaceId": workspace_id, "taskId": task_id, "lastScanAt": now_str() }),
    );
}

fn rescan_once(
    db_path: &str,
    roots: &[String],
    paths: &[PathBuf],
    all: bool,
    app: &tauri::AppHandle,
) -> Result<(), Box<dyn std::error::Error>> {
    let conn = crate::db::open(std::path::Path::new(db_path))?;

    // 已删除路径是否曾登记为文件：DB 有 (root, rel) 的 physical_file 记录才算「已删除文件」，
    // 否则无法区分「新文件建后即删」与「被递归删除的目录」→ 交给 plan 回退全量。
    let was_tracked = |root: &str, p: &Path| -> bool {
        let Some(rel) = crate::services::file::rel_under_root(root, p) else {
            return false;
        };
        let has: rusqlite::Result<i64> = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM physical_file pf JOIN workspace w ON w.id = pf.workspace_id \
             WHERE w.root_path = ?1 AND w.mode = 'primary' AND pf.relative_path = ?2)",
            rusqlite::params![root, rel],
            |r| r.get(0),
        );
        matches!(has, Ok(1))
    };
    let plan = plan_rescan(roots, paths, all, &was_tracked);

    // 1) 逐文件增量：只处理受影响 root 的稳定文件路径，不重哈希未提及文件。
    for (root, root_paths) in &plan.incremental {
        let abs: Vec<String> = root_paths
            .iter()
            .map(|p| p.to_string_lossy().into_owned())
            .collect();
        for (workspace_id, task_id) in workspaces_for_root(&conn, root)? {
            let mut progress = |p: Progress| {
                let _ = p;
            };
            crate::services::file::scan_paths_sync(&conn, task_id, &abs, &mut progress, &|| false)?;
            // 补扫成功 → 通知前端实时刷新（自动版本）；轮询兜底
            emit_files_changed(app, workspace_id, task_id);
        }
    }

    // 2) 回退全量：目录/根路径/无法判定/`due.all`。
    for root in &plan.full {
        let workspaces = workspaces_for_root(&conn, root)?;
        for (workspace_id, task_id) in workspaces {
            let mut progress = |p: Progress| {
                let _ = p;
            };
            crate::services::file::scan_workspace_sync(&conn, task_id, &mut progress, &|| false)?;
            // 补扫成功 → 通知前端实时刷新（自动版本）；轮询兜底
            emit_files_changed(app, workspace_id, task_id);
        }
    }
    // V1.1 P0 #1：补扫可能自动入队变更总结（record_snapshot → maybe_auto_enqueue）。
    // 常驻 Worker 会周期消费；这里再触发一次异步 pump（不阻塞监听线程、全局锁串行），
    // 让保存后无需等下一轮轮询或手动扫描即可自动总结。
    crate::services::summary::spawn_pump_once(db_path.to_string());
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

    fn p(s: &str) -> PathBuf {
        PathBuf::from(s)
    }

    fn text_roots(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| s.to_string()).collect()
    }

    // ===== 受影响 root 计算（纯函数）=====

    #[test]
    fn affected_roots_only_returns_matching_roots() {
        let roots = text_roots(&["/ws/a", "/ws/ab", "/ws/c"]);
        // /ws/ab 下的文件不能误匹配 /ws/a（按路径组件比较）
        let got = affected_roots(&roots, &[p("/ws/ab/doc.txt"), p("/ws/a/sub/x.md")]);
        assert_eq!(got, vec!["/ws/a".to_string(), "/ws/ab".to_string()]);
    }

    #[test]
    fn affected_roots_matches_root_directory_event_and_dedupes() {
        let roots = text_roots(&["/ws/a", "/ws/a", "/ws/b"]);
        assert_eq!(affected_roots(&roots, &[p("/ws/a")]), vec!["/ws/a".to_string()]);
        // 同一 root 多个路径只补扫一次
        assert_eq!(
            affected_roots(&roots, &[p("/ws/a/1.txt"), p("/ws/a/2.txt")]),
            vec!["/ws/a".to_string()]
        );
    }

    #[test]
    fn affected_roots_falls_back_to_all_without_paths() {
        let roots = text_roots(&["/ws/a", "/ws/c"]);
        assert_eq!(affected_roots(&roots, &[]), roots);
    }

    #[test]
    fn affected_roots_empties_for_unrelated_paths() {
        let roots = text_roots(&["/ws/a"]);
        assert!(affected_roots(&roots, &[p("/other/ws/a/x")]).is_empty());
        assert!(affected_roots(&roots, &[p("/ws/abc")]).is_empty());
        assert!(affected_roots(&roots, &[p("/ws/abc/def.txt")]).is_empty());
    }

    #[test]
    fn path_under_root_handles_symlinked_paths() {
        // macOS 的 tempdir 可能在 /var（符号链接到 /private/var）；规范化兜底必须能匹配。
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().to_string_lossy().to_string();
        let canonical_file = dir.path().canonicalize().unwrap().join("x.txt");
        assert!(path_under_root(&canonical_file, &root));
        assert!(!path_under_root(&p("/definitely/not/under/this-root/x.txt"), &root));
    }

    // ===== 按路径独立稳定去抖（纯数据结构）=====

    #[test]
    fn debouncer_processes_stable_path_without_blocking_on_other_paths() {
        let mut d = WatchDebouncer::new(PATH_STABLE);
        let t0 = Instant::now();
        d.note(&[p("/ws/a/stable.txt")], t0);
        // 另一路径持续写入：每次只刷新它自己的计时
        d.note(&[p("/ws/a/busy.txt")], t0 + Duration::from_millis(3000));
        d.note(&[p("/ws/a/busy.txt")], t0 + Duration::from_millis(4500));
        d.note(&[p("/ws/a/busy.txt")], t0 + Duration::from_millis(5000));
        // t0+5s：stable.txt 已稳定（5s 无新事件），busy.txt 仍未稳定 → 前者先补扫
        let due = d.take_due(t0 + Duration::from_millis(5000));
        assert_eq!(
            due,
            DueWork { paths: vec![p("/ws/a/stable.txt")], all: false }
        );
        assert!(!d.is_empty());
        let due2 = d.take_due(t0 + Duration::from_millis(10000));
        assert_eq!(
            due2,
            DueWork { paths: vec![p("/ws/a/busy.txt")], all: false }
        );
        assert!(d.is_empty());
    }

    #[test]
    fn debouncer_resets_timer_on_new_event_for_same_path() {
        let mut d = WatchDebouncer::new(PATH_STABLE);
        let t0 = Instant::now();
        d.note(&[p("/ws/a/f.txt")], t0);
        d.note(&[p("/ws/a/f.txt")], t0 + Duration::from_millis(3000));
        // 原定 t0+5s 不应到期，新稳定点为 t0+8s
        assert!(d.take_due(t0 + Duration::from_millis(5000)).paths.is_empty());
        assert_eq!(d.next_due(), Some(t0 + Duration::from_millis(8000)));
        let due = d.take_due(t0 + Duration::from_millis(8000));
        assert_eq!(due.paths, vec![p("/ws/a/f.txt")]);
        assert!(d.is_empty());
    }

    #[test]
    fn debouncer_falls_back_to_all_for_pathless_events() {
        let mut d = WatchDebouncer::new(PATH_STABLE);
        let t0 = Instant::now();
        d.note(&[p("/ws/a/f.txt")], t0);
        d.note(&[], t0 + Duration::from_millis(1000)); // 无路径事件
        // t0+5s：仅路径事件到期；无路径事件未到期（t0+6s）
        let due = d.take_due(t0 + Duration::from_millis(5000));
        assert!(!due.all);
        assert_eq!(due.paths, vec![p("/ws/a/f.txt")]);
        // t0+6s：无路径事件到期 → 回退全量
        let due2 = d.take_due(t0 + Duration::from_millis(6000));
        assert!(due2.all);
        assert!(due2.paths.is_empty());
        assert!(d.is_empty());
    }

    #[test]
    fn debouncer_all_due_clears_pending_paths() {
        let mut d = WatchDebouncer::new(PATH_STABLE);
        let t0 = Instant::now();
        d.note(&[], t0);
        d.note(&[p("/ws/a/f.txt")], t0 + Duration::from_millis(2000));
        let due = d.take_due(t0 + Duration::from_millis(5000));
        assert!(due.all);
        assert!(d.is_empty(), "全量补扫已覆盖该路径，不应再触发重复补扫");
    }

    #[test]
    fn debouncer_next_due_is_earliest_path() {
        let mut d = WatchDebouncer::new(PATH_STABLE);
        let t0 = Instant::now();
        d.note(&[p("/ws/a/f1.txt")], t0);
        d.note(&[p("/ws/a/f2.txt")], t0 + Duration::from_millis(2000));
        assert_eq!(d.next_due(), Some(t0 + Duration::from_millis(5000)));
        d.take_due(t0 + Duration::from_millis(5000));
        assert_eq!(d.next_due(), Some(t0 + Duration::from_millis(7000)));
        assert!(WatchDebouncer::new(PATH_STABLE).next_due().is_none());
    }

    // ===== 稳定后补扫计划：逐文件增量 vs 回退全量（纯函数 + 临时目录）=====

    fn root_str(dir: &tempfile::TempDir) -> String {
        dir.path().to_string_lossy().into_owned()
    }

    #[test]
    fn plan_rescan_groups_existing_files_by_root_for_incremental() {
        let a = tempfile::tempdir().unwrap();
        let b = tempfile::tempdir().unwrap();
        let a1 = a.path().join("01-任务要求").join("甲.txt");
        std::fs::create_dir_all(a1.parent().unwrap()).unwrap();
        std::fs::write(&a1, "甲").unwrap();
        let a2 = a.path().join("03-过程材料").join("乙.txt");
        std::fs::create_dir_all(a2.parent().unwrap()).unwrap();
        std::fs::write(&a2, "乙").unwrap();
        let b1 = b.path().join("丙.txt");
        std::fs::write(&b1, "丙").unwrap();
        let roots = vec![root_str(&a), root_str(&b)];
        let paths = vec![a2.clone(), b1.clone(), a1.clone(), a2.clone()];
        let plan = plan_rescan(&roots, &paths, false, &|_, _| false);
        assert_eq!(
            plan,
            RescanPlan {
                incremental: vec![
                    (roots[0].clone(), vec![a1, a2]),
                    (roots[1].clone(), vec![b1]),
                ],
                full: vec![],
            }
        );

        // 不匹配任何 root 的路径被忽略，不触发补扫
        let plan2 = plan_rescan(&roots, &[p("/other/place/x.txt")], false, &|_, _| false);
        assert_eq!(plan2, RescanPlan::default());
    }

    #[test]
    fn plan_rescan_falls_back_whole_root_on_directory_or_root_event() {
        let a = tempfile::tempdir().unwrap();
        let b = tempfile::tempdir().unwrap();
        let fa = a.path().join("文件.txt");
        std::fs::write(&fa, "x").unwrap();
        let fb = b.path().join("文件.txt");
        std::fs::write(&fb, "x").unwrap();
        let sub = a.path().join("新增目录");
        std::fs::create_dir(&sub).unwrap();
        let roots = vec![root_str(&a), root_str(&b)];

        // root a 同时有文件与目录事件 → a 回退全量；root b 仍走逐文件增量
        let plan = plan_rescan(
            &roots,
            &[fa.clone(), sub.clone(), fb.clone()],
            false,
            &|_, _| false,
        );
        assert_eq!(plan.full, vec![roots[0].clone()]);
        assert_eq!(plan.incremental, vec![(roots[1].clone(), vec![fb.clone()])]);

        // root 自身事件（根目录事件）→ 该 root 全量
        let plan_root = plan_rescan(
            &roots,
            &[a.path().to_path_buf(), fb.clone()],
            false,
            &|_, _| false,
        );
        assert_eq!(plan_root.full, vec![roots[0].clone()]);
        assert_eq!(plan_root.incremental, vec![(roots[1].clone(), vec![fb.clone()])]);

        // 已删除目录路径（不在磁盘、DB 无记录）→ 无法判定 → 全量
        let plan_dir_gone = plan_rescan(&roots, &[sub.clone()], false, &|_, _| false);
        assert_eq!(plan_dir_gone.full, vec![roots[0].clone()]);
        assert!(plan_dir_gone.incremental.is_empty());
    }

    #[test]
    fn plan_rescan_deleted_path_incremental_only_when_tracked() {
        let a = tempfile::tempdir().unwrap();
        let roots = vec![root_str(&a)];
        let gone = a.path().join("已删除.txt");
        // DB 曾登记 → 已删除文件 → 增量
        let tracked = |_r: &str, x: &Path| x == gone;
        let plan = plan_rescan(&roots, &[gone.clone()], false, &tracked);
        assert_eq!(plan.incremental, vec![(roots[0].clone(), vec![gone.clone()])]);
        assert!(plan.full.is_empty());
        // DB 无记录 → 无法判定（可能是被删目录）→ 全量
        let plan_unknown = plan_rescan(&roots, &[gone.clone()], false, &|_, _| false);
        assert_eq!(plan_unknown.full, roots);
        assert!(plan_unknown.incremental.is_empty());
    }

    #[test]
    fn plan_rescan_all_falls_back_to_full_for_every_root() {
        let a = tempfile::tempdir().unwrap();
        let b = tempfile::tempdir().unwrap();
        let fa = a.path().join("文件.txt");
        std::fs::write(&fa, "x").unwrap();
        let roots = vec![root_str(&a), root_str(&b), root_str(&a)];
        let plan = plan_rescan(&roots, &[fa], true, &|_, _| false);
        assert_eq!(plan.full, vec![root_str(&a), root_str(&b)]);
        assert!(plan.incremental.is_empty());
    }
}
