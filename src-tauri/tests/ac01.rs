//! AC-01 服务级集成测试：tempfile 根目录 + auto 建目录 + 看板按状态计数一致。

use tempfile::tempdir;
use xingji_lib::db;
use xingji_lib::models::{CreateTaskInput, ListTasksInput};
use xingji_lib::services::{config, task, topic};

#[test]
fn ac01_auto_workspace_and_board_consistency() {
    let dir = tempdir().unwrap();
    let root = dir.path().join("root");
    let conn = db::open_in_memory().unwrap();

    // 1. 设置根目录
    config::set_root(&conn, &root.to_string_lossy()).unwrap();

    // 2. 建专题
    let topic = topic::create_topic(&conn, "测试专题", None, None, None).unwrap();

    // 3. create_task folderStrategy=auto → 4 个标准子目录 + workspace 记录
    let out = task::create_task(
        &conn,
        CreateTaskInput {
            title: "周报".into(),
            topic_id: Some(topic.id),
            folder_strategy: Some("auto".into()),
            ..Default::default()
        },
    )
    .unwrap();
    assert!(out.warning.is_none(), "auto 建目录不应有 warning：{:?}", out.warning);
    let ws = out.detail.workspace.as_ref().expect("应有 workspace 记录");
    let ws_path = std::path::Path::new(&ws.root_path);
    for sub in ["01-任务要求", "02-参考资料", "03-过程材料", "04-正式成果"] {
        assert!(ws_path.join(sub).exists(), "缺少标准子目录 {sub}");
    }

    // 4. list_tasks 与 get_task 一致
    let all = task::list_tasks(&conn, &ListTasksInput::default()).unwrap();
    assert_eq!(all.len(), 1);
    let detail = task::get_task(&conn, out.detail.task.id).unwrap();
    assert_eq!(detail.task.code, all[0].code);
    assert_eq!(detail.task.title, "周报");
    assert!(detail.workspace.is_some());

    // 5. 再建两个任务并流转状态，验证看板按状态计数一致
    let t2 = task::create_task(
        &conn,
        CreateTaskInput {
            title: "评审".into(),
            folder_strategy: Some("none".into()),
            ..Default::default()
        },
    )
    .unwrap()
    .detail
    .task;
    let t3 = task::create_task(
        &conn,
        CreateTaskInput {
            title: "复盘".into(),
            folder_strategy: Some("none".into()),
            ..Default::default()
        },
    )
    .unwrap()
    .detail
    .task;

    // t2 → 进行中；t3 → 已完成（无子任务，门禁通过）
    task::transition_task(&conn, t2.id, "进行中", None).unwrap();
    task::transition_task(&conn, t3.id, "进行中", None).unwrap();
    task::transition_task(&conn, t3.id, "待验收", None).unwrap();
    task::transition_task(&conn, t3.id, "已完成", None).unwrap();

    let todo_count = task::list_tasks(
        &conn,
        &ListTasksInput {
            status: Some("待办".into()),
            top_level: Some(true),
            ..Default::default()
        },
    )
    .unwrap()
    .len();
    let doing_count = task::list_tasks(
        &conn,
        &ListTasksInput {
            status: Some("进行中".into()),
            top_level: Some(true),
            ..Default::default()
        },
    )
    .unwrap()
    .len();
    let done_count = task::list_tasks(
        &conn,
        &ListTasksInput {
            status: Some("已完成".into()),
            top_level: Some(true),
            ..Default::default()
        },
    )
    .unwrap()
    .len();

    // t1(周报) 待办, t2(评审) 进行中, t3(复盘) 已完成
    assert_eq!(todo_count, 1);
    assert_eq!(doing_count, 1);
    assert_eq!(done_count, 1);
}