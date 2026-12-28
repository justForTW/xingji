//! V1.1 审查 P1 #9：diff 内存/算法优化验收测试。
//!
//! 覆盖：
//! 1. 小 diff 语义（新增/删除/修改/未变、顺序、locator、相似度阈值、tie-break），
//!    并与原 `vec![vec![0usize; m+1]; n+1]` 二维 DP + 原相似度配对逐项对比（随机语料）。
//! 2. 5000–10000 块规模：相同 / 少量改动 / 全改，均在 5s 预算内完成且结构合法。
//! 3. 降级保护：超过 LCS 位集内存上限 / 精确配对规模上限的输入不 OOM、耗时有界、结构合法。

use std::time::{Duration, Instant};
use xingji_lib::services::diff::{self, Block};

/// 单项/整体耗时预算（与审查意见中的“<5s”一致）。
const BUDGET: Duration = Duration::from_secs(5);

fn txt(tokens: &[&str]) -> Vec<u8> {
    tokens.join("\n").into_bytes()
}

/// 参考实现：旧版二维 DP LCS + 旧版 classify 配对（仅用于小规模对照）。
#[derive(Debug, PartialEq)]
struct RefResult {
    added: Vec<(String, String)>,
    removed: Vec<(String, String)>,
    modified: Vec<(String, String, String)>, // (before, after, locator)
}

fn ref_blocks(tokens: &[&str]) -> Vec<Block> {
    tokens
        .iter()
        .enumerate()
        .map(|(i, t)| Block { text: t.to_string(), locator: format!("段落 {}", i + 1) })
        .collect()
}

fn ref_similarity(a: &str, b: &str) -> f64 {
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
    while suffix < ac.len() - prefix
        && suffix < bc.len() - prefix
        && ac[ac.len() - 1 - suffix] == bc[bc.len() - 1 - suffix]
    {
        suffix += 1;
    }
    (2.0 * (prefix + suffix) as f64) / (ac.len() + bc.len()) as f64
}

fn ref_classify(from: &[Block], to: &[Block]) -> RefResult {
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
    let mut removed: Vec<Block> = Vec::new();
    let mut added: Vec<Block> = Vec::new();
    let (mut i, mut j) = (0usize, 0usize);
    while i < n && j < m {
        if from[i].text == to[j].text {
            i += 1;
            j += 1;
        } else if dp[i + 1][j] >= dp[i][j + 1] {
            removed.push(from[i].clone());
            i += 1;
        } else {
            added.push(to[j].clone());
            j += 1;
        }
    }
    while i < n {
        removed.push(from[i].clone());
        i += 1;
    }
    while j < m {
        added.push(to[j].clone());
        j += 1;
    }

    // 旧 classify：removed 顺序扫描全部未使用 added，取相似度最高（同分后者覆盖）。
    let mut removed_used = vec![false; removed.len()];
    let mut added_used = vec![false; added.len()];
    let mut modified: Vec<(String, String, String)> = Vec::new();
    for ri in 0..removed.len() {
        let mut best: Option<usize> = None;
        let mut best_sim = 0.4;
        for ai in 0..added.len() {
            if added_used[ai] {
                continue;
            }
            let sim = ref_similarity(&removed[ri].text, &added[ai].text);
            if sim >= best_sim {
                best_sim = sim;
                best = Some(ai);
            }
        }
        if let Some(ai) = best {
            removed_used[ri] = true;
            added_used[ai] = true;
            modified.push((
                removed[ri].text.clone(),
                added[ai].text.clone(),
                added[ai].locator.clone(),
            ));
        }
    }
    let removed: Vec<(String, String)> = removed
        .into_iter()
        .enumerate()
        .filter(|(idx, _)| !removed_used[*idx])
        .map(|(_, b)| (b.text, b.locator))
        .collect();
    let added: Vec<(String, String)> = added
        .into_iter()
        .enumerate()
        .filter(|(idx, _)| !added_used[*idx])
        .map(|(_, b)| (b.text, b.locator))
        .collect();
    RefResult { added, removed, modified }
}

