//! S5 测试：search(FTS5 中文)/calendar/timeline/reminder/export/preview/diff_versions/stats + 性能基准(NFR-02)。

use tempfile::tempdir;
use xingji_lib::db;
use xingji_lib::models::{CreateTaskInput, Progress};
use xingji_lib::services::{
    calendar, config, diff, export, file, permission, preview, reminder, search, stats, task, topic,
    version, version_diff, workspace,
};
use xingji_lib::Connection;

fn setup() -> (Connection, std::path::PathBuf) {
    let conn = db::open_in_memory().unwrap();
    let root = tempdir().unwrap().keep();
    let snaps = tempdir().unwrap().keep();
    config::set_root(&conn, &root.to_string_lossy()).unwrap();
    config::set(&conn, config::KEY_SNAPSHOT_DIR, &snaps.to_string_lossy()).unwrap();
    (conn, root)
}

fn mk_task(conn: &Connection, topic_id: Option<i64>, title: &str, strategy: &str) -> xingji_lib::models::Task {
    task::create_task(conn, CreateTaskInput {
        title: title.into(), topic_id, folder_strategy: Some(strategy.into()), ..Default::default()
    }).unwrap().detail.task
}

fn scan(conn: &Connection, task_id: i64) {
    let mut p = |_: Progress| {};
    file::scan_workspace_sync(conn, task_id, &mut p, &|| false).unwrap();
}

// ===== search =====

#[test]
fn search_chinese_fulltext_and_access_state() {
    let (conn, root) = setup();
    let t = topic::create_topic(&conn, "专题A", None, None, None).unwrap();
    let task = task::create_task(&conn, CreateTaskInput {
        title: "编写报告".into(), topic_id: Some(t.id), requirement: Some("需要完成年度报告".into()),
        folder_strategy: Some("auto".into()), ..Default::default()
    }).unwrap().detail.task;
    let ws = workspace::primary_for_task(&conn, task.id).unwrap().unwrap().root_path;
    std::fs::write(std::path::Path::new(&ws).join("报告.txt"), "年度报告内容包含财务数据").unwrap();
    scan(&conn, task.id);

    // 授权根 → 文件可访问
    permission::grant_root(&conn, &root.to_string_lossy(), None, None, None).unwrap();
    let hits = search::search(&conn, "年度报告", None, None, None, None).unwrap();
    assert!(!hits.is_empty(), "中文 trigram 应召回");
    assert!(hits.iter().any(|h| h.kind == "task"), "任务要求应被索引");
    let file_hit = hits.iter().find(|h| h.kind == "file").expect("文件内容应被索引");
    assert_eq!(file_hit.access_state, "可访问");
    assert!(file_hit.snippet.contains("年度报告"), "snippet 含匹配片段");
    assert!(file_hit.path.is_some());

    // kinds 过滤
    let only_file = search::search(&conn, "年度报告", Some(&["file".to_string()]), None, None, None).unwrap();
    assert!(only_file.iter().all(|h| h.kind == "file"));
    // topicId 过滤
    let scoped = search::search(&conn, "年度报告", None, Some(t.id), None, None).unwrap();
    assert!(!scoped.is_empty());

    // 撤销 → 越权
    let grants = permission::list_authorized_roots(&conn).unwrap();
    permission::revoke_root(&conn, grants[0].id).unwrap();
    let hits2 = search::search(&conn, "年度报告", Some(&["file".to_string()]), None, None, None).unwrap();
    assert_eq!(hits2[0].access_state, "越权");

    // 文件缺失 → 缺失
    std::fs::remove_file(std::path::Path::new(&ws).join("报告.txt")).unwrap();
    search::index_file(&conn, file_hit.id).unwrap();
    let hits3 = search::search(&conn, "年度报告", Some(&["file".to_string()]), None, None, None).unwrap();
    assert_eq!(hits3[0].access_state, "缺失");
}

#[test]
fn search_short_query_like_fallback_and_version_note() {
    let (conn, _root) = setup();
    let t = topic::create_topic(&conn, "专题", None, None, None).unwrap();
    let task = mk_task(&conn, Some(t.id), "AB任务", "auto");
    let ws = workspace::primary_for_task(&conn, task.id).unwrap().unwrap().root_path;
    let fpath = std::path::Path::new(&ws).join("a.txt");
    std::fs::write(&fpath, "版本一内容").unwrap();
    scan(&conn, task.id);
    let fid = file::list_files(&conn, task.id, None, None, false).unwrap()[0].id;
    let doc = file::group_files(&conn, &[fid], None, Some("文档")).unwrap();
    let v = version::mark_version(&conn, doc.id, Some(fid), None, "V1", Some("关键里程碑说明"), None).unwrap();
    search::index_version(&conn, v.id).unwrap();

    // 短查询（<3 字符）走 LIKE 回退
    let hits = search::search(&conn, "AB", None, None, None, None).unwrap();
    assert!(hits.iter().any(|h| h.kind == "task"));
    // 版本说明被索引
    let vh = search::search(&conn, "里程碑", Some(&["version".to_string()]), None, None, None).unwrap();
    assert!(!vh.is_empty(), "版本说明应可检索");
}

