use crate::error::{AppError, Result};
use std::collections::HashMap;
use std::sync::Mutex;

const SERVICE: &str = "xingji";

/// 测试钩子：启用后凭据存于进程内内存，避免触碰真实系统钥匙串。
/// 生产不调用（默认走 keyring）。多次调用仅首次初始化，避免并行测试相互清空。
static MOCK: Mutex<Option<HashMap<String, String>>> = Mutex::new(None);

pub fn enable_mock() {
    let mut g = MOCK.lock().unwrap();
    if g.is_none() {
        *g = Some(HashMap::new());
    }
}

fn with_mock<T>(f: impl FnOnce(&mut HashMap<String, String>) -> T) -> Option<T> {
    let mut g = MOCK.lock().unwrap();
    g.as_mut().map(f)
}

fn entry(ref_id: &str) -> Result<keyring::Entry> {
    keyring::Entry::new(SERVICE, ref_id)
        .map_err(|e| AppError::Internal(format!("钥匙串初始化失败：{e}")))
}

/// 写入系统钥匙串；DB 仅存 ref，不存明文。
pub fn store(ref_id: &str, secret: &str) -> Result<()> {
    if with_mock(|m| {
        m.insert(ref_id.to_string(), secret.to_string());
    })
    .is_some()
    {
        return Ok(());
    }
    entry(ref_id)?
        .set_password(secret)
        .map_err(|e| AppError::Internal(format!("写入钥匙串失败：{e}")))?;
    Ok(())
}

pub fn get(ref_id: &str) -> Result<Option<String>> {
    if let Some(v) = with_mock(|m| m.get(ref_id).cloned()) {
        return Ok(v);
    }
    match entry(ref_id)?.get_password() {
        Ok(s) => Ok(Some(s)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(AppError::Internal(format!("读取钥匙串失败：{e}"))),
    }
}

pub fn delete(ref_id: &str) -> Result<()> {
    if with_mock(|m| {
        m.remove(ref_id);
    })
    .is_some()
    {
        return Ok(());
    }
    match entry(ref_id)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(AppError::Internal(format!("删除钥匙串失败：{e}"))),
    }
}