/// 断言 extract_diff 输出与原二维 DP 参考实现逐项一致（文本、顺序、locator）。
#[track_caller]
fn assert_matches_old_reference(from: &[&str], to: &[&str]) -> diff::StructuredDiff {
    let got = diff::extract_diff(&txt(from), &txt(to), "txt");
    let want = ref_classify(&ref_blocks(from), &ref_blocks(to));
    let got_added: Vec<(String, String)> =
        got.added.iter().map(|c| (c.text.clone(), c.locator.clone())).collect();
    let got_removed: Vec<(String, String)> =
        got.removed.iter().map(|c| (c.text.clone(), c.locator.clone())).collect();
    let got_modified: Vec<(String, String, String)> = got
        .modified
        .iter()
        .map(|m| (m.before.clone(), m.after.clone(), m.locator.clone()))
        .collect();
    assert_eq!(got_added, want.added, "added mismatch from={from:?} to={to:?}");
    assert_eq!(got_removed, want.removed, "removed mismatch from={from:?} to={to:?}");
    assert_eq!(got_modified, want.modified, "modified mismatch from={from:?} to={to:?}");
    assert!(!got.degraded, "小规模输入不应降级：from={from:?} to={to:?}");
    assert!(got.limitations.is_empty(), "小规模输入不应有限制说明：{:?}", got.limitations);
    got
}

// ===== 1. 小 diff 语义 =====

#[test]
fn small_diff_added_removed_modified_and_locators() {
    // 未变：全空、非降级。
    let d = diff::extract_diff("第一段\n第二段".as_bytes(), "第一段\n第二段".as_bytes(), "txt");
    assert!(d.added.is_empty() && d.removed.is_empty() && d.modified.is_empty());
    assert!(!d.degraded && d.limitations.is_empty());

    // 中间新增：added 的 locator 取自 to 的段落号。
    let d = diff::extract_diff("甲\n乙".as_bytes(), "甲\n新增\n乙".as_bytes(), "txt");
    let added: Vec<_> = d.added.iter().map(|c| (c.text.as_str(), c.locator.as_str())).collect();
    assert_eq!(added, vec![("新增", "段落 2")]);
    assert!(d.removed.is_empty() && d.modified.is_empty());
    assert!(!d.degraded);

    // 删除：removed 的 locator 取自 from 的段落号，顺序按 from。
    let d = diff::extract_diff("甲\n乙\n丙\n丁".as_bytes(), "甲\n丙".as_bytes(), "txt");
    let removed: Vec<_> = d.removed.iter().map(|c| (c.text.as_str(), c.locator.as_str())).collect();
    assert_eq!(removed, vec![("乙", "段落 2"), ("丁", "段落 4")]);
    assert!(d.added.is_empty() && d.modified.is_empty());

    // 修改：相似度达标 → modified（before 来自 from，after/locator 来自 to）。
    let d = diff::extract_diff("结论：通过".as_bytes(), "结论：驳回".as_bytes(), "txt");
    assert!(d.added.is_empty() && d.removed.is_empty());
    assert_eq!(d.modified.len(), 1);
    assert_eq!(d.modified[0].before, "结论：通过");
    assert_eq!(d.modified[0].after, "结论：驳回");
    assert_eq!(d.modified[0].locator, "段落 1");
    assert!(!d.degraded && d.limitations.is_empty());
}