// ===== calendar / timeline =====

#[test]
fn calendar_and_timeline() {
    let (conn, _root) = setup();
    let t = topic::create_topic(&conn, "专题", None, None, None).unwrap();
    let a = mk_task(&conn, Some(t.id), "有期任务", "none");
    let b = mk_task(&conn, Some(t.id), "无期任务", "none");
    conn.execute("UPDATE task SET start_at='2026-01-01', due_at='2026-01-10' WHERE id=?1", [a.id]).unwrap();
    let _ = b; // 无日期 → unplanned

    let cal = calendar::list_calendar(&conn, "2026-01-01", "2026-01-31").unwrap();
    assert_eq!(cal.len(), 1);
    assert_eq!(cal[0].id, a.id);
    assert!(calendar::list_calendar(&conn, "2026-02-01", "2026-02-28").unwrap().is_empty());

    let tl = calendar::list_timeline(&conn, Some(t.id)).unwrap();
    assert_eq!(tl.len(), 2);
    assert!(tl.iter().find(|x| x.id == a.id).unwrap().unplanned == false);
    assert!(tl.iter().find(|x| x.id == b.id).unwrap().unplanned);
}

// ===== reminder =====

#[test]
fn reminders_kinds_snooze_dismiss_and_config() {
    let (conn, _root) = setup();
    let today = chrono::Local::now().date_naive();
    let fmt = |d: chrono::NaiveDate| d.format("%Y-%m-%d").to_string();
    let overdue = mk_task(&conn, None, "超期", "none");
    let daily = mk_task(&conn, None, "按日", "none");
    let soon = mk_task(&conn, None, "临期", "none");
    let far = mk_task(&conn, None, "远期", "none");
    conn.execute("UPDATE task SET due_at=?1 WHERE id=?2", rusqlite::params![fmt(today - chrono::Duration::days(1)), overdue.id]).unwrap();
    conn.execute("UPDATE task SET due_at=?1 WHERE id=?2", rusqlite::params![fmt(today), daily.id]).unwrap();
    conn.execute("UPDATE task SET due_at=?1 WHERE id=?2", rusqlite::params![fmt(today + chrono::Duration::days(2)), soon.id]).unwrap();
    conn.execute("UPDATE task SET due_at=?1 WHERE id=?2", rusqlite::params![fmt(today + chrono::Duration::days(30)), far.id]).unwrap();

    let rs = reminder::list_reminders(&conn).unwrap();
    assert_eq!(rs.len(), 3, "远期不提醒");
    assert!(rs.iter().any(|r| r.task_id == overdue.id && r.kind == "overdue"));
    assert!(rs.iter().any(|r| r.task_id == daily.id && r.kind == "daily"));
    assert!(rs.iter().any(|r| r.task_id == soon.id && r.kind == "due_soon"));
    assert!(rs.iter().all(|r| r.due_at.as_deref().unwrap().len() == 10));

    // snooze（未来）→ 不返回
    let until = (chrono::Local::now() + chrono::Duration::days(1)).format("%Y-%m-%d %H:%M:%S").to_string();
    reminder::snooze_reminder(&conn, overdue.id, &until).unwrap();
    assert!(!reminder::list_reminders(&conn).unwrap().iter().any(|r| r.task_id == overdue.id));
    // dismiss → 不返回
    reminder::dismiss_reminder(&conn, daily.id).unwrap();
    assert!(!reminder::list_reminders(&conn).unwrap().iter().any(|r| r.task_id == daily.id));

    // 配置：关闭 → 空；dueSoonDays 持久化
    let cfg = config::set_reminder_config(&conn, Some(false), Some(5), Some(true)).unwrap();
    assert!(!cfg.reminder_enabled);
    assert_eq!(cfg.due_soon_days, 5);
    assert!(cfg.system_notifications);
    assert!(reminder::list_reminders(&conn).unwrap().is_empty());
}

// ===== export =====

