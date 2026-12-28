use crate::error::{AppError, Result};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::io::{Cursor, Read};

/// 位并行 LCS 的工作量上限：以“完整行位图 n×m/8 字节”计。
/// 原实现 `vec![vec![0usize; m+1]; n+1]` 在 5000×5000 块时约 190 MiB、10000×10000 块时约 763 MiB；
/// 位集每 64 个 DP 单元只占 1 bit（10000×10000 块完整位图约 12.0 MiB），且仅保留检查点
/// （见 `bitset_lcs_diff`），实际峰值内存约 0.25 MiB。超过本上限则走降级保护。
const LCS_WORK_BYTES_CAP: usize = 32 * 1024 * 1024;
/// 精确“全局最高相似度配对”的 removed × added 比较次数上限。
/// 全量重写（如 10000 删 + 10000 增）若逐对算相似度是 O(R×A) 的 1 亿次比较，改为按位置配对。
const PAIR_COMPARISONS_CAP: usize = 4_000_000;
/// 精确配对的字符比较工作量估算上限（避免超长文本 × 较多块时卡在相似度扫描上）。
const PAIR_CHAR_WORK_CAP: usize = 150_000_000;
/// 相似度阈值：>= 0.4 才把 removed+added 归为 modified（与原实现一致）。
const SIMILARITY_THRESHOLD: f64 = 0.4;
/// .doc（Word 97-2003）解析上限：文件字节数与正文 Unicode 字符数（超限则 Err → 降级为元数据差异）。
const MAX_DOC_BYTES: usize = 32 * 1024 * 1024;
const MAX_DOC_CHARS: usize = 512 * 1024;
/// PDF 文本提取上限（超大 PDF 不做内容级对比，避免耗时失控）。
const MAX_PDF_BYTES: usize = 64 * 1024 * 1024;
const MAX_PDF_CHARS: usize = 2 * 1024 * 1024;
/// 内嵌媒体尺寸探测/哈希流式读取时的头部缓存上限。
const MAX_MEDIA_HEAD_BYTES: usize = 256 * 1024;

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
    let from_blocks = if from.is_empty() { Ok(Vec::new()) } else { parse_blocks_for_diff(from, &ext) };
    let to_blocks = if to.is_empty() { Ok(Vec::new()) } else { parse_blocks_for_diff(to, &ext) };
    match (from_blocks, to_blocks) {
        (Ok(f), Ok(t)) => {
            let c = classify(&f, &t);
            StructuredDiff {
                added: c.added,
                removed: c.removed,
                modified: c.modified,
                limitations: c.limitations,
                degraded: c.degraded,
            }
        }
        (from_result, to_result) => {
            let mut limitations = vec![format!(
                "无法可靠解析 .{ext} 内容，降级为元数据差异，不编造内容变更"
            )];
            // 保留具体失败原因（如 .doc 加密/Word 6/95、PDF 无文本层、OOXML 损坏），供降级 note 明示。
            if let Err(e) = &from_result {
                limitations.push(format!("旧版本解析失败：{e}"));
            }
            if let Err(e) = &to_result {
                limitations.push(format!("新版本解析失败：{e}"));
            }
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
    parse_blocks_inner(bytes, ext, false)
}

/// 版本对比专用：文本块 + Office 内嵌媒体变化块（`extract_text` 不包含媒体描述，避免搜索/预览噪声）。
fn parse_blocks_for_diff(bytes: &[u8], ext: &str) -> Result<Vec<Block>> {
    parse_blocks_inner(bytes, ext, true)
}

fn parse_blocks_inner(bytes: &[u8], ext: &str, include_media: bool) -> Result<Vec<Block>> {
    match ext {
        "txt" | "text" | "md" | "log" => Ok(txt_blocks(bytes)),
        "docx" => docx_blocks(bytes, include_media),
        "pptx" => pptx_blocks(bytes, include_media),
        "xlsx" => xlsx_blocks(bytes, include_media),
        "doc" => doc_blocks(bytes),
        "pdf" => pdf_blocks(bytes),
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
        "txt" | "text" | "md" | "log" | "docx" | "pptx" | "xlsx" | "doc" | "pdf"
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

/// DOCX 正文遍历计数器：段落编号按文档级 `w:p` 计数（不含表格单元格内段落），
/// 表编号按出现顺序深度优先计数（嵌套表也占用独立编号）。
#[derive(Default)]
struct DocxCounters {
    p: u32,
    t: u32,
}

/// 递归遍历 DOCX 块级容器：`w:p`、`w:tbl`、`w:sdt`/`w:sdtContent`、`w:customXml` 等。
fn walk_docx_blocks<'a, 'input: 'a>(
    node: roxmltree::Node<'a, 'input>,
    blocks: &mut Vec<Block>,
    c: &mut DocxCounters,
) {
    for child in node.children().filter(|n| n.is_element()) {
        match child.tag_name().name() {
            "p" => {
                c.p += 1;
                let text = node_text(child).trim().to_string();
                if !text.is_empty() {
                    blocks.push(Block { text, locator: format!("段落 {}", c.p) });
                }
            }
            "tbl" => {
                c.t += 1;
                let t_idx = c.t;
                walk_docx_table(child, blocks, c, t_idx);
            }
            "sdt" => {
                for sub in child.children().filter(|n| n.is_element()) {
                    if sub.tag_name().name() == "sdtContent" {
                        walk_docx_blocks(sub, blocks, c);
                    }
                }
            }
            "customXml" | "customXmlBlock" | "ins" | "moveTo" | "smartTag" => {
                walk_docx_blocks(child, blocks, c);
            }
            _ => {}
        }
    }
}

/// 遍历表格行；`w:sdt` / `w:customXml` 可包裹 `w:tr`（行级内容控件）。
fn walk_docx_rows<'a, 'input: 'a>(
    node: roxmltree::Node<'a, 'input>,
    blocks: &mut Vec<Block>,
    c: &mut DocxCounters,
    t_idx: u32,
    r_idx: &mut u32,
) {
    for child in node.children().filter(|n| n.is_element()) {
        match child.tag_name().name() {
            "tr" => {
                *r_idx += 1;
                let row = *r_idx;
                let mut c_idx = 0u32;
                walk_docx_cells(child, blocks, c, t_idx, row, &mut c_idx);
            }
            "sdt" => {
                for sub in child.children().filter(|n| n.is_element()) {
                    if sub.tag_name().name() == "sdtContent" {
                        walk_docx_rows(sub, blocks, c, t_idx, r_idx);
                    }
                }
            }
            "customXml" | "customXmlBlock" | "ins" | "moveTo" | "smartTag" => {
                walk_docx_rows(child, blocks, c, t_idx, r_idx);
            }
            _ => {}
        }
    }
}

/// 遍历行内单元格；支持 `w:sdt` / `w:customXml` 包裹 `w:tc`（列级内容控件）。
fn walk_docx_cells<'a, 'input: 'a>(
    node: roxmltree::Node<'a, 'input>,
    blocks: &mut Vec<Block>,
    c: &mut DocxCounters,
    t_idx: u32,
    r_idx: u32,
    c_idx: &mut u32,
) {
    for child in node.children().filter(|n| n.is_element()) {
        match child.tag_name().name() {
            "tc" => {
                *c_idx += 1;
                let col = *c_idx;
                walk_docx_cell(child, blocks, c, t_idx, r_idx, col);
            }
            "sdt" => {
                for sub in child.children().filter(|n| n.is_element()) {
                    if sub.tag_name().name() == "sdtContent" {
                        walk_docx_cells(sub, blocks, c, t_idx, r_idx, c_idx);
                    }
                }
            }
            "customXml" | "customXmlBlock" | "ins" | "moveTo" | "smartTag" => {
                walk_docx_cells(child, blocks, c, t_idx, r_idx, c_idx);
            }
            _ => {}
        }
    }
}