#[test]
fn small_diff_combined_order_and_pairing() {
    // from: 开头 旧一 保留甲 旧二 结尾
    // to:   开头 新一 新增项 保留甲 新二 结尾
    // 期望 removed=[旧一,旧二]，added=[新一,新增项,新二] → 旧一↔新一、旧二↔新二 归 modified，
    // 新增项保留 added；modified 顺序按 removed 顺序，locator 取自对应 added 在 to 中的段落号。
    let from = ["开头", "旧一", "保留甲", "旧二", "结尾"];
    let to = ["开头", "新一", "新增项", "保留甲", "新二", "结尾"];
    let d = assert_matches_old_reference(&from, &to);
    assert!(d.removed.is_empty(), "removed: {:?}", d.removed);
    let added: Vec<_> = d.added.iter().map(|c| (c.text.as_str(), c.locator.as_str())).collect();
    assert_eq!(added, vec![("新增项", "段落 3")]);
    let modified: Vec<_> = d
        .modified
        .iter()
        .map(|m| (m.before.as_str(), m.after.as_str(), m.locator.as_str()))
        .collect();
    assert_eq!(
        modified,
        vec![("旧一", "新一", "段落 2"), ("旧二", "新二", "段落 5")],
        "modified 顺序应按 removed 顺序且 locator 取自 to"
    );
}

#[test]
fn similarity_threshold_boundary_matches_old() {
    // 2*(prefix+suffix)/(len_a+len_b) == 0.4（在阈值上，旧实现用 >= 归为 modified）。
    let d = assert_matches_old_reference(&["abcde"], &["abxyz"]);
    assert_eq!(d.modified.len(), 1);
    assert_eq!(d.modified[0].before, "abcde");
    assert_eq!(d.modified[0].after, "abxyz");
    assert!(d.added.is_empty() && d.removed.is_empty());

    // 低于阈值（0.2）→ 不配对，保持 removed + added。
    let d = assert_matches_old_reference(&["abcde"], &["axxyz"]);
    assert!(d.modified.is_empty());
    assert_eq!(d.removed.len(), 1);
    assert_eq!(d.added.len(), 1);
    assert_eq!(d.removed[0].text, "abcde");
    assert_eq!(d.added[0].text, "axxyz");
}

#[test]
fn duplicate_blocks_keep_old_tie_break_and_order() {
    // 旧实现优先删除（dp[i+1][j] >= dp[i][j+1]），且重复 b 只匹配靠前的那一个；
    // 此例公共后缀 "b" 是重复块，不能被安全裁剪掉，否则 added 顺序会变。
    let from = ["c", "b"];
    let to = ["a", "d", "c", "b", "d", "b"];
    let d = assert_matches_old_reference(&from, &to);
    assert!(d.removed.is_empty(), "removed: {:?}", d.removed);
    assert!(d.modified.is_empty(), "modified: {:?}", d.modified);
    let added: Vec<_> = d.added.iter().map(|c| (c.text.as_str(), c.locator.as_str())).collect();
    assert_eq!(
        added,
        vec![("a", "段落 1"), ("d", "段落 2"), ("d", "段落 5"), ("b", "段落 6")]
    );

    // 唯一公共后缀可安全裁剪（不走位集也会得到相同结果）：前部改动，尾部唯一块原样匹配。
    let from = ["旧头", "唯一尾一", "唯一尾二", "唯一尾三"];
    let to = ["新头", "唯一尾一", "唯一尾二", "唯一尾三"];
    let d = assert_matches_old_reference(&from, &to);
    assert_eq!(d.modified.len(), 1);
    assert_eq!(d.modified[0].before, "旧头");
    assert_eq!(d.modified[0].after, "新头");
    assert!(d.removed.is_empty() && d.added.is_empty());
}

#[test]
fn unicode_blocks_are_counted_by_scalar_not_bytes() {
    // 相似度按 Unicode 标量计数（与原实现一致）；多字节字符不得退化成按字节比较。
    let d = assert_matches_old_reference(&["甲乙丙丁"], &["甲乙戊己"]);
    // prefix=2, suffix=0 → 2*2/8 = 0.5 → modified
    assert_eq!(d.modified.len(), 1);
    assert_eq!(d.modified[0].before, "甲乙丙丁");
    assert_eq!(d.modified[0].after, "甲乙戊己");

    // emoji（4 字节）也不得错位。
    let d = assert_matches_old_reference(&["😀😀😀甲"], &["😀😀😀乙"]);
    assert_eq!(d.modified.len(), 1);
    assert_eq!(d.modified[0].before, "😀😀😀甲");
    assert_eq!(d.modified[0].after, "😀😀😀乙");
}