#[test]
fn export_csv_and_xlsx() {
    let (conn, _root) = setup();
    let t = topic::create_topic(&conn, "专题", None, None, None).unwrap();
    let a = mk_task(&conn, Some(t.id), "导出任务甲", "none");
    conn.execute("UPDATE task SET due_at='2026-03-01', progress=60, completed_at='2026-02-28 10:00:00', status='已完成' WHERE id=?1", [a.id]).unwrap();
    let dest = tempdir().unwrap();

    let csv = export::export_tasks(&conn, Some(t.id), None, None, None, "csv", &dest.path().to_string_lossy()).unwrap();
    assert!(csv.path.ends_with(".csv"));
    assert!(std::path::Path::new(&csv.path).exists());
    let content = std::fs::read_to_string(&csv.path).unwrap();
    assert!(content.contains("导出任务甲"));
    assert!(content.contains("编号"));
    assert!(content.contains("60"));

    let xlsx = export::export_tasks(&conn, Some(t.id), None, None, None, "xlsx", &dest.path().to_string_lossy()).unwrap();
    assert!(xlsx.path.ends_with(".xlsx"));
    // 校验为合法 zip 且含 worksheet
    let f = std::fs::File::open(&xlsx.path).unwrap();
    let mut zip = zip::ZipArchive::new(f).unwrap();
    let names: Vec<String> = (0..zip.len()).map(|i| zip.by_index(i).unwrap().name().to_string()).collect();
    assert!(names.iter().any(|n| n == "xl/worksheets/sheet1.xml"));
    let mut sheet = String::new();
    use std::io::Read;
    zip.by_name("xl/worksheets/sheet1.xml").unwrap().read_to_string(&mut sheet).unwrap();
    assert!(sheet.contains("导出任务甲"));

    // destPath 须为目录
    assert!(export::export_tasks(&conn, None, None, None, None, "csv", "/nonexistent/dir").is_err());
}

// ===== preview =====

#[test]
fn preview_text_image_office() {
    let (conn, _root) = setup();
    let task = mk_task(&conn, None, "预览", "auto");
    let ws = workspace::primary_for_task(&conn, task.id).unwrap().unwrap().root_path;
    let w = std::path::Path::new(&ws);
    std::fs::write(w.join("t.txt"), "预览文本内容").unwrap();
    std::fs::write(w.join("i.png"), [0x89u8, 0x50, 0x4E, 0x47]).unwrap();
    std::fs::write(w.join("d.docx"), b"fake").unwrap();
    scan(&conn, task.id);
    let files = file::list_files(&conn, task.id, None, None, false).unwrap();
    let by_name = |n: &str| files.iter().find(|f| f.relative_path.ends_with(n)).unwrap().id;

    let tp = preview::preview_file(&conn, by_name("t.txt")).unwrap();
    assert_eq!(tp.kind, "text");
    assert_eq!(tp.text.as_deref(), Some("预览文本内容"));

    let ip = preview::preview_file(&conn, by_name("i.png")).unwrap();
    assert_eq!(ip.kind, "image");
    assert!(ip.url.as_deref().unwrap().starts_with("data:image/png;base64,"));

    let op = preview::preview_file(&conn, by_name("d.docx")).unwrap();
    assert_eq!(op.kind, "office");
    assert!(op.url.is_some());
}

// ===== diff_versions =====

#[test]
fn diff_versions_text_and_binary() {
    let (conn, _root) = setup();
    let task = mk_task(&conn, None, "对比", "auto");
    let ws = workspace::primary_for_task(&conn, task.id).unwrap().unwrap().root_path;
    let fpath = std::path::Path::new(&ws).join("c.txt");
    std::fs::write(&fpath, "第一行\n第二行").unwrap();
    scan(&conn, task.id);
    let fid = file::list_files(&conn, task.id, None, None, false).unwrap()[0].id;
    let doc = file::group_files(&conn, &[fid], None, Some("文档")).unwrap();
    let v1 = version::mark_version(&conn, doc.id, Some(fid), None, "V1", None, None).unwrap();
    std::fs::write(&fpath, "第一行\n第二行修改\n第三行").unwrap();
    let v2 = version::mark_version(&conn, doc.id, Some(fid), None, "V2", None, None).unwrap();

    let d = version_diff::diff_versions(&conn, v1.id, v2.id).unwrap();
    assert_eq!(d.kind, "text");
    assert!(!d.blocks.is_empty());
    assert!(d.blocks.iter().any(|b| b.kind == "added" || b.kind == "modified"));
    assert!(d.metadata.is_some());

    // 二进制
    let bpath = std::path::Path::new(&ws).join("c.bin");
    std::fs::write(&bpath, [1u8, 2, 3]).unwrap();
    scan(&conn, task.id);
    let bfid = file::list_files(&conn, task.id, None, None, false).unwrap().iter().find(|f| f.relative_path.ends_with("c.bin")).unwrap().id;
    let bdoc = file::group_files(&conn, &[bfid], None, Some("二进制")).unwrap();
    let b1 = version::mark_version(&conn, bdoc.id, Some(bfid), None, "B1", None, None).unwrap();
    std::fs::write(&bpath, [1u8, 2, 3, 4]).unwrap();
    let b2 = version::mark_version(&conn, bdoc.id, Some(bfid), None, "B2", None, None).unwrap();
    let bd = version_diff::diff_versions(&conn, b1.id, b2.id).unwrap();
    assert_eq!(bd.kind, "binary");
    assert!(bd.blocks.is_empty());
    assert!(bd.note.is_some());
    let m = bd.metadata.unwrap();
    assert_eq!(m.from.size, 3);
    assert_eq!(m.to.size, 4);
    assert!(!m.from.hash.is_empty());
}

