//! v0.5.3 Windows 真机回归：前端用 `root + "/" + relativePath` 拼出混合分隔符路径
//! （Windows canonical root 形如 `\\?\D:\...\2027提案`，相对路径为 `/` 分隔）。
//! verbatim 路径不把 `/` 当分隔符：必须在 Rust 入口归一化，否则 open_path 报「路径不存在」。
//! macOS 上这些路径天然合法，本测试在 Windows CI 上才真正有区分度。

use tempfile::tempdir;
use xingji_lib::db;
use xingji_lib::models::{ChatScope, CreateTaskInput};
use xingji_lib::services::{config, file, permission, task, workspace};
use xingji_lib::Connection;

fn setup() -> (Connection, std::path::PathBuf) {
    let conn = db::open_in_memory().unwrap();
    let root = tempdir().unwrap().keep();
    let snaps = tempdir().unwrap().keep();
    config::set_root(&conn, &root.to_string_lossy()).unwrap();
    config::set(&conn, config::KEY_SNAPSHOT_DIR, &snaps.to_string_lossy()).unwrap();
    (conn, root)
}

fn mixed_path(root: &str, rel: &str) -> String {
    // 与旧前端一致的拼法：root 尾部去掉分隔符后固定加 `/`（Windows 下成为 verbatim 混合路径）
    format!("{}/{}", root.trim_end_matches(['/', '\\']), rel)
}

#[test]
fn mixed_separator_paths_are_accepted_by_open_precondition_and_scope() {
    let (conn, _root) = setup();
    let t = task::create_task(
        &conn,
        CreateTaskInput { title: "混合分隔符回归".into(), folder_strategy: Some("auto".into()), ..Default::default() },
    )
    .unwrap()
    .detail
    .task;
    let ws = workspace::primary_for_task(&conn, t.id).unwrap().unwrap();
    // check_path / AI 工具层按授权根 ∩ scope 校验，先授权任务工作根。
    permission::grant_root(&conn, &ws.root_path, None, None, None).unwrap();

    let a = file::create_file(&conn, t.id, Some("03-过程材料"), "汇报-罗鹏.pptx", Some("A")).unwrap();
    let b = file::create_file(&conn, t.id, Some("03-过程材料"), "附件.pptx", Some("B")).unwrap();
    assert_eq!(a.relative_path, "03-过程材料/汇报-罗鹏.pptx", "relative_path 统一为 /");

    // 模拟前端 open_file / openInLocal 的混合路径
    let mixed = mixed_path(&ws.root_path, &a.relative_path);
    assert!(mixed.contains("/03-过程材料/"), "测试输入应为混合分隔符：{mixed}");

    // 1) open_path 的前置校验：修复前 Windows canonicalize 会失败 → 「路径不存在」
    assert!(
        workspace::is_path_allowed(&conn, &mixed).unwrap(),
        "open_path 前置校验应接受 `\\\\?\\...\\dir/file` 混合路径"
    );
    // 2) 通用 check_path 同样归一化
    assert!(permission::check_path(&conn, &mixed).is_ok(), "check_path 应接受混合路径");
    // 3) AI 文件级 scope（paths）也要能解析混合路径，并真实限制到所选文件
    let scope = ChatScope {
        kind: "paths".into(),
        paths: Some(vec![mixed.clone()]),
        ..Default::default()
    };
    let filter = permission::ScopeFilter::from_scope(&conn, Some(&scope)).unwrap();
    // 测试自身构造 canonical 路径需用原生分隔符（Windows 的 std canonicalize 同样不认 verbatim 混合 `/`；
    // 被测代码入口的归一化已在上面 is_path_allowed/check_path/ScopeFilter 验证）。
    let native = |rel: &str| {
        mixed_path(&ws.root_path, rel).replace('/', &std::path::MAIN_SEPARATOR.to_string())
    };
    let canon_a = std::fs::canonicalize(native(&a.relative_path)).unwrap();
    let canon_b = std::fs::canonicalize(native(&b.relative_path)).unwrap();
    assert!(filter.allows_path(&conn, &canon_a), "选中的文件应在 scope 内");
    assert!(!filter.allows_path(&conn, &canon_b), "未选中的兄弟文件应被拒绝");
    assert!(filter.allows_task(&conn, t.id), "所属任务仍应可见（task_touches_paths）");
}
