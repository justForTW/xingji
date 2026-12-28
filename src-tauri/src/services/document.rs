//! 统一读取文本、Office 和文本型 PDF 正文。

use crate::services::diff;
use std::path::Path;

/// 单次 read_file 返回正文的字符上限（约 100KB 字符，按 Unicode 字符截断）。
pub const MAX_CONTENT_CHARS: usize = 100 * 1024;

/// Office / 旧版 Word 文档：正文由 `diff::extract_text` 提取
/// （DOC/DOCX 段落、表格、页眉页脚；XLSX 单元格；PPTX 幻灯片/备注/图表/图示文本）。
const OFFICE_EXTS: &[&str] = &["doc", "docx", "xlsx", "pptx"];
/// 本地索引的单文件输入与输出上限。
pub const MAX_INDEX_BYTES: u64 = 20 * 1024 * 1024;
pub const MAX_INDEX_CHARS: usize = 1024 * 1024;

/// 统一解析结果：`content=None` 时由 `binary` / `note` 说明原因。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DocumentRead {
    /// 归一化格式标识（小写扩展名；无扩展名按 "text" 处理）。
    pub format: String,
    /// 提取到的正文（已按上限截断）；二进制/暂不支持格式为 None。
    pub content: Option<String>,
    pub truncated: bool,
    /// 非文本二进制（图片、压缩包等）。
    pub binary: bool,
    /// 明确说明（如 PDF 暂不支持、Office 为空/损坏无法提取）。
    pub note: Option<String>,
}

/// 取路径的小写扩展名（不含点）；无扩展名返回空串。
pub fn extension_of(path: &Path) -> String {
    path.extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .trim_start_matches('.')
        .to_ascii_lowercase()
}

/// 统一文档解析入口（read_file 与测试均走这里）：
/// - docx/xlsx/pptx → `diff::extract_text`（既有 OOXML 解析能力，不改 diff.rs）
/// - pdf → 提取文本层，图片型 PDF 返回原因。
/// - 其余 → 严格 UTF-8 文本原样返回（txt/md/csv/json 及源码等）；解码失败/含 NUL → binary
pub fn read_document(bytes: &[u8], ext: &str, max_chars: usize) -> DocumentRead {
    let ext = ext.trim_start_matches('.').to_ascii_lowercase();
    let format = if ext.is_empty() { "text".to_string() } else { ext.clone() };

    if ext == "pdf" {
        let extracted = std::panic::catch_unwind(|| pdf_extract::extract_text_from_mem(bytes))
            .ok()
            .and_then(std::result::Result::ok)
            .filter(|text| !text.trim().is_empty());
        let (content, truncated, note) = match extracted {
            Some(text) => {
                let (content, truncated) = truncate_chars(text, max_chars);
                (Some(content), truncated, None)
            }
            None => (None, false, Some("未能从 PDF 提取正文。文件可能没有文本层、受密码保护或已损坏。".into())),
        };
        return DocumentRead { format, content, truncated, binary: false, note };
    }

    if OFFICE_EXTS.contains(&ext.as_str()) {
        return match diff::extract_text(bytes, &ext) {
            Some(text) => {
                let (content, truncated) = truncate_chars(text, max_chars);
                DocumentRead { format, content: Some(content), truncated, binary: false, note: None }
            }
            None => DocumentRead {
                format: format.clone(),
                content: None,
                truncated: false,
                binary: false,
                note: Some(format!(
                    "未能从 .{format} 提取到正文（文件可能为空、加密或已损坏）"
                )),
            },
        };
    }

    // 文本（txt/md/csv/json/源码等）与未知扩展名：保持旧 read_file 的 UTF-8 判定行为。
    match decode_utf8_text(bytes) {
        Some(text) => {
            let (content, truncated) = truncate_chars(text, max_chars);
            DocumentRead { format, content: Some(content), truncated, binary: false, note: None }
        }
        None => DocumentRead { format, content: None, truncated: false, binary: true, note: None },
    }
}

/// 严格 UTF-8 解码；含 NUL（UTF-16/二进制）或非法 UTF-8 → None。去除 UTF-8 BOM。
fn decode_utf8_text(bytes: &[u8]) -> Option<String> {
    if bytes.contains(&0) {
        return None;
    }
    let text = String::from_utf8(bytes.to_vec()).ok()?;
    Some(text.strip_prefix('\u{feff}').unwrap_or(&text).to_string())
}

/// 按字符数截断（不按字节，避免多字节字符被切断）。
fn truncate_chars(text: String, max_chars: usize) -> (String, bool) {
    if text.chars().count() <= max_chars {
        return (text, false);
    }
    (text.chars().take(max_chars).collect(), true)
}