// ===== stats =====

#[test]
fn stats_counts_and_completion_rate() {
    let (conn, _root) = setup();
    let t = topic::create_topic(&conn, "专题", None, None, None).unwrap();
    let ontime = mk_task(&conn, Some(t.id), "按期", "none");
    let late = mk_task(&conn, Some(t.id), "逾期完成", "none");
    let pending = mk_task(&conn, Some(t.id), "未完成逾期", "none");
    let nodue = mk_task(&conn, Some(t.id), "无时限", "none");
    let canceled = mk_task(&conn, Some(t.id), "已取消", "none");
    conn.execute("UPDATE task SET status='已完成', due_at='2026-01-10', completed_at='2026-01-09 10:00:00' WHERE id=?1", [ontime.id]).unwrap();
    conn.execute("UPDATE task SET status='已完成', due_at='2026-01-10', completed_at='2026-01-15 10:00:00' WHERE id=?1", [late.id]).unwrap();
    conn.execute("UPDATE task SET status='进行中', due_at='2020-01-01' WHERE id=?1", [pending.id]).unwrap();
    conn.execute("UPDATE task SET status='已取消' WHERE id=?1", [canceled.id]).unwrap();
    let _ = nodue;

    let s = stats::get_stats(&conn, None, None, Some(t.id)).unwrap();
    assert_eq!(s.by_status.get("已完成"), Some(&2));
    assert_eq!(s.by_status.get("已取消"), Some(&1));
    assert_eq!(s.completed_on_time, 1, "仅按期完成计");
    assert_eq!(s.overdue, 1, "未完成且超期");
    // 分母=有 dueAt 且未取消 = ontime,late,pending = 3；completionRate=1/3*100
    assert!((s.completion_rate - 100.0 / 3.0).abs() < 0.01, "rate={}", s.completion_rate);
    assert!(s.by_topic.iter().any(|x| x.topic_id == Some(t.id) && x.count == 5));
}

// ===== 性能基准（NFR-02：10000 文件 / 2000 任务，常用查询 P95≤500ms）=====