#[test]
fn extract_text_behavior_unchanged() {
    assert_eq!(
        diff::extract_text("第一段\n第二段".as_bytes(), "txt").as_deref(),
        Some("第一段\n第二段")
    );
    assert_eq!(diff::extract_text("   \n\n".as_bytes(), "txt"), None);
    assert_eq!(diff::extract_text(b"", "txt"), None);
    assert_eq!(diff::extract_text(b"abc", "unsupported-ext"), None);
    assert!(diff::is_text_ext("txt"));
    assert!(diff::is_text_ext("docx"));
    // v0.5.4：.doc（Word 97-2003）与 PDF 文本层纳入文本级对比。
    assert!(diff::is_text_ext("doc"));
    assert!(diff::is_text_ext("pdf"));
    assert!(!diff::is_text_ext("bin"));
}

/// 确定性 LCG（不引入 rand 依赖）。
struct Lcg(u64);
impl Lcg {
    fn next(&mut self) -> usize {
        self.0 = self
            .0
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        (self.0 >> 33) as usize
    }
    fn below(&mut self, n: usize) -> usize {
        self.next() % n
    }
}

#[test]
fn random_small_corpus_matches_old_dp_reference() {
    // 小字母表：大量重复块，专打 LCS tie-break / 删除优先 / 同分配对。
    let small = ["甲", "乙", "丙", "丁"];
    let mut rng = Lcg(0x5eed_1234_abcd_ef01);
    for _ in 0..350 {
        let n = rng.below(10);
        let m = rng.below(10);
        let from: Vec<&str> = (0..n).map(|_| small[rng.below(small.len())]).collect();
        let to: Vec<&str> = (0..m).map(|_| small[rng.below(small.len())]).collect();
        assert_matches_old_reference(&from, &to);
    }

    // 大字母表：公共后缀多为唯一块（触发安全后缀裁剪），同样必须与旧 DP 一致。
    let big: Vec<String> = (0..24).map(|k| format!("段{:02}号", k)).collect();
    let big: Vec<&str> = big.iter().map(|s| s.as_str()).collect();
    let mut rng = Lcg(0x0ddc_0ffe_e0a1_2345);
    for _ in 0..350 {
        let n = rng.below(10);
        let m = rng.below(10);
        let from: Vec<&str> = (0..n).map(|_| big[rng.below(big.len())]).collect();
        let to: Vec<&str> = (0..m).map(|_| big[rng.below(big.len())]).collect();
        assert_matches_old_reference(&from, &to);
    }

    // 定向：唯一公共后缀 + 前部多改动（确保安全裁剪分支被走到）。
    let from = ["A1", "A2", "唯一甲", "唯一乙", "唯一丙"];
    let to = ["B1", "B2", "唯一甲", "唯一乙", "唯一丙"];
    let d = assert_matches_old_reference(&from, &to);
    assert_eq!(d.modified.len(), 2);
    assert!(d.added.is_empty() && d.removed.is_empty() || d.added.len() == d.removed.len());
}

/// 中等规模随机语料（20–40 块）：跨过多个检查点块边界（K≈√n），覆盖匹配/删除/新增
/// 恰好落在块边界上的情形；必须与旧 DP 逐项一致。
#[test]
fn random_medium_corpus_matches_old_dp_reference() {
    let alphabet = ["甲", "乙", "丙", "丁", "戊", "己"];
    let mut rng = Lcg(0x0bad_f00d_1234_5678);
    for _ in 0..120 {
        let n = 20 + rng.below(21);
        let m = 20 + rng.below(21);
        let from: Vec<&str> = (0..n).map(|_| alphabet[rng.below(alphabet.len())]).collect();
        let to: Vec<&str> = (0..m).map(|_| alphabet[rng.below(alphabet.len())]).collect();
        assert_matches_old_reference(&from, &to);
    }
}