fn walk_docx_table<'a, 'input: 'a>(
    tbl: roxmltree::Node<'a, 'input>,
    blocks: &mut Vec<Block>,
    c: &mut DocxCounters,
    t_idx: u32,
) {
    let mut r_idx = 0u32;
    walk_docx_rows(tbl, blocks, c, t_idx, &mut r_idx);
}

/// 收集单元格内直接段落文本与嵌套表；嵌套表不拼进父单元格文本（避免重复/串行），
/// 而是按独立表编号递归输出。空单元格不产生块。
fn collect_docx_cell<'a, 'input: 'a>(
    node: roxmltree::Node<'a, 'input>,
    parts: &mut Vec<String>,
    nested: &mut Vec<roxmltree::Node<'a, 'input>>,
) {
    for child in node.children().filter(|n| n.is_element()) {
        match child.tag_name().name() {
            "p" => {
                let text = node_text(child).trim().to_string();
                if !text.is_empty() {
                    parts.push(text);
                }
            }
            "tbl" => nested.push(child),
            "sdt" => {
                for sub in child.children().filter(|n| n.is_element()) {
                    if sub.tag_name().name() == "sdtContent" {
                        collect_docx_cell(sub, parts, nested);
                    }
                }
            }
            "customXml" | "customXmlBlock" | "ins" | "moveTo" | "smartTag" => {
                collect_docx_cell(child, parts, nested);
            }
            _ => {}
        }
    }
}

fn walk_docx_cell<'a, 'input: 'a>(
    cell: roxmltree::Node<'a, 'input>,
    blocks: &mut Vec<Block>,
    c: &mut DocxCounters,
    t_idx: u32,
    r_idx: u32,
    c_idx: u32,
) {
    let mut parts: Vec<String> = Vec::new();
    let mut nested: Vec<roxmltree::Node<'a, 'input>> = Vec::new();
    collect_docx_cell(cell, &mut parts, &mut nested);
    // 单元格内多段落用空格连接（空段落已忽略）；整体为空则跳过该单元格。
    let text = parts.join(" ");
    let text = text.trim();
    if !text.is_empty() {
        blocks.push(Block {
            text: text.to_string(),
            locator: format!("表{t_idx} 行{r_idx} 列{c_idx}"),
        });
    }
    for tbl in nested {
        c.t += 1;
        let nt = c.t;
        walk_docx_table(tbl, blocks, c, nt);
    }
}

/// 页眉/页脚：`word/headerN.xml` → `页眉N 段落P`，`word/footerN.xml` → `页脚N 段落P`。
fn docx_header_footer_blocks(bytes: &[u8]) -> Result<Vec<Block>> {
    let mut entries: Vec<(u8, u32, String)> = Vec::new();
    for name in zip_names(bytes)? {
        if let Some(n) = numeric_xml_suffix(&name, "word/header") {
            entries.push((0, n, name));
        } else if let Some(n) = numeric_xml_suffix(&name, "word/footer") {
            entries.push((1, n, name));
        }
    }
    entries.sort_by_key(|(kind, n, _)| (*kind, *n));
    let mut blocks = Vec::new();
    for (kind, n, name) in entries {
        // 单个页眉/页脚损坏不影响正文对比：跳过该部件。
        let Ok(xml) = read_zip_entry(bytes, &name) else { continue };
        let Ok(doc) = roxmltree::Document::parse(&xml) else { continue };
        let mut p_idx = 0u32;
        for p in doc.descendants().filter(|x| x.is_element() && x.tag_name().name() == "p") {
            p_idx += 1;
            let text = node_text(p).trim().to_string();
            if !text.is_empty() {
                let region = if kind == 0 { "页眉" } else { "页脚" };
                blocks.push(Block { text, locator: format!("{region}{n} 段落{p_idx}") });
            }
        }
    }
    Ok(blocks)
}

