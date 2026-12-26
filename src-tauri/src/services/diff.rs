use crate::error::{AppError, Result};
use serde::Serialize;
use std::collections::HashMap;
use std::io::Read;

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
            let c = classify(&f, &t);
            StructuredDiff {
                added: c.added,
                removed: c.removed,
                modified: c.modified,
                limitations: c.limitations,
                degraded: c.degraded,
            }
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