// ===== 2. 5000–10000 块规模 =====

fn base_block(i: usize) -> String {
    format!("K{:05}V", i)
}

/// 相同文档：公共前缀整段裁掉，应接近 O(n)，不降级。
#[test]
fn scale_unchanged_5000_and_10000_blocks() {
    for n in [5_000usize, 10_000] {
        let lines: Vec<String> = (0..n).map(base_block).collect();
        let bytes = lines.join("\n").into_bytes();
        let start = Instant::now();
        let d = diff::extract_diff(&bytes, &bytes, "txt");
        let elapsed = start.elapsed();
        assert!(d.added.is_empty() && d.removed.is_empty() && d.modified.is_empty());
        assert!(!d.degraded && d.limitations.is_empty());
        assert!(elapsed < BUDGET, "unchanged n={n} elapsed={elapsed:?}");
        eprintln!("[v03_diff] unchanged n={n}: {elapsed:?}");
    }
}

/// 少量改动（2 处修改、1 处删除、末尾新增 1 块）：必须走精确语义，结果与预期逐项一致。
#[test]
fn scale_few_changes_5000_and_10000_blocks() {
    for n in [5_000usize, 10_000] {
        let from: Vec<String> = (0..n).map(base_block).collect();
        let removed_at = n / 2;
        let mut to: Vec<String> = Vec::with_capacity(n);
        for (i, line) in from.iter().enumerate() {
            if i == 10 {
                to.push(format!("K{:05}X", i));
            } else if i == removed_at {
                // 删除
            } else if i == n - 1 {
                to.push(format!("K{:05}Y", i));
            } else {
                to.push(line.clone());
            }
        }
        to.push("Z99999Q".to_string()); // 末尾新增

        let fb = from.join("\n").into_bytes();
        let tb = to.join("\n").into_bytes();
        let start = Instant::now();
        let d = diff::extract_diff(&fb, &tb, "txt");
        let elapsed = start.elapsed();
        assert!(elapsed < BUDGET, "few-changes n={n} elapsed={elapsed:?}");
        assert!(!d.degraded, "少量改动不应降级：{:?}", d.limitations);
        assert!(d.limitations.is_empty(), "limitations: {:?}", d.limitations);

        let z_loc = format!("段落 {n}");
        let r_loc = format!("段落 {}", removed_at + 1);
        let added: Vec<_> = d.added.iter().map(|c| (c.text.as_str(), c.locator.as_str())).collect();
        assert_eq!(added, vec![("Z99999Q", z_loc.as_str())]);
        let removed_block = base_block(removed_at);
        let removed: Vec<_> = d.removed.iter().map(|c| (c.text.as_str(), c.locator.as_str())).collect();
        assert_eq!(removed, vec![(removed_block.as_str(), r_loc.as_str())]);
        let modified: Vec<_> = d
            .modified
            .iter()
            .map(|m| (m.before.as_str(), m.after.as_str(), m.locator.as_str()))
            .collect();
        let e10 = format!("K{:05}X", 10);
        let e_last = format!("K{:05}Y", n - 1);
        let b10 = base_block(10);
        let b_last = base_block(n - 1);
        let last_loc = format!("段落 {}", n - 1);
        assert_eq!(
            modified,
            vec![
                (b10.as_str(), e10.as_str(), "段落 11"),
                (b_last.as_str(), e_last.as_str(), last_loc.as_str()),
            ]
        );
        eprintln!("[v03_diff] few-changes n={n}: {elapsed:?} (added=1, removed=1, modified=2)");
    }
}