#[test]
fn perf_benchmark_p95_under_500ms() {
    let (conn, _root) = setup();
    let t = topic::create_topic(&conn, "基准专题", None, None, None).unwrap();
    // 批量插入 2000 任务 + 10000 文件（直接 SQL，聚焦查询性能）
    conn.execute("BEGIN", []).unwrap();
    for i in 0..2000 {
        conn.execute(
            "INSERT INTO task(code, topic_id, title, requirement, status, priority, due_at, progress) \
             VALUES (?1, ?2, ?3, ?4, '待办', '普通', '2026-06-01', 0)",
            rusqlite::params![format!("W-{i:04}"), t.id, format!("基准任务{i}"), format!("需求描述内容{i}年度报告")],
        ).unwrap();
    }
    let ws_id = {
        conn.execute("INSERT INTO workspace(task_id, root_path, mode, status) VALUES (1, '/bench', 'primary', 'active')", []).unwrap();
        conn.last_insert_rowid()
    };
    for i in 0..10000 {
        conn.execute(
            "INSERT INTO physical_file(workspace_id, relative_path, hash, size, state) VALUES (?1, ?2, ?3, 10, 'active')",
            rusqlite::params![ws_id, format!("01-任务要求/文件{i:05}.txt"), format!("hash{i}")],
        ).unwrap();
    }
    // 一个文档 + 200 版本（list_versions 基准）
    conn.execute("INSERT INTO document(task_id, title) VALUES (1, '基准文档')", []).unwrap();
    let doc_id = conn.last_insert_rowid();
    for i in 0..200 {
        let h = format!("vhash{i}");
        conn.execute("INSERT INTO snapshot_blob(hash, size, storage_path) VALUES (?1, 10, ?2)", rusqlite::params![h, format!("/bench/blob/{h}")]).unwrap();
        conn.execute("INSERT INTO version(document_id, blob_hash, kind, trigger) VALUES (?1, ?2, 'snapshot', 'scan')", rusqlite::params![doc_id, h]).unwrap();
    }
    conn.execute("COMMIT", []).unwrap();
    search::reindex_all(&conn).unwrap();

    let p95 = |mut samples: Vec<f64>| -> f64 {
        samples.sort_by(|a, b| a.partial_cmp(b).unwrap());
        let idx = ((samples.len() as f64 * 0.95).ceil() as usize).saturating_sub(1);
        samples[idx.min(samples.len() - 1)]
    };
    let bench = |f: &dyn Fn()| -> f64 {
        let mut v = Vec::new();
        for _ in 0..20 {
            let st = std::time::Instant::now();
            f();
            v.push(st.elapsed().as_secs_f64() * 1000.0);
        }
        p95(v)
    };

    let search_p95 = bench(&|| { search::search(&conn, "年度报告", None, None, None, None).unwrap(); });
    let tasks_p95 = bench(&|| { task::list_tasks(&conn, &xingji_lib::models::ListTasksInput::default()).unwrap(); });
    let stats_p95 = bench(&|| { stats::get_stats(&conn, None, None, None).unwrap(); });
    let cal_p95 = bench(&|| { calendar::list_calendar(&conn, "2026-01-01", "2026-12-31").unwrap(); });
    let files_p95 = bench(&|| { file::list_files(&conn, 1, None, None, false).unwrap(); });
    let versions_p95 = bench(&|| { version::list_versions(&conn, doc_id, None).unwrap(); });

    // EXPLAIN QUERY PLAN：验证关键查询走索引（无大表全扫描）
    let plan = |sql: &str| -> String {
        let mut stmt = conn.prepare(&format!("EXPLAIN QUERY PLAN {sql}")).unwrap();
        let rows = stmt.query_map([], |r| r.get::<_, String>(3)).unwrap();
        rows.filter_map(|r| r.ok()).collect::<Vec<_>>().join(" | ")
    };
    let files_plan = plan("SELECT pf.id FROM physical_file pf WHERE pf.workspace_id=1 AND pf.state='active' ORDER BY pf.relative_path");
    assert!(files_plan.contains("ix_physical_file_ws_state_path"), "list_files 应走覆盖索引：{files_plan}");
    assert!(!files_plan.contains("SCAN physical_file"), "list_files 不应全表扫描：{files_plan}");
    let ver_plan = plan("SELECT v.id FROM version v WHERE v.document_id=1 ORDER BY v.created_at DESC, v.id DESC");
    assert!(ver_plan.contains("ix_version_document"), "list_versions 应走索引：{ver_plan}");
    let sub_plan = plan("SELECT v.label FROM version v WHERE v.file_id=1 ORDER BY v.id DESC LIMIT 1");
    assert!(sub_plan.contains("ix_version_file"), "version.file_id 子查询应走索引：{sub_plan}");

    println!("P95(ms): search={search_p95:.1} list_tasks={tasks_p95:.1} stats={stats_p95:.1} calendar={cal_p95:.1} list_files={files_p95:.1} list_versions={versions_p95:.1}");
    assert!(search_p95 <= 500.0, "search P95 {search_p95}ms > 500ms");
    assert!(tasks_p95 <= 500.0, "list_tasks P95 {tasks_p95}ms > 500ms");
    assert!(stats_p95 <= 500.0, "stats P95 {stats_p95}ms > 500ms");
    assert!(cal_p95 <= 500.0, "calendar P95 {cal_p95}ms > 500ms");
    assert!(files_p95 <= 500.0, "list_files P95 {files_p95}ms > 500ms");
    assert!(versions_p95 <= 500.0, "list_versions P95 {versions_p95}ms > 500ms");
}

#[test]
fn diff_extract_text_reused_for_index() {
    // 确认 diff.rs 文本提取供索引复用
    assert_eq!(diff::extract_text("你好\n世界".as_bytes(), "txt").as_deref(), Some("你好\n世界"));
    assert!(diff::is_text_ext("docx"));
    assert!(!diff::is_text_ext("bin"));
}