fn docx_blocks(bytes: &[u8], include_media: bool) -> Result<Vec<Block>> {
    let xml = read_zip_entry(bytes, "word/document.xml")?;
    let doc = roxmltree::Document::parse(&xml)
        .map_err(|e| AppError::Internal(format!("document.xml 解析失败：{e}")))?;
    let body = doc
        .descendants()
        .find(|n| n.is_element() && n.tag_name().name() == "body")
        .ok_or_else(|| AppError::Internal("document.xml 缺少 body".into()))?;
    let mut blocks = Vec::new();
    let mut counters = DocxCounters::default();
    walk_docx_blocks(body, &mut blocks, &mut counters);
    if let Ok(hf) = docx_header_footer_blocks(bytes) {
        blocks.extend(hf);
    }
    if include_media {
        if let Ok(mut media) = office_media_blocks(bytes) {
            blocks.append(&mut media);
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

/// 严格匹配 `{prefix}{digits}.xml` 并返回编号（避免把 style/rels 等带数字的非数据部件算进来）。
fn numeric_xml_suffix(name: &str, prefix: &str) -> Option<u32> {
    let rest = name.strip_prefix(prefix)?.strip_suffix(".xml")?;
    if rest.is_empty() || !rest.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    rest.parse().ok()
}

fn zip_names(bytes: &[u8]) -> Result<Vec<String>> {
    let cursor = Cursor::new(bytes);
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

/// 把 OOXML 部件内所有非空 `a:p` 段落转成 blocks，locator 形如 `{prefix} 段落N`。
/// 解析失败返回 None（调用方决定正文报错还是跳过辅助部件）。
fn pptx_paragraph_blocks(xml: &str, locator_prefix: &str) -> Option<Vec<Block>> {
    let doc = roxmltree::Document::parse(xml).ok()?;
    let mut p_idx = 0u32;
    let mut out = Vec::new();
    for p in doc.descendants().filter(|x| x.is_element() && x.tag_name().name() == "p") {
        let text = node_text(p).trim().to_string();
        if !text.is_empty() {
            p_idx += 1;
            out.push(Block { text, locator: format!("{locator_prefix} 段落{p_idx}") });
        }
    }
    Some(out)
}

/// PPT 图表缓存：`<c:v>` 值 + 图表内 `<a:t>` 标题/系列名（`图表 N 值K` / `图表 N 文字K`）。
fn pptx_chart_blocks(xml: &str, n: u32) -> Vec<Block> {
    let Ok(doc) = roxmltree::Document::parse(xml) else { return Vec::new() };
    let mut out = Vec::new();
    let mut v_idx = 0u32;
    for v in doc.descendants().filter(|x| x.is_element() && x.tag_name().name() == "v") {
        let text = v.text().unwrap_or("").trim();
        if !text.is_empty() {
            v_idx += 1;
            out.push(Block { text: text.to_string(), locator: format!("图表 {n} 值{v_idx}") });
        }
    }
    let mut t_idx = 0u32;
    for t in doc.descendants().filter(|x| x.is_element() && x.tag_name().name() == "t") {
        let text = t.text().unwrap_or("").trim();
        if !text.is_empty() {
            t_idx += 1;
            out.push(Block { text: text.to_string(), locator: format!("图表 {n} 文字{t_idx}") });
        }
    }
    out
}

/// 扫描 Office zip 内嵌媒体（`ppt/media/*`、`word/media/*`、`xl/media/*`）并生成字节级描述块。
/// 只覆盖媒体目录，不扫描 rels/缩略图等噪声；文本含文件名、字节数（可探测时含像素尺寸）与
/// sha256 前 8 位，同一媒体文件改动在 classify 中会因公共前缀/后缀被配成 modified。
fn office_media_blocks(bytes: &[u8]) -> Result<Vec<Block>> {
    let mut names: Vec<String> = zip_names(bytes)?
        .into_iter()
        .filter(|n| {
            n.starts_with("ppt/media/") || n.starts_with("word/media/") || n.starts_with("xl/media/")
        })
        .collect();
    if names.is_empty() {
        return Ok(Vec::new());
    }
    names.sort();
    let mut zip = zip::ZipArchive::new(Cursor::new(bytes))
        .map_err(|e| AppError::Internal(format!("zip 打开失败：{e}")))?;
    let mut blocks = Vec::new();
    for name in names {
        let file_name = name.rsplit('/').next().unwrap_or(name.as_str()).to_string();
        let Ok(mut f) = zip.by_name(&name) else { continue };
        let mut hasher = Sha256::new();
        let mut head: Vec<u8> = Vec::new();
        let mut total: u64 = 0;
        let mut buf = [0u8; 64 * 1024];
        let mut read_error = false;
        loop {
            match f.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    hasher.update(&buf[..n]);
                    total += n as u64;
                    if head.len() < MAX_MEDIA_HEAD_BYTES {
                        let take = n.min(MAX_MEDIA_HEAD_BYTES - head.len());
                        head.extend_from_slice(&buf[..take]);
                    }
                }
                Err(_) => {
                    read_error = true;
                    break;
                }
            }
        }
        if read_error && total == 0 {
            continue;
        }
        let sha = format!("{:x}", hasher.finalize());
        let detail = match probe_image_dims(&head) {
            Some((w, h)) => format!("{w}×{h}，{total} 字节"),
            None => format!("{total} 字节"),
        };
        let text = format!("内嵌媒体 {file_name}｜{detail}｜sha256 {}｜媒体文件", &sha[..8]);
        let locator = if is_image_media_name(&file_name) {
            format!("图片 {file_name}")
        } else {
            format!("媒体 {file_name}")
        };
        blocks.push(Block { text, locator });
    }
    Ok(blocks)
}

fn is_image_media_name(name: &str) -> bool {
    let ext = name.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    matches!(
        ext.as_str(),
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "bmp" | "tif" | "tiff" | "svg" | "emf" | "wmf" | "ico"
    )
}

/// 由图片头部探测像素尺寸（不整图解码）；失败/非图片返回 None。
fn probe_image_dims(bytes: &[u8]) -> Option<(u32, u32)> {
    let res = std::panic::catch_unwind(|| {
        let reader = image::ImageReader::new(Cursor::new(bytes)).with_guessed_format().ok()?;
        reader.into_dimensions().ok()
    });
    res.ok().flatten()
}

fn pptx_blocks(bytes: &[u8], include_media: bool) -> Result<Vec<Block>> {
    let names = zip_names(bytes)?;
    let mut slides: Vec<String> = names
        .iter()
        .filter(|n| n.starts_with("ppt/slides/slide") && n.ends_with(".xml"))
        .cloned()
        .collect();
    slides.sort_by_key(|n| trailing_num(n, "ppt/slides/slide"));
    let mut blocks = Vec::new();
    for name in slides {
        let n = trailing_num(&name, "ppt/slides/slide");
        let xml = read_zip_entry(bytes, &name)?;
        let part = pptx_paragraph_blocks(&xml, &format!("页{n}"))
            .ok_or_else(|| AppError::Internal(format!("{name} 解析失败：XML 非法")))?;
        blocks.extend(part);
    }

    // 备注：ppt/notesSlides/notesSlideN.xml → `备注 页N 段落M`
    let mut notes: Vec<(u32, String)> = names
        .iter()
        .filter_map(|n| numeric_xml_suffix(n, "ppt/notesSlides/notesSlide").map(|num| (num, n.clone())))
        .collect();
    notes.sort_by_key(|(n, _)| *n);
    for (n, name) in notes {
        if let Ok(xml) = read_zip_entry(bytes, &name) {
            if let Some(part) = pptx_paragraph_blocks(&xml, &format!("备注 页{n}")) {
                blocks.extend(part);
            }
        }
    }

    // SmartArt / 图示：ppt/diagrams/dataN.xml → `图示 N 段落M`
    let mut diagrams: Vec<(u32, String)> = names
        .iter()
        .filter_map(|n| numeric_xml_suffix(n, "ppt/diagrams/data").map(|num| (num, n.clone())))
        .collect();
    diagrams.sort_by_key(|(n, _)| *n);
    for (n, name) in diagrams {
        if let Ok(xml) = read_zip_entry(bytes, &name) {
            if let Some(part) = pptx_paragraph_blocks(&xml, &format!("图示 {n}")) {
                blocks.extend(part);
            }
        }
    }

    // 图表缓存：ppt/charts/chartN.xml → `<c:v>` 值 / `<a:t>` 标题
    let mut charts: Vec<(u32, String)> = names
        .iter()
        .filter_map(|n| numeric_xml_suffix(n, "ppt/charts/chart").map(|num| (num, n.clone())))
        .collect();
    charts.sort_by_key(|(n, _)| *n);
    for (n, name) in charts {
        if let Ok(xml) = read_zip_entry(bytes, &name) {
            blocks.extend(pptx_chart_blocks(&xml, n));
        }
    }

    if include_media {
        if let Ok(mut media) = office_media_blocks(bytes) {
            blocks.append(&mut media);
        }
    }
    Ok(blocks)
}

fn xlsx_blocks(bytes: &[u8], include_media: bool) -> Result<Vec<Block>> {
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
    if include_media {
        if let Ok(mut media) = office_media_blocks(bytes) {
            blocks.append(&mut media);
        }
    }
    Ok(blocks)
}

/// PDF 文本层 → 按行生成 blocks（`PDF 第N段`）。提取失败/无文本层返回 Err，由调用方降级为元数据差异。
fn pdf_blocks(bytes: &[u8]) -> Result<Vec<Block>> {
    if bytes.len() > MAX_PDF_BYTES {
        return Err(AppError::Internal(format!(
            "PDF 过大（{} 字节，解析上限 {} 字节）",
            bytes.len(),
            MAX_PDF_BYTES
        )));
    }
    // pdf-extract 对损坏 PDF 可能 panic；catch_unwind 后按提取失败处理，不崩溃。
    let extracted = std::panic::catch_unwind(|| pdf_extract::extract_text_from_mem(bytes))
        .map_err(|_| AppError::Internal("PDF 文本提取异常（解析器 panic）".into()))?
        .map_err(|e| AppError::Internal(format!("PDF 文本提取失败：{e}")))?;
    if extracted.chars().count() > MAX_PDF_CHARS {
        return Err(AppError::Internal(format!(
            "PDF 文本超过解析上限 {MAX_PDF_CHARS} 字符"
        )));
    }
    let mut blocks = Vec::new();
    for line in extracted.lines() {
        let text = line.trim();
        if text.is_empty() {
            continue;
        }
        blocks.push(Block { text: text.to_string(), locator: format!("PDF 第{}段", blocks.len() + 1) });
    }
    if blocks.is_empty() {
        return Err(AppError::Internal("PDF 没有可提取的文本层".into()));
    }
    Ok(blocks)
}

// ===== .doc（Word 97-2003）OLE + FIB/Clx/PieceTable 文本提取 =====

fn le_u16(bytes: &[u8], off: usize) -> Option<u16> {
    bytes.get(off..off + 2).map(|s| u16::from_le_bytes([s[0], s[1]]))
}

fn le_u32(bytes: &[u8], off: usize) -> Option<u32> {
    bytes.get(off..off + 4).map(|s| u32::from_le_bytes([s[0], s[1], s[2], s[3]]))
}

fn read_cfb_stream(bytes: &[u8], name: &str) -> Result<Vec<u8>> {
    // 首选 cfb 0.14 解析 OLE。
    if let Ok(mut cf) = cfb::CompoundFile::open(Cursor::new(bytes)) {
        if let Ok(mut stream) = cf.open_stream(name) {
            let mut out = Vec::new();
            if stream.read_to_end(&mut out).is_ok() {
                return Ok(out);
            }
        }
    }
    // 兜底：cfb 的 MiniFAT 校验对「未使用/全 0 MiniFAT」的 .doc（如 macOS `textutil -convert doc` 生成）
    // 会直接拒绝；此时用最小宽容 OLE 读取器按 FAT/目录直接读流（不做 MiniFAT 结构校验）。
    read_ole_stream_lenient(bytes, name)
}

fn ole_sector<'a>(bytes: &'a [u8], sector_size: usize, id: usize) -> Option<&'a [u8]> {
    let off = 512usize.checked_add(id.checked_mul(sector_size)?)?;
    bytes.get(off..off.checked_add(sector_size)?)
}