/// 全改（每块都被改写、互不相等）：5000–10000 块须在 5s 内返回合法结构；
/// 逐对相似度会达到 O(R×A)，故精确配对超阈值后走“按位置配对”的降级保护。
#[test]
fn scale_all_changed_5000_and_10000_blocks() {
    for n in [5_000usize, 10_000] {
        let from: Vec<String> = (0..n).map(base_block).collect();
        let to: Vec<String> = (0..n).map(|i| format!("K{:05}X", i)).collect();
        let fb = from.join("\n").into_bytes();
        let tb = to.join("\n").into_bytes();
        let start = Instant::now();
        let d = diff::extract_diff(&fb, &tb, "txt");
        let elapsed = start.elapsed();
        assert!(elapsed < BUDGET, "all-changed n={n} elapsed={elapsed:?}");
        assert!(d.degraded, "全改大规模应标记为降级配对");
        assert!(
            d.limitations.iter().any(|l| l.contains("按位置配对")),
            "limitations: {:?}",
            d.limitations
        );
        // 每块都被改写且相似 → 全部按位置归为 modified，无剩余 added/removed。
        assert!(d.added.is_empty() && d.removed.is_empty());
        assert_eq!(d.modified.len(), n);
        for (k, m) in d.modified.iter().enumerate() {
            assert_eq!(m.before, format!("K{:05}V", k));
            assert_eq!(m.after, format!("K{:05}X", k));
            assert_eq!(m.locator, format!("段落 {}", k + 1));
        }
        eprintln!(
            "[v03_diff] all-changed n={n}: {elapsed:?} (modified={}, degraded={})",
            d.modified.len(),
            d.degraded
        );
    }
}

/// 中等规模全改（2000 块，R×A = 4,000,000 达精确配对上限）仍走精确语义，不降级。
#[test]
fn moderate_all_changed_2000_keeps_exact_pairing() {
    let n = 2_000usize;
    let from: Vec<String> = (0..n).map(base_block).collect();
    let to: Vec<String> = (0..n).map(|i| format!("K{:05}X", i)).collect();
    let fb = from.join("\n").into_bytes();
    let tb = to.join("\n").into_bytes();
    let start = Instant::now();
    let d = diff::extract_diff(&fb, &tb, "txt");
    let elapsed = start.elapsed();
    assert!(elapsed < BUDGET, "moderate all-changed elapsed={elapsed:?}");
    assert!(!d.degraded, "2000×2000 全改仍在精确配对阈值内：{:?}", d.limitations);
    assert!(d.added.is_empty() && d.removed.is_empty());
    assert_eq!(d.modified.len(), n);
    for (k, m) in d.modified.iter().enumerate() {
        assert_eq!(m.before, format!("K{:05}V", k));
        assert_eq!(m.after, format!("K{:05}X", k));
        assert_eq!(m.locator, format!("段落 {}", k + 1));
    }
    eprintln!("[v03_diff] moderate all-changed n={n}: {elapsed:?} (exact pairing, 4M comparisons)");
}

// ===== 3. 降级保护 =====

/// 字符工作量超限（R×A 不大但块文本很长）时：不做 O(R×A×文本长度) 的全局相似度扫描，
/// 改为按位置配对并标记降级，返回结构合法。
#[test]
fn long_blocks_with_many_pairs_degrade_pairing_by_char_work() {
    let n = 400usize;
    let filler = "甲".repeat(900);
    let from: Vec<String> = (0..n).map(|i| format!("{i:04}V{filler}")).collect();
    let to: Vec<String> = (0..n).map(|i| format!("{i:04}X{filler}")).collect();
    let fb = from.join("\n").into_bytes();
    let tb = to.join("\n").into_bytes();
    let start = Instant::now();
    let d = diff::extract_diff(&fb, &tb, "txt");
    let elapsed = start.elapsed();

    assert!(elapsed < BUDGET, "long-blocks elapsed={elapsed:?}");
    assert!(d.degraded, "字符工作量超限应降级配对");
    assert!(
        d.limitations.iter().any(|l| l.contains("按位置配对")),
        "limitations: {:?}",
        d.limitations
    );
    assert!(d.added.is_empty() && d.removed.is_empty());
    assert_eq!(d.modified.len(), n);
    for (k, m) in d.modified.iter().enumerate() {
        assert_eq!(m.before, format!("{k:04}V{filler}"));
        assert_eq!(m.after, format!("{k:04}X{filler}"));
        assert_eq!(m.locator, format!("段落 {}", k + 1));
    }
    eprintln!("[v03_diff] long-blocks n={n}: {elapsed:?} (char-work pairing fallback)");
}

/// 超过位集 LCS 内存上限（32 MiB）的输入：不做逐块对齐，整体增删 + 按位置配对，
/// 仍返回合法结构且耗时受控（旧二维 DP 在这个规模需要约 2.6 GiB）。
#[test]
fn oversized_input_degrades_gracefully_within_budget() {
    let n = 18_000usize;
    let from: Vec<String> = (0..n).map(|i| format!("甲{:05}", i)).collect();
    let to: Vec<String> = (0..n).map(|i| format!("乙{:05}", i)).collect();
    let fb = from.join("\n").into_bytes();
    let tb = to.join("\n").into_bytes();
    let start = Instant::now();
    let d = diff::extract_diff(&fb, &tb, "txt");
    let elapsed = start.elapsed();

    assert!(elapsed < BUDGET, "oversized elapsed={elapsed:?}");
    assert!(d.degraded, "超大规模输入应走降级保护");
    assert!(
        d.limitations.iter().any(|l| l.contains("规模过大")),
        "limitations: {:?}",
        d.limitations
    );
    // 结构合法：每个 from 块要么 removed 要么 modified；每个 to 块要么 added 要么 modified。
    assert_eq!(d.modified.len() + d.removed.len(), n, "removed+modified 应覆盖 from");
    assert_eq!(d.modified.len() + d.added.len(), n, "added+modified 应覆盖 to");
    assert!(!d.modified.is_empty(), "按位置相似配对应识别出改写块");
    for m in &d.modified {
        assert!(m.locator.starts_with("段落 "), "locator: {}", m.locator);
        assert!(m.before.starts_with('甲'));
        assert!(m.after.starts_with('乙'));
    }
    eprintln!(
        "[v03_diff] oversized n={n}: {elapsed:?} (modified={}, removed={}, added={}, degraded={})",
        d.modified.len(),
        d.removed.len(),
        d.added.len(),
        d.degraded
    );
}

/// 降级结构约束：即使互相都不相似（按位置也配不上），也必须把全部块归入 added/removed 且不 panic。
#[test]
fn oversized_dissimilar_input_returns_added_removed_only() {
    let n = 18_000usize;
    // 两侧文本完全不同且唯一：公共前后缀为 0，无法按位置配对。
    let from: Vec<String> = (0..n).map(|i| format!("AAAA{:05}甲", i)).collect();
    let to: Vec<String> = (0..n).map(|i| format!("ZZZZ{:05}乙", i)).collect();
    let fb = from.join("\n").into_bytes();
    let tb = to.join("\n").into_bytes();
    let start = Instant::now();
    let d = diff::extract_diff(&fb, &tb, "txt");
    let elapsed = start.elapsed();

    assert!(elapsed < BUDGET, "oversized dissimilar elapsed={elapsed:?}");
    assert!(d.degraded);
    assert_eq!(d.removed.len(), n);
    assert_eq!(d.added.len(), n);
    assert!(d.modified.is_empty());
    assert_eq!(d.removed[0].text, "AAAA00000甲");
    assert_eq!(d.added[0].text, "ZZZZ00000乙");
    assert_eq!(d.removed[0].locator, "段落 1");
    assert_eq!(d.added[0].locator, "段落 1");
    eprintln!("[v03_diff] oversized-dissimilar n={n}: {elapsed:?}");
}
