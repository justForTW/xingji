use crate::error::{AppError, Result};
use serde::Serialize;
use std::io::Read;

/// 差异内部表示（供 summary 映射为前端 SummaryChangeItem）。
#[derive(Debug, Clone, Serialize)]
pub struct DiffChange {
    pub text: String,
    pub locator: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct DiffModified {
    pub before: String,
    pub after: String,
    pub locator: String,
}

/// 一个可定位的内容块（段落 / 表格单元格 / 幻灯片段落 / 工作表单元格）。
#[derive(Debug, Clone)]
pub struct Block {
    pub text: String,
    pub locator: String,
}

#[derive(Debug, Clone)]
pub struct StructuredDiff {
    pub added: Vec<DiffChange>,
    pub removed: Vec<DiffChange>,
    pub modified: Vec<DiffModified>,
    pub limitations: Vec<String>,
    pub degraded: bool,
}

/// 提取 from→to 的结构化差异。无法可靠解析时降级为元数据差异并标明限制，绝不编造。
pub fn extract_diff(from: &[u8], to: &[u8], ext: &str) -> StructuredDiff {
    let ext = ext.trim_start_matches('.').to_lowercase();
    let from_blocks = if from.is_empty() { Ok(Vec::new()) } else { parse_blocks(from, &ext) };
    let to_blocks = if to.is_empty() { Ok(Vec::new()) } else { parse_blocks(to, &ext) };
    match (from_blocks, to_blocks) {
        (Ok(f), Ok(t)) => {
            let (added, removed, modified) = classify(&f, &t);
            StructuredDiff { added, removed, modified, limitations: Vec::new(), degraded: false }
        }
        _ => {
            let mut limitations = vec![format!(
                "无法可靠解析 .{ext} 内容，降级为元数据差异，不编造内容变更"
            )];
            if from != to {
                limitations.push(format!("内容字节数 {} → {}（仅元数据）", from.len(), to.len()));
            }
            StructuredDiff {
                added: Vec::new(),
                removed: Vec::new(),
                modified: Vec::new(),
                limitations,
                degraded: true,
            }
        }
    }
}

fn parse_blocks(bytes: &[u8], ext: &str) -> Result<Vec<Block>> {
    match ext {
        "txt" | "text" | "md" | "log" => Ok(txt_blocks(bytes)),
        "docx" => docx_blocks(bytes),
        "pptx" => pptx_blocks(bytes),
        "xlsx" => xlsx_blocks(bytes),
        _ => Err(AppError::Internal(format!("不支持的格式：{ext}"))),
    }
}

/// 提取可索引/预览的纯文本（S5 全文检索/预览复用）。不支持的格式返回 None。
pub fn extract_text(bytes: &[u8], ext: &str) -> Option<String> {
    let blocks = parse_blocks(bytes, ext).ok()?;
    let text = blocks
        .iter()
        .map(|b| b.text.as_str())
        .collect::<Vec<_>>()
        .join("\n");
    if text.trim().is_empty() {
        None
    } else {
        Some(text)
    }
}

/// 该扩展名是否可解析为文本（用于判定 text/binary 差异与预览）。
pub fn is_text_ext(ext: &str) -> bool {
    matches!(
        ext.trim_start_matches('.').to_lowercase().as_str(),
        "txt" | "text" | "md" | "log" | "docx" | "pptx" | "xlsx"
    )
}

fn txt_blocks(bytes: &[u8]) -> Vec<Block> {
    let s = String::from_utf8_lossy(bytes);
    let mut blocks = Vec::new();
    let mut idx = 0;
    for line in s.lines() {
        let t = line.trim();
        if t.is_empty() {
            continue;
        }
        idx += 1;
        blocks.push(Block { text: t.to_string(), locator: format!("段落 {idx}") });
    }
    blocks
}

fn read_zip_entry(bytes: &[u8], name: &str) -> Result<String> {
    let cursor = std::io::Cursor::new(bytes);
    let mut zip = zip::ZipArchive::new(cursor)
        .map_err(|e| AppError::Internal(format!("zip 打开失败：{e}")))?;
    let mut file = zip
        .by_name(name)
        .map_err(|e| AppError::Internal(format!("zip 缺少 {name}：{e}")))?;
    let mut s = String::new();
    file.read_to_string(&mut s).map_err(AppError::Io)?;
    Ok(s)
}

/// 拼接节点内所有 w:t / a:t 文本。
fn node_text(node: roxmltree::Node) -> String {
    let mut s = String::new();
    for d in node.descendants() {
        if d.is_element() && d.tag_name().name() == "t" {
            for c in d.children() {
                if c.is_text() {
                    if let Some(t) = c.text() {
                        s.push_str(t);
                    }
                }
            }
        }
    }
    s
}

fn docx_blocks(bytes: &[u8]) -> Result<Vec<Block>> {
    let xml = read_zip_entry(bytes, "word/document.xml")?;
    let doc = roxmltree::Document::parse(&xml)
        .map_err(|e| AppError::Internal(format!("document.xml 解析失败：{e}")))?;
    let body = doc
        .descendants()
        .find(|n| n.is_element() && n.tag_name().name() == "body")
        .ok_or_else(|| AppError::Internal("document.xml 缺少 body".into()))?;
    let mut blocks = Vec::new();
    let mut p_idx = 0;
    let mut t_idx = 0;
    for child in body.children().filter(|n| n.is_element()) {
        match child.tag_name().name() {
            "p" => {
                p_idx += 1;
                let text = node_text(child).trim().to_string();
                if !text.is_empty() {
                    blocks.push(Block { text, locator: format!("段落 {p_idx}") });
                }
            }
            "tbl" => {
                t_idx += 1;
                let mut r_idx = 0;
                for tr in child.children().filter(|n| n.is_element() && n.tag_name().name() == "tr") {
                    r_idx += 1;
                    let mut c_idx = 0;
                    for tc in tr.children().filter(|n| n.is_element() && n.tag_name().name() == "tc") {
                        c_idx += 1;
                        let text = node_text(tc).trim().to_string();
                        blocks.push(Block {
                            text,
                            locator: format!("表{t_idx} 行{r_idx} 列{c_idx}"),
                        });
                    }
                }
            }
            _ => {}
        }
    }
    Ok(blocks)
}

fn trailing_num(name: &str, prefix: &str) -> u32 {
    name.trim_start_matches(prefix)
        .trim_end_matches(".xml")
        .parse()
        .unwrap_or(0)
}

fn zip_names(bytes: &[u8]) -> Result<Vec<String>> {
    let cursor = std::io::Cursor::new(bytes);
    let mut zip = zip::ZipArchive::new(cursor)
        .map_err(|e| AppError::Internal(format!("zip 打开失败：{e}")))?;
    let mut names = Vec::new();
    for i in 0..zip.len() {
        if let Ok(f) = zip.by_index(i) {
            names.push(f.name().to_string());
        }
    }
    Ok(names)
}

fn pptx_blocks(bytes: &[u8]) -> Result<Vec<Block>> {
    let mut slides: Vec<String> = zip_names(bytes)?
        .into_iter()
        .filter(|n| n.starts_with("ppt/slides/slide") && n.ends_with(".xml"))
        .collect();
    slides.sort_by_key(|n| trailing_num(n, "ppt/slides/slide"));
    let mut blocks = Vec::new();
    for name in slides {
        let n = trailing_num(&name, "ppt/slides/slide");
        let xml = read_zip_entry(bytes, &name)?;
        let doc = roxmltree::Document::parse(&xml)
            .map_err(|e| AppError::Internal(format!("{name} 解析失败：{e}")))?;
        let mut p_idx = 0;
        for p in doc.descendants().filter(|x| x.is_element() && x.tag_name().name() == "p") {
            let text = node_text(p).trim().to_string();
            if !text.is_empty() {
                p_idx += 1;
                blocks.push(Block { text, locator: format!("页{n} 段落{p_idx}") });
            }
        }
    }
    Ok(blocks)
}

fn xlsx_blocks(bytes: &[u8]) -> Result<Vec<Block>> {
    let shared_strings: Vec<String> = match read_zip_entry(bytes, "xl/sharedStrings.xml") {
        Ok(xml) => {
            let doc = roxmltree::Document::parse(&xml)
                .map_err(|e| AppError::Internal(format!("sharedStrings 解析失败：{e}")))?;
            doc.descendants()
                .filter(|n| n.is_element() && n.tag_name().name() == "si")
                .map(node_text)
                .collect()
        }
        Err(_) => Vec::new(),
    };
    let mut sheets: Vec<String> = zip_names(bytes)?
        .into_iter()
        .filter(|n| n.starts_with("xl/worksheets/sheet") && n.ends_with(".xml"))
        .collect();
    sheets.sort_by_key(|n| trailing_num(n, "xl/worksheets/sheet"));
    let mut blocks = Vec::new();
    for name in sheets {
        let n = trailing_num(&name, "xl/worksheets/sheet");
        let xml = read_zip_entry(bytes, &name)?;
        let doc = roxmltree::Document::parse(&xml)
            .map_err(|e| AppError::Internal(format!("{name} 解析失败：{e}")))?;
        for c in doc.descendants().filter(|x| x.is_element() && x.tag_name().name() == "c") {
            let cell_ref = c.attribute("r").unwrap_or("");
            let ty = c.attribute("t").unwrap_or("");
            let v = c
                .children()
                .find(|x| x.is_element() && x.tag_name().name() == "v")
                .and_then(|x| x.text())
                .unwrap_or("");
            let text = if ty == "s" {
                shared_strings
                    .get(v.parse::<usize>().unwrap_or(0))
                    .cloned()
                    .unwrap_or_default()
            } else if ty == "inlineStr" {
                node_text(c)
            } else {
                v.to_string()
            };
            let text = text.trim().to_string();
            if !text.is_empty() {
                blocks.push(Block { text, locator: format!("表{n} {cell_ref}") });
            }
        }
    }
    Ok(blocks)
}

/// LCS 差异 → removed/added，再把相似的 removed+added 配对为 modified。
fn classify(from: &[Block], to: &[Block]) -> (Vec<DiffChange>, Vec<DiffChange>, Vec<DiffModified>) {
    let (removed, added) = lcs_diff(from, to);
    let mut removed_used = vec![false; removed.len()];
    let mut added_used = vec![false; added.len()];
    let mut modified = Vec::new();
    for ri in 0..removed.len() {
        let mut best: Option<usize> = None;
        let mut best_sim = 0.4; // 相似度阈值
        for ai in 0..added.len() {
            if added_used[ai] {
                continue;
            }
            let sim = similarity(&removed[ri].text, &added[ai].text);
            if sim >= best_sim {
                best_sim = sim;
                best = Some(ai);
            }
        }
        if let Some(ai) = best {
            removed_used[ri] = true;
            added_used[ai] = true;
            modified.push(DiffModified {
                before: removed[ri].text.clone(),
                after: added[ai].text.clone(),
                locator: added[ai].locator.clone(),
            });
        }
    }
    let removed: Vec<DiffChange> = removed
        .into_iter()
        .enumerate()
        .filter(|(i, _)| !removed_used[*i])
        .map(|(_, c)| c)
        .collect();
    let added: Vec<DiffChange> = added
        .into_iter()
        .enumerate()
        .filter(|(i, _)| !added_used[*i])
        .map(|(_, c)| c)
        .collect();
    (added, removed, modified)
}

fn lcs_diff(from: &[Block], to: &[Block]) -> (Vec<DiffChange>, Vec<DiffChange>) {
    let n = from.len();
    let m = to.len();
    let mut dp = vec![vec![0usize; m + 1]; n + 1];
    for i in (0..n).rev() {
        for j in (0..m).rev() {
            dp[i][j] = if from[i].text == to[j].text {
                dp[i + 1][j + 1] + 1
            } else {
                dp[i + 1][j].max(dp[i][j + 1])
            };
        }
    }
    let mut removed = Vec::new();
    let mut added = Vec::new();
    let mut i = 0;
    let mut j = 0;
    while i < n && j < m {
        if from[i].text == to[j].text {
            i += 1;
            j += 1;
        } else if dp[i + 1][j] >= dp[i][j + 1] {
            removed.push(DiffChange { text: from[i].text.clone(), locator: from[i].locator.clone() });
            i += 1;
        } else {
            added.push(DiffChange { text: to[j].text.clone(), locator: to[j].locator.clone() });
            j += 1;
        }
    }
    while i < n {
        removed.push(DiffChange { text: from[i].text.clone(), locator: from[i].locator.clone() });
        i += 1;
    }
    while j < m {
        added.push(DiffChange { text: to[j].text.clone(), locator: to[j].locator.clone() });
        j += 1;
    }
    (removed, added)
}

/// 公共前缀 + 后缀占比相似度（用于把“改动”与“增删”区分）。
fn similarity(a: &str, b: &str) -> f64 {
    if a.is_empty() || b.is_empty() {
        return 0.0;
    }
    let ac: Vec<char> = a.chars().collect();
    let bc: Vec<char> = b.chars().collect();
    let mut prefix = 0;
    while prefix < ac.len() && prefix < bc.len() && ac[prefix] == bc[prefix] {
        prefix += 1;
    }
    let mut suffix = 0;
    while suffix < ac.len() - prefix && suffix < bc.len() - prefix
        && ac[ac.len() - 1 - suffix] == bc[bc.len() - 1 - suffix]
    {
        suffix += 1;
    }
    (2.0 * (prefix + suffix) as f64) / (ac.len() + bc.len()) as f64
}