fn ole_read_chain(
    bytes: &[u8],
    fat: &[u32],
    sector_size: usize,
    start: usize,
    limit: usize,
) -> Result<Vec<u8>> {
    let mut out = Vec::new();
    let mut id = start;
    let mut seen = std::collections::HashSet::new();
    while id < 0xFFFF_FFFA && out.len() < limit && seen.insert(id) {
        let Some(sec) = ole_sector(bytes, sector_size, id) else { break };
        let take = (limit - out.len()).min(sec.len());
        out.extend_from_slice(&sec[..take]);
        match fat.get(id).copied() {
            Some(next) if (next as usize) < 0xFFFF_FFFA => id = next as usize,
            _ => break,
        }
    }
    Ok(out)
}

fn ole_read_mini(
    mini_stream: &[u8],
    mini_fat: &[u32],
    start: usize,
    size: usize,
    mini_size: usize,
) -> Result<Vec<u8>> {
    let mut out = Vec::new();
    let mut id = start;
    let mut seen = std::collections::HashSet::new();
    while id < 0xFFFF_FFFA && out.len() < size && seen.insert(id) {
        let off = id
            .checked_mul(mini_size)
            .ok_or_else(|| AppError::Internal("OLE 迷你扇区偏移溢出".into()))?;
        let Some(end) = off.checked_add(mini_size) else { break };
        let Some(sec) = mini_stream.get(off..end) else { break };
        let take = (size - out.len()).min(sec.len());
        out.extend_from_slice(&sec[..take]);
        match mini_fat.get(id).copied() {
            Some(next) if (next as usize) < 0xFFFF_FFFA => id = next as usize,
            _ => break,
        }
    }
    Ok(out)
}

/// 最小宽容 OLE 复合文档读取器：仅解析头部/DIFAT/FAT/目录并读取顶层流（不校验 MiniFAT 链）。
fn read_ole_stream_lenient(bytes: &[u8], name: &str) -> Result<Vec<u8>> {
    let err = |m: &str| AppError::Internal(format!("OLE 复合文档解析失败：{m}"));
    if bytes.len() < 512
        || bytes[..8] != [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1]
    {
        return Err(err("不是有效的 OLE 复合文档"));
    }
    let sector_shift = le_u16(bytes, 0x1E).unwrap_or(9) as u32;
    if !(9..=12).contains(&sector_shift) {
        return Err(err("扇区大小异常"));
    }
    let sector_size = 1usize << sector_shift;
    let mini_shift = le_u16(bytes, 0x20).unwrap_or(6) as u32;
    if mini_shift > sector_shift {
        return Err(err("迷你扇区大小异常"));
    }
    let mini_size = 1usize << mini_shift;
    let num_fat = le_u32(bytes, 0x2C).unwrap_or(0) as usize;
    let dir_start = le_u32(bytes, 0x30).unwrap_or(0xFFFF_FFFE) as usize;
    let mini_cutoff = le_u32(bytes, 0x38).unwrap_or(4096) as u64;
    let mini_fat_start = le_u32(bytes, 0x3C).unwrap_or(0xFFFF_FFFE) as usize;
    let difat_start = le_u32(bytes, 0x44).unwrap_or(0xFFFF_FFFE) as usize;
    let num_difat = le_u32(bytes, 0x48).unwrap_or(0) as usize;

    // 头部 109 个 DIFAT 项 + DIFAT 扇区链 → FAT 扇区列表。
    let mut fat_ids: Vec<usize> = Vec::new();
    for i in 0..109 {
        if let Some(id) = le_u32(bytes, 0x4C + i * 4) {
            if (id as usize) < 0xFFFF_FFFA {
                fat_ids.push(id as usize);
            }
        }
    }
    let mut ds = difat_start;
    let mut seen_difat = std::collections::HashSet::new();
    let mut difat_iters = 0usize;
    while ds < 0xFFFF_FFFA && difat_iters < num_difat.max(1) + 8 && seen_difat.insert(ds) {
        let Some(sec) = ole_sector(bytes, sector_size, ds) else { break };
        let per = sector_size / 4;
        for i in 0..per - 1 {
            let id = u32::from_le_bytes([sec[i * 4], sec[i * 4 + 1], sec[i * 4 + 2], sec[i * 4 + 3]])
                as usize;
            if id < 0xFFFF_FFFA {
                fat_ids.push(id);
            }
        }
        let last = &sec[(per - 1) * 4..];
        ds = u32::from_le_bytes([last[0], last[1], last[2], last[3]]) as usize;
        difat_iters += 1;
    }
    if num_fat > 0 {
        fat_ids.truncate(num_fat);
    }
    if fat_ids.is_empty() {
        return Err(err("缺少 FAT 扇区"));
    }
    let mut fat: Vec<u32> = Vec::new();
    for id in &fat_ids {
        if let Some(sec) = ole_sector(bytes, sector_size, *id) {
            for c in sec.chunks_exact(4) {
                fat.push(u32::from_le_bytes([c[0], c[1], c[2], c[3]]));
            }
        }
    }
    if fat.is_empty() {
        return Err(err("FAT 为空或越界"));
    }

    let dir_bytes = ole_read_chain(bytes, &fat, sector_size, dir_start, 32 * 1024 * 1024)?;
    if dir_bytes.len() < 128 {
        return Err(err("目录为空"));
    }
    let mut root_start = 0usize;
    let mut root_size = 0u64;
    let mut target: Option<(usize, u64)> = None;
    for ent in dir_bytes.chunks_exact(128) {
        let kind = ent[0x42];
        if kind == 0 {
            continue;
        }
        let nlen = u16::from_le_bytes([ent[0x40], ent[0x41]]) as usize;
        if nlen < 2 || nlen > 64 {
            continue;
        }
        let units: Vec<u16> = ent[..nlen - 2]
            .chunks_exact(2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect();
        let nm = String::from_utf16_lossy(&units);
        let start = u32::from_le_bytes([ent[0x74], ent[0x75], ent[0x76], ent[0x77]]) as usize;
        let mut size = u64::from_le_bytes(ent[0x78..0x80].try_into().unwrap_or([0; 8]));
        if sector_shift == 9 {
            size &= 0xFFFF_FFFF;
        }
        if kind == 5 {
            root_start = start;
            root_size = size;
        } else if kind == 2 && nm.eq_ignore_ascii_case(name) {
            target = Some((start, size));
        }
    }
    let Some((start, size)) = target else {
        return Err(AppError::Internal(format!("OLE 缺少 {name} 流")));
    };
    let limit = size.min(bytes.len() as u64) as usize;
    if size < mini_cutoff {
        let root_limit = (root_size.min(bytes.len() as u64) as usize).max(1);
        let root = ole_read_chain(bytes, &fat, sector_size, root_start, root_limit)?;
        let mini_fat_bytes = ole_read_chain(bytes, &fat, sector_size, mini_fat_start, 64 * 1024 * 1024)?;
        let mini_fat: Vec<u32> = mini_fat_bytes
            .chunks_exact(4)
            .map(|c| u32::from_le_bytes([c[0], c[1], c[2], c[3]]))
            .collect();
        return ole_read_mini(&root, &mini_fat, start, limit, mini_size);
    }
    let out = ole_read_chain(bytes, &fat, sector_size, start, limit)?;
    if out.is_empty() && limit > 0 {
        return Err(AppError::Internal(format!("OLE 的 {name} 流为空或越界")));
    }
    Ok(out)
}

/// 解析 Clx：跳过若干 Prc，找到 Pcdt/PlcPcd；返回主文档范围内的文本片段
/// `(cp_start, cp_end, fc, compressed)`（cp 已裁剪到 ccpText 内）。
fn doc_pieces(clx: &[u8], ccp_text: usize) -> Result<Vec<(usize, usize, usize, bool)>> {
    let mut i = 0usize;
    let pcdt: &[u8] = loop {
        let Some(&tag) = clx.get(i) else {
            return Err(AppError::Internal(".doc 的 Clx 缺少 Pcdt 片段表".into()));
        };
        if tag == 0x01 {
            // Prc：1 字节标记 + 2 字节 cbGrpprl + 数据
            let cb = le_u16(clx, i + 1)
                .ok_or_else(|| AppError::Internal(".doc Prc 截断".into()))? as usize;
            i = i
                .checked_add(3)
                .and_then(|v| v.checked_add(cb))
                .ok_or_else(|| AppError::Internal(".doc Prc 越界".into()))?;
        } else if tag == 0x02 {
            let lcb = le_u32(clx, i + 1)
                .ok_or_else(|| AppError::Internal(".doc Pcdt 截断".into()))? as usize;
            let start = i + 5;
            let end = start
                .checked_add(lcb)
                .ok_or_else(|| AppError::Internal(".doc Pcdt 越界".into()))?;
            if end > clx.len() {
                return Err(AppError::Internal(".doc Pcdt 超出 Clx 范围".into()));
            }
            break &clx[start..end];
        } else {
            return Err(AppError::Internal(format!(".doc Clx 标记异常（0x{tag:02X}）")));
        }
    };
    if pcdt.len() < 4 {
        return Err(AppError::Internal(".doc Pcdt 过短".into()));
    }
    let lcb = pcdt.len();
    if (lcb - 4) % 12 != 0 {
        return Err(AppError::Internal(".doc Pcdt 长度不符合 PlcPcd 结构".into()));
    }
    let n = (lcb - 4) / 12;
    let cps = &pcdt[..(n + 1) * 4];
    let pcds = &pcdt[(n + 1) * 4..];
    let mut pieces = Vec::with_capacity(n);
    for k in 0..n {
        let cp_start = le_u32(cps, k * 4)
            .ok_or_else(|| AppError::Internal(".doc CP 越界".into()))? as usize;
        let cp_end = le_u32(cps, k * 4 + 4)
            .ok_or_else(|| AppError::Internal(".doc CP 越界".into()))? as usize;
        if cp_end < cp_start {
            return Err(AppError::Internal(".doc 文本片段 CP 顺序异常".into()));
        }
        let pcd = &pcds[k * 8..(k + 1) * 8];
        let fc_raw = le_u32(pcd, 2)
            .ok_or_else(|| AppError::Internal(".doc PCD 截断".into()))?;
        let compressed = fc_raw & 0x4000_0000 != 0;
        let fc = (fc_raw & 0x3FFF_FFFF) as usize;
        if cp_start >= ccp_text {
            break;
        }
        pieces.push((cp_start, cp_end.min(ccp_text), fc, compressed));
    }
    Ok(pieces)
}

/// 按 piece 解码：fCompressed → 8 位 CP1252（字节偏移 = fc/2）；否则 UTF-16LE（字节偏移 = fc）。
fn decode_doc_piece(
    word_doc: &[u8],
    cp_start: usize,
    cp_end: usize,
    fc: usize,
    compressed: bool,
) -> Result<String> {
    let count = cp_end.saturating_sub(cp_start);
    if count == 0 {
        return Ok(String::new());
    }
    if compressed {
        let off = fc / 2;
        let end = off
            .checked_add(count)
            .ok_or_else(|| AppError::Internal(".doc 压缩片段范围溢出".into()))?;
        let bytes = word_doc
            .get(off..end)
            .ok_or_else(|| AppError::Internal(".doc 压缩文本片段超出 WordDocument 流".into()))?;
        Ok(bytes.iter().map(|&b| cp1252_char(b)).collect())
    } else {
        let nbytes = count
            .checked_mul(2)
            .ok_or_else(|| AppError::Internal(".doc 片段长度溢出".into()))?;
        let end = fc
            .checked_add(nbytes)
            .ok_or_else(|| AppError::Internal(".doc 片段范围溢出".into()))?;
        let bytes = word_doc
            .get(fc..end)
            .ok_or_else(|| AppError::Internal(".doc UTF-16 文本片段超出 WordDocument 流".into()))?;
        let units: Vec<u16> =
            bytes.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
        Ok(char::decode_utf16(units).map(|r| r.unwrap_or('\u{FFFD}')).collect())
    }
}

fn cp1252_char(b: u8) -> char {
    match b {
        0x80 => '\u{20AC}',
        0x82 => '\u{201A}',
        0x83 => '\u{0192}',
        0x84 => '\u{201E}',
        0x85 => '\u{2026}',
        0x86 => '\u{2020}',
        0x87 => '\u{2021}',
        0x88 => '\u{02C6}',
        0x89 => '\u{2030}',
        0x8A => '\u{0160}',
        0x8B => '\u{2039}',
        0x8C => '\u{0152}',
        0x8E => '\u{017D}',
        0x91 => '\u{2018}',
        0x92 => '\u{2019}',
        0x93 => '\u{201C}',
        0x94 => '\u{201D}',
        0x95 => '\u{2022}',
        0x96 => '\u{2013}',
        0x97 => '\u{2014}',
        0x98 => '\u{02DC}',
        0x99 => '\u{2122}',
        0x9A => '\u{0161}',
        0x9B => '\u{203A}',
        0x9C => '\u{0153}',
        0x9E => '\u{017E}',
        0x9F => '\u{0178}',
        0x81 | 0x8D | 0x8F | 0x90 | 0x9D => '\u{FFFD}',
        _ => b as char,
    }
}

/// 把 Word 正文控制字符整理为段落块：
/// - `\r` / `\x0b` / `\x0c` 分段；
/// - `\x07`（单元格结束标记）转 ` | `，空单元格折叠，去首尾分隔符；
///   连续两个 `\x07` 的第二个是行结束标记（Word 表格行以「最后单元格标记 + 行标记」结束）→ 分行；
/// - 域（`\x13` 指令 / `\x14` 结果 / `\x15` 结束）只保留结果文本；
/// - 其余控制字符（图片/脚注占位等）丢弃；连续空白折叠为单个空格。
fn doc_paragraphs(text: &str) -> Vec<String> {
    fn flush(cur: &mut String, out: &mut Vec<String>) {
        let joined = cur
            .split('|')
            .map(|p| p.split_whitespace().collect::<Vec<_>>().join(" "))
            .filter(|p| !p.is_empty())
            .collect::<Vec<_>>()
            .join(" | ");
        if !joined.is_empty() {
            out.push(joined);
        }
        cur.clear();
    }

    let mut out = Vec::new();
    let mut cur = String::new();
    let mut field_state = 0u8; // 0 正常；1 域指令（丢弃）；2 域结果（保留）
    let mut prev_cell_mark = false;
    for ch in text.chars() {
        match ch {
            '\u{13}' => {
                field_state = 1;
                continue;
            }
            '\u{14}' => {
                field_state = 2;
                continue;
            }
            '\u{15}' => {
                field_state = 0;
                continue;
            }
            _ => {}
        }
        if field_state == 1 {
            continue;
        }
        match ch {
            '\r' | '\u{0b}' | '\u{0c}' => {
                flush(&mut cur, &mut out);
                prev_cell_mark = false;
            }
            '\u{07}' => {
                if prev_cell_mark {
                    // 行结束标记：结束当前表格行（空单元格已折叠，不单独成块）。
                    flush(&mut cur, &mut out);
                    prev_cell_mark = false;
                } else {
                    if !cur.trim().is_empty() {
                        cur.push_str(" | ");
                    }
                    prev_cell_mark = true;
                }
            }
            '\u{1e}' => {
                cur.push('-');
                prev_cell_mark = false;
            }
            '\t' => {
                cur.push(' ');
                prev_cell_mark = false;
            }
            '\u{1f}' => {}
            c if c.is_control() => {}
            c => {
                cur.push(c);
                prev_cell_mark = false;
            }
        }
    }
    flush(&mut cur, &mut out);
    out
}

/// Word 97-2003 `.doc`：OLE 复合文档 → WordDocument/0Table|1Table → FIB → Clx/Pcdt/PlcPcd → 正文。
fn doc_blocks(bytes: &[u8]) -> Result<Vec<Block>> {
    if bytes.len() > MAX_DOC_BYTES {
        return Err(AppError::Internal(format!(
            ".doc 文件过大（{} 字节，解析上限 {} 字节）",
            bytes.len(),
            MAX_DOC_BYTES
        )));
    }
    let word_doc = read_cfb_stream(bytes, "WordDocument")?;
    // FibBase 32 字节 + FIB 变长区；fcClx 位于 0x01A2，固定读取前需保证长度足够。
    if word_doc.len() < 0x1AA {
        return Err(AppError::Internal(
            ".doc 的 WordDocument 流过短，不是有效的 Word 97-2003 文档".into(),
        ));
    }
    let ident = le_u16(&word_doc, 0).unwrap_or(0);
    if ident != 0xA5EC {
        return Err(AppError::Internal(format!(
            ".doc 的 WordDocument 标识异常（0x{ident:04X}），可能不是 Word 文档或已损坏"
        )));
    }
    let n_fib = le_u16(&word_doc, 2).unwrap_or(0);
    if n_fib < 0x00C1 {
        return Err(AppError::Internal(format!(
            "旧版 Word 格式（nFib=0x{n_fib:04X}，Word 6/95 或更早）暂不支持，仅支持 Word 97-2003 .doc"
        )));
    }
    let flags = le_u16(&word_doc, 0x0A).unwrap_or(0);
    if flags & 0x0100 != 0 {
        return Err(AppError::Internal(".doc 已加密（fEncrypted），无法提取正文".into()));
    }
    let table_name = if flags & 0x0200 != 0 { "1Table" } else { "0Table" };
    // 个别生成器写入的表流名与 fWhichTblStm 标志不一致：首选标志指定流，缺失时回退另一张表。
    let table = read_cfb_stream(bytes, table_name).or_else(|_| {
        let other = if table_name == "1Table" { "0Table" } else { "1Table" };
        read_cfb_stream(bytes, other)
    })?;
    let ccp_text = le_u32(&word_doc, 0x4C).unwrap_or(0) as usize;
    if ccp_text == 0 {
        return Ok(Vec::new());
    }
    if ccp_text > MAX_DOC_CHARS {
        return Err(AppError::Internal(format!(
            ".doc 正文 {ccp_text} 字符，超过解析上限 {MAX_DOC_CHARS} 字符"
        )));
    }
    let fc_clx = le_u32(&word_doc, 0x01A2)
        .ok_or_else(|| AppError::Internal(".doc 缺少 fcClx".into()))? as usize;
    let lcb_clx = le_u32(&word_doc, 0x01A6)
        .ok_or_else(|| AppError::Internal(".doc 缺少 lcbClx".into()))? as usize;
    if lcb_clx == 0 {
        return Err(AppError::Internal(".doc 缺少 Clx 文本片段表（lcbClx=0）".into()));
    }
    let clx_end = fc_clx
        .checked_add(lcb_clx)
        .ok_or_else(|| AppError::Internal(".doc Clx 范围溢出".into()))?;
    let clx = table
        .get(fc_clx..clx_end)
        .ok_or_else(|| AppError::Internal(".doc 的 Clx 超出表流范围".into()))?;
    let pieces = doc_pieces(clx, ccp_text)?;
    let mut text = String::new();
    let mut chars = 0usize;
    for (cp_start, cp_end, fc, compressed) in pieces {
        let part = decode_doc_piece(&word_doc, cp_start, cp_end, fc, compressed)?;
        chars += part.chars().count();
        if chars > MAX_DOC_CHARS {
            return Err(AppError::Internal(format!(
                ".doc 正文超过解析上限 {MAX_DOC_CHARS} 字符"
            )));
        }
        text.push_str(&part);
    }
    let mut blocks = Vec::new();
    for (i, p) in doc_paragraphs(&text).into_iter().enumerate() {
        blocks.push(Block { text: p, locator: format!("段落 {}", i + 1) });
    }
    Ok(blocks)
}

/// 一次分类（含降级）的完整结果。
struct Classification {
    added: Vec<DiffChange>,
    removed: Vec<DiffChange>,
    modified: Vec<DiffModified>,
    limitations: Vec<String>,
    degraded: bool,
}

fn to_diff_change(b: &Block) -> DiffChange {
    DiffChange { text: b.text.clone(), locator: b.locator.clone() }
}

fn changes(blocks: &[Block]) -> Vec<DiffChange> {
    blocks.iter().map(to_diff_change).collect()
}

/// 先裁剪公共前后缀，再做 LCS 差异 → removed/added，最后把相似的 removed+added 配对为 modified。
///
/// 正常规模下输出（文本、顺序、tie-break、locator）与原二维 DP 实现逐项一致；
/// 规模过大时按 `LCS_ROW_BYTES_CAP` / `PAIR_*_CAP` 降级并写入 limitations（degraded=true），
/// 返回结构仍合法，耗时与内存有界。
fn classify(from: &[Block], to: &[Block]) -> Classification {
    // 1) 公共前缀：旧贪心遇到相等块总是匹配，裁剪不改变结果。
    let max_prefix = from.len().min(to.len());
    let mut prefix = 0;
    while prefix < max_prefix && from[prefix].text == to[prefix].text {
        prefix += 1;
    }
    // 2) 公共后缀：仅当后缀块在两侧都唯一时才裁剪（见 safe_common_suffix 注释）。
    let suffix = safe_common_suffix(from, to, prefix);
    let from_mid = &from[prefix..from.len() - suffix];
    let to_mid = &to[prefix..to.len() - suffix];
    let n = from_mid.len();
    let m = to_mid.len();

    let mut limitations = Vec::new();
    let mut degraded = false;
    let mut lcs_degraded = false;
    let (removed, added) = if n == 0 || m == 0 {
        (changes(from_mid), changes(to_mid))
    } else {
        let words = m.div_ceil(64);
        let row_bytes = (n + 1).saturating_mul(words).saturating_mul(8);
        if row_bytes > LCS_WORK_BYTES_CAP {
            // 规模保护：不做逐块 LCS，整体视为删除 + 新增（仍返回合法的 added/removed/modified）。
            lcs_degraded = true;
            degraded = true;
            limitations.push(format!(
                "差异规模过大（中间段 {n}×{m} 块，位并行 LCS 需处理约 {:.1} MiB 位图，超过 {} MiB 工作量上限），已降级为整体增删，未做逐块对齐",
                row_bytes as f64 / (1024.0 * 1024.0),
                LCS_WORK_BYTES_CAP / (1024 * 1024),
            ));
            (changes(from_mid), changes(to_mid))
        } else {
            bitset_lcs_diff(from_mid, to_mid)
        }
    };

    // 3) 相似度配对：正常规模完全沿用旧实现（按 removed 顺序扫描全部 added，取相似度最高者，
    //    同分取后者）；规模过大时改为按位置配对，避免 O(R×A) 次相似度计算卡死。
    let rl: Vec<usize> = removed.iter().map(|c| c.text.chars().count()).collect();
    let al: Vec<usize> = added.iter().map(|c| c.text.chars().count()).collect();
    let sum_r: usize = rl.iter().copied().sum();
    let sum_a: usize = al.iter().copied().sum();
    let comparisons = removed.len().saturating_mul(added.len());
    let char_work = removed
        .len()
        .saturating_mul(sum_a)
        .saturating_add(added.len().saturating_mul(sum_r));
    let positional =
        lcs_degraded || comparisons > PAIR_COMPARISONS_CAP || char_work > PAIR_CHAR_WORK_CAP;
    if positional {
        if lcs_degraded {
            if !removed.is_empty() && !added.is_empty() {
                limitations.push(format!(
                    "删除 {} 块 × 新增 {} 块规模过大，未做全局相似度配对，改按位置配对为修改项",
                    removed.len(),
                    added.len()
                ));
            }
        } else {
            degraded = true;
            limitations.push(format!(
                "删除 {} 块 × 新增 {} 块超过精确相似度配对规模上限（{} 次比较 / {} 字符工作量），已改为按位置配对为修改项，未做全局最优匹配",
                removed.len(),
                added.len(),
                PAIR_COMPARISONS_CAP,
                PAIR_CHAR_WORK_CAP
            ));
        }
    }
    let (modified, removed, added) = if positional {
        positional_pair(removed, added, &rl, &al)
    } else {
        exact_pair(removed, added, &rl, &al)
    };

    Classification { added, removed, modified, limitations, degraded }
}

/// 仅当公共后缀中每一块文本在 `from`/`to` 全文中都只出现一次时，才裁剪该后缀。
///
/// 该条件下后缀文本不出现在任何前缀里，因此任何 LCS 都必然按位匹配整段后缀，裁剪前后的
/// 贪心回溯结果完全相同。若存在重复块，直接裁剪会改变 tie-break 选中的重复项（例如
/// `from=[c,b]` / `to=[a,d,c,b,d,b]` 时旧实现匹配靠前那个 b），故此时不裁剪，交给位集 LCS 原样处理。
fn safe_common_suffix(from: &[Block], to: &[Block], prefix: usize) -> usize {
    let max_suffix = from
        .len()
        .saturating_sub(prefix)
        .min(to.len().saturating_sub(prefix));
    if max_suffix == 0 {
        return 0;
    }
    let mut from_count: HashMap<&str, usize> = HashMap::with_capacity(from.len());
    for b in from {
        *from_count.entry(b.text.as_str()).or_insert(0) += 1;
    }
    let mut to_count: HashMap<&str, usize> = HashMap::with_capacity(to.len());
    for b in to {
        *to_count.entry(b.text.as_str()).or_insert(0) += 1;
    }
    let mut s = 0;
    while s < max_suffix {
        let f = &from[from.len() - 1 - s];
        let t = &to[to.len() - 1 - s];
        if f.text != t.text {
            break;
        }
        if from_count.get(f.text.as_str()).copied().unwrap_or(0) != 1
            || to_count.get(t.text.as_str()).copied().unwrap_or(0) != 1
        {
            break;
        }
        s += 1;
    }
    s
}

/// 与原 `classify` 完全一致的配对：按 removed 顺序，为每个 removed 选未使用 added 中相似度最高者
/// （`>=` 使同分时后者胜出，阈值 0.4），成功的组成 modified，其余保留为 removed/added。
fn exact_pair(
    removed: Vec<DiffChange>,
    added: Vec<DiffChange>,
    rl: &[usize],
    al: &[usize],
) -> (Vec<DiffModified>, Vec<DiffChange>, Vec<DiffChange>) {
    let mut removed_used = vec![false; removed.len()];
    let mut added_used = vec![false; added.len()];
    let mut modified = Vec::new();
    for ri in 0..removed.len() {
        let mut best: Option<usize> = None;
        let mut best_sim = SIMILARITY_THRESHOLD;
        for ai in 0..added.len() {
            if added_used[ai] {
                continue;
            }
            let sim = similarity(&removed[ri].text, &added[ai].text, rl[ri], al[ai]);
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
    (modified, removed, added)
}

/// 降级配对：只比较同位置的 removed/added（O(min(R,A)) 次），相似度达标才组成 modified。
/// 全量重写且每块都是“相似改写”时仍能得到逐块修改项，但不再做全局最优匹配。
fn positional_pair(
    removed: Vec<DiffChange>,
    added: Vec<DiffChange>,
    rl: &[usize],
    al: &[usize],
) -> (Vec<DiffModified>, Vec<DiffChange>, Vec<DiffChange>) {
    let pairs = removed.len().min(added.len());
    let mut removed_used = vec![false; removed.len()];
    let mut added_used = vec![false; added.len()];
    let mut modified = Vec::new();
    for k in 0..pairs {
        if similarity(&removed[k].text, &added[k].text, rl[k], al[k]) >= SIMILARITY_THRESHOLD {
            removed_used[k] = true;
            added_used[k] = true;
            modified.push(DiffModified {
                before: removed[k].text.clone(),
                after: added[k].text.clone(),
                locator: added[k].locator.clone(),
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
    (modified, removed, added)
}

/// 取位向量前 `k` 位（低位在前）中 1 的个数。
#[inline]
fn popcount_first(row: &[u64], k: usize) -> usize {
    let full = k / 64;
    let rem = k % 64;
    let mut c = 0usize;
    for w in &row[..full] {
        c += w.count_ones() as usize;
    }
    if rem > 0 {
        c += (row[full] & ((1u64 << rem) - 1)).count_ones() as usize;
    }
    c
}

/// 用 `from[i]` 的匹配位集把位集 LCS 状态 `s` 推进一行：
/// `x = s | matches; y = (s << 1) | 1; s = x & !(x - y)`。
/// `x - y` 按 64 位字带借位计算；x、y 都是 m 位宽内的数，高位补 0 不影响结果。
#[inline]
fn bitset_row_step(s: &mut [u64], matches: &[u64], x: &mut [u64], diff: &mut [u64]) {
    let words = s.len();
    let mut carry = 1u64;
    let mut borrow = 0u64;
    for k in 0..words {
        let sk = s[k];
        let xk = sk | matches[k];
        let yk = (sk << 1) | carry;
        carry = sk >> 63;
        let (d1, b1) = xk.overflowing_sub(yk);
        let (d2, b2) = d1.overflowing_sub(borrow);
        diff[k] = d2;
        borrow = (b1 as u64) | (b2 as u64);
        x[k] = xk;
    }
    for k in 0..words {
        s[k] = x[k] & !diff[k];
    }
}

/// 把 `text` 在反向 `to` 中的所有位置写进匹配位集：bit (m - 1 - j) 对应 to[j]。
fn fill_matches(matches: &mut [u64], rev_pos: &HashMap<&str, Vec<u32>>, text: &str) {
    matches.fill(0);
    if let Some(ps) = rev_pos.get(text) {
        for &p in ps {
            matches[(p >> 6) as usize] |= 1u64 << (p & 63);
        }
    }
}

/// 取窗口中第 `idx` 位（`base` 为该行在窗口里的字偏移）。
#[inline]
fn window_bit(window: &[u64], base: usize, idx: usize) -> usize {
    ((window[base + idx / 64] >> (idx % 64)) & 1) as usize
}

/// 位并行 LCS（Hyyrö / Allison–Dix 的位集递推）：`rows[i]` 的位向量编码后缀 DP 行的差分，
/// 其前 `k` 位中 1 的个数即 `LCS(from[i..], to[m-k..])`（`k = m - j` 时为 `LCS(from[i..], to[j..])`）。
///
/// - 时间：O(n*m/64 + n + m)。先自 n-1 向 0 递推一遍（仅存检查点），重建时每个块再从
///   检查点反向重算 K 行（K ≈ √n），常数约 2 倍。
/// - 空间：O((n/K + K) * m/64) 个字 ≈ O(√n * m/64)。10000×10000 块约 0.25 MiB
///   （完整位图约 12.0 MiB；旧二维 DP 763 MiB），5000×5000 块约 0.09 MiB。
/// - 回溯沿用旧实现的判定：失配时 `L(i+1,j) >= L(i,j+1)` 优先删除 `from[i]`，否则新增 `to[j]`；
///   配合按行增量的 popcount，removed/added 的文本、顺序与 tie-break 和旧 DP 完全一致。
fn bitset_lcs_diff(from: &[Block], to: &[Block]) -> (Vec<DiffChange>, Vec<DiffChange>) {
    let n = from.len();
    let m = to.len();
    if n == 0 {
        return (Vec::new(), changes(to));
    }
    if m == 0 {
        return (changes(from), Vec::new());
    }
    let words = m.div_ceil(64);
    // 反向 to 的位置索引：bit (m - 1 - j) 对应 to[j]。
    let mut rev_pos: HashMap<&str, Vec<u32>> = HashMap::new();
    for (j, b) in to.iter().enumerate() {
        rev_pos.entry(b.text.as_str()).or_default().push((m - 1 - j) as u32);
    }

    // 检查点：只存 rows[0], rows[K], rows[2K]...（K ≈ √n）；重建第 b 块时从 rows[(b+1)K]
    // 反向重算 K 行到窗口，避免保存 n 行完整位图（旧实现是 n×m 个 usize）。
    let step = ((n as f64).sqrt().ceil() as usize).max(1);
    let checkpoint_count = (n - 1) / step + 1;
    let mut checkpoints = vec![0u64; checkpoint_count * words];
    let mut s = vec![0u64; words];
    let mut x = vec![0u64; words];
    let mut diff = vec![0u64; words];
    let mut matches = vec![0u64; words];
    // 第一遍：自 n-1 向 0 递推，仅在 i 为 K 的倍数时落检查点（rows[n] 为零向量，不需保存）。
    for i in (0..n).rev() {
        fill_matches(&mut matches, &rev_pos, &from[i].text);
        bitset_row_step(&mut s, &matches, &mut x, &mut diff);
        if i % step == 0 {
            let c = i / step;
            checkpoints[c * words..(c + 1) * words].copy_from_slice(&s);
        }
    }

    let mut removed = Vec::new();
    let mut added = Vec::new();
    let mut i = 0usize;
    let mut j = 0usize;
    let mut k = m; // 当前有效位数：m - j
    let mut window: Vec<u64> = Vec::new();
    let mut blk_start = 0usize;
    let mut cnt_i = 0usize; // L(i, j)
    let mut cnt_ip1 = 0usize; // L(i + 1, j)

    while i < n && j < m {
        if i % step == 0 {
            // 进入新块 [blk_start, blk_end)：窗口保存 rows[blk_start..=blk_end]。
            blk_start = i;
            let blk_end = (blk_start + step).min(n);
            let win_rows = blk_end - blk_start + 1;
            window.clear();
            window.resize(win_rows * words, 0);
            if blk_end < n {
                // blk_end 是 K 的倍数且 < n：用对应检查点作为窗口末行。
                let c = blk_end / step;
                window[(win_rows - 1) * words..win_rows * words]
                    .copy_from_slice(&checkpoints[c * words..(c + 1) * words]);
            }
            // 由窗口末行反向重算至 blk_start；blk_end == n 时末行为零向量 rows[n]。
            for r in (blk_start..blk_end).rev() {
                fill_matches(&mut matches, &rev_pos, &from[r].text);
                let next = (r + 1 - blk_start) * words;
                let cur = (r - blk_start) * words;
                s.copy_from_slice(&window[next..next + words]);
                bitset_row_step(&mut s, &matches, &mut x, &mut diff);
                window[cur..cur + words].copy_from_slice(&s);
            }
            cnt_i = popcount_first(&window[0..words], k);
            cnt_ip1 = popcount_first(&window[words..2 * words], k);
        }
        let ri = (i - blk_start) * words;
        let rip1 = (i + 1 - blk_start) * words;
        if from[i].text == to[j].text {
            // 匹配：i、j 同时 +1，k 减 1。
            let nk = k - 1;
            let next_cnt_i = cnt_ip1 - window_bit(&window, rip1, nk);
            i += 1;
            j += 1;
            k = nk;
            cnt_i = next_cnt_i;
            // 到达下一块边界（i 为 K 的倍数）时不在这里取窗口外的行，下一轮重建窗口时统一算。
            if i < n && i % step != 0 {
                let base = (i + 1 - blk_start) * words;
                cnt_ip1 = popcount_first(&window[base..base + words], k);
            }
        } else {
            // 与旧实现相同的 tie-break：L(i+1,j) >= L(i,j+1) 时删除 from[i]，否则新增 to[j]。
            let l_add = cnt_i - window_bit(&window, ri, k - 1);
            let l_del = cnt_ip1;
            if l_del >= l_add {
                removed.push(to_diff_change(&from[i]));
                i += 1;
                cnt_i = cnt_ip1;
                if i < n && i % step != 0 {
                    let base = (i + 1 - blk_start) * words;
                    cnt_ip1 = popcount_first(&window[base..base + words], k);
                }
            } else {
                added.push(to_diff_change(&to[j]));
                j += 1;
                k -= 1;
                cnt_i -= window_bit(&window, ri, k);
                cnt_ip1 -= window_bit(&window, rip1, k);
            }
        }
    }
    while i < n {
        removed.push(to_diff_change(&from[i]));
        i += 1;
    }
    while j < m {
        added.push(to_diff_change(&to[j]));
        j += 1;
    }
    (removed, added)
}

/// 公共前缀 + 后缀占比相似度（按 Unicode 标量，与原实现逐位一致；`alen`/`blen` 为预先算好的字符数）。
fn similarity(a: &str, b: &str, alen: usize, blen: usize) -> f64 {
    if alen == 0 || blen == 0 {
        return 0.0;
    }
    let mut prefix = 0;
    for (x, y) in a.chars().zip(b.chars()) {
        if x != y {
            break;
        }
        prefix += 1;
    }
    let mut suffix = 0;
    let a_rest = alen - prefix;
    let b_rest = blen - prefix;
    for (x, y) in a.chars().rev().zip(b.chars().rev()) {
        if suffix >= a_rest || suffix >= b_rest {
            break;
        }
        if x != y {
            break;
        }
        suffix += 1;
    }
    (2.0 * (prefix + suffix) as f64) / (alen + blen) as f64
}
