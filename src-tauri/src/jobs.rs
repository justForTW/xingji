use crate::models::{JobInfo, JobStatus, ProgressEvent};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

pub struct Job {
    pub id: String,
    pub kind: String,
    pub status: JobStatus,
    pub result: Option<serde_json::Value>,
    pub error_code: Option<String>,
    pub message: Option<String>,
    pub cancel: Arc<AtomicBool>,
}

/// S2 作业存储在进程内（重启补扫兜底）。
#[derive(Clone, Default)]
pub struct JobRegistry(pub Arc<Mutex<HashMap<String, Job>>>);

static COUNTER: AtomicU64 = AtomicU64::new(0);

fn new_job_id() -> String {
    let n = COUNTER.fetch_add(1, Ordering::Relaxed) + 1;
    format!("job-{n}")
}

impl JobRegistry {
    pub fn register(&self, kind: &str) -> String {
        let id = new_job_id();
        let mut map = self.0.lock().unwrap();
        map.insert(
            id.clone(),
            Job {
                id: id.clone(),
                kind: kind.to_string(),
                status: JobStatus::Running,
                result: None,
                error_code: None,
                message: None,
                cancel: Arc::new(AtomicBool::new(false)),
            },
        );
        id
    }

    pub fn get(&self, id: &str) -> Option<JobInfo> {
        let map = self.0.lock().unwrap();
        map.get(id).map(|j| JobInfo {
            job_id: j.id.clone(),
            kind: j.kind.clone(),
            status: j.status,
            result: j.result.clone(),
            error_code: j.error_code.clone(),
            message: j.message.clone(),
        })
    }

    pub fn finish(&self, id: &str, result: Option<serde_json::Value>) {
        let mut map = self.0.lock().unwrap();
        if let Some(j) = map.get_mut(id) {
            j.status = JobStatus::Completed;
            j.result = result;
        }
    }

    pub fn fail(&self, id: &str, error_code: &str, message: String) {
        let mut map = self.0.lock().unwrap();
        if let Some(j) = map.get_mut(id) {
            j.status = JobStatus::Failed;
            j.error_code = Some(error_code.to_string());
            j.message = Some(message);
        }
    }

    pub fn mark_cancelled(&self, id: &str) {
        let mut map = self.0.lock().unwrap();
        if let Some(j) = map.get_mut(id) {
            j.status = JobStatus::Cancelled;
        }
    }

    /// 请求取消；返回 false 表示任务不存在或已结束。
    pub fn cancel(&self, id: &str) -> bool {
        let map = self.0.lock().unwrap();
        match map.get(id) {
            Some(j) if j.status == JobStatus::Running => {
                j.cancel.store(true, Ordering::Relaxed);
                true
            }
            _ => false,
        }
    }

    pub fn is_cancelled(&self, id: &str) -> bool {
        let map = self.0.lock().unwrap();
        map.get(id)
            .map(|j| j.cancel.load(Ordering::Relaxed))
            .unwrap_or(false)
    }
}

/// 经 tauri Emitter 推送 `job://progress` 事件。
pub fn emit_progress(app: &tauri::AppHandle, ev: &ProgressEvent) {
    use tauri::Emitter;
    let _ = app.emit("job://progress", ev);
}