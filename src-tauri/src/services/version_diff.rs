//! S5 版本对比（复用 S4b diff.rs）：文本/Office/PDF 内容差异、图片像素差异、二进制元数据差异。

use crate::cas;
use crate::error::{AppError, Result};
use crate::models::{DiffBlock, ImageDiff, Version, VersionDiff, VersionDiffMeta, VersionMeta};
use crate::services::{diff, version};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use rusqlite::Connection;
use std::path::Path;

const IMAGE_EXTS: &[&str] = &["png", "jpg", "jpeg", "webp", "gif", "bmp"];
/// 图片逐像素对比上限：超过任一项则跳过像素对比（degraded + limitation），避免 OOM/卡死。
const MAX_IMAGE_PIXELS: u64 = 40_000_000;
const MAX_IMAGE_SIDE: u32 = 12_000;
/// 缩略图/差异图最大边（控制 PNG data URL 体积）。
const THUMB_MAX_SIDE: u32 = 720;
/// 任一 RGBA 通道差 > 8 视为该像素变化。
const CHANNEL_DIFF_THRESHOLD: u8 = 8;

fn read_blob(conn: &Connection, v: &Version) -> Result<Vec<u8>> {
    let storage = cas::blob_storage_path(conn, &v.blob_hash)?
        .ok_or_else(|| AppError::NotFound(format!("快照缺失：{}", v.blob_hash)))?;
    std::fs::read(&storage).map_err(AppError::Io)
}

fn ext_of(v: &Version) -> String {
    v.source_path
        .as_deref()
        .and_then(|s| Path::new(s).extension())
        .map(|e| e.to_string_lossy().to_lowercase())
        .unwrap_or_default()
}

fn meta(v: &Version) -> VersionMeta {
    VersionMeta {
        size: v.size,
        hash: v.blob_hash.clone(),
        source_path: v.source_path.clone(),
        ext: ext_of(v),
        created_at: v.created_at.clone(),
    }
}

fn is_image_ext(ext: &str) -> bool {
    IMAGE_EXTS.contains(&ext)
}

/// 跨平台 basename：同时按 `/` 与 `\` 切分（Windows 路径在 macOS 上也能正确取文件名）。
fn basename_any(path: &str) -> &str {
    path.rsplit(['/', '\\']).next().unwrap_or(path)
}

fn display_name(v: &Version) -> String {
    let base = v.source_path.as_deref().map(basename_any).unwrap_or("").trim();
    if base.is_empty() {
        "未知文件".to_string()
    } else {
        base.to_string()
    }
}

fn binary_diff(
    from_version_id: i64,
    to_version_id: i64,
    metadata: Option<VersionDiffMeta>,
    note: String,
) -> VersionDiff {
    VersionDiff {
        from_version_id,
        to_version_id,
        kind: "binary".into(),
        blocks: Vec::new(),
        metadata,
        note: Some(note),
        image_diff: None,
    }
}

pub fn diff_versions(conn: &Connection, from_version_id: i64, to_version_id: i64) -> Result<VersionDiff> {
    let from = version::version_by_id(conn, from_version_id)?;
    let to = version::version_by_id(conn, to_version_id)?;
    let from_bytes = read_blob(conn, &from)?;
    let to_bytes = read_blob(conn, &to)?;
    let metadata = VersionDiffMeta { from: meta(&from), to: meta(&to) };
    let from_ext = ext_of(&from);
    let to_ext = ext_of(&to);
    let ext = if to_ext.is_empty() { from_ext.clone() } else { to_ext.clone() };

    // 跨文件 guard：两个版本的 file_id 不同（或扩展名不同）时，禁止把 A 文件内容当 B 文件旧版做内容对比。
    let different_file = matches!((from.file_id, to.file_id), (Some(a), Some(b)) if a != b);
    if different_file || from_ext != to_ext {
        return Ok(binary_diff(
            from_version_id,
            to_version_id,
            Some(metadata),
            format!(
                "两个版本来自不同文件（旧：{} / 新：{}），无法做内容级对比；请在版本历史中选择同一文件的版本。",
                display_name(&from),
                display_name(&to)
            ),
        ));
    }

    if is_image_ext(&ext) {
        return Ok(image_diff_versions(
            from_version_id,
            to_version_id,
            &from_bytes,
            &to_bytes,
            &from_ext,
            &to_ext,
            Some(metadata),
        ));
    }

    if diff::is_text_ext(&ext) {
        let d = diff::extract_diff(&from_bytes, &to_bytes, &ext);
        if !d.degraded {
            let mut blocks = Vec::new();
            for c in d.removed {
                blocks.push(DiffBlock {
                    kind: "deleted".into(),
                    text: Some(c.text),
                    old_text: None,
                    new_text: None,
                    locator: Some(c.locator),
                });
            }
            for c in d.added {
                blocks.push(DiffBlock {
                    kind: "added".into(),
                    text: Some(c.text),
                    old_text: None,
                    new_text: None,
                    locator: Some(c.locator),
                });
            }
            for m in d.modified {
                blocks.push(DiffBlock {
                    kind: "modified".into(),
                    text: None,
                    old_text: Some(m.before),
                    new_text: Some(m.after),
                    locator: Some(m.locator),
                });
            }
            return Ok(VersionDiff {
                from_version_id,
                to_version_id,
                kind: "text".into(),
                blocks,
                metadata: Some(metadata),
                note: None,
                image_diff: None,
            });
        }
        // 解析失败（.doc 加密/损坏/Word6、PDF 无文本层、OOXML 损坏等）→ 明确说明原因，不编造内容变更。
        let mut reasons = d.limitations;
        if reasons.is_empty() {
            reasons.push(format!("无法可靠解析 .{ext} 内容，降级为元数据差异，不编造内容变更"));
        }
        let hint = match ext.as_str() {
            "doc" => "请确认 .doc 是未加密的 Word 97-2003 文档（暂不支持 Word 6/95 等更早格式；超大文档会跳过解析）",
            "pdf" => "PDF 可能没有可提取的文本层、已加密或已损坏",
            "docx" | "pptx" | "xlsx" => "Office 文件可能已加密、损坏或不是有效的 OOXML 包",
            _ => "文件可能为空、已加密或不是有效文本",
        };
        return Ok(binary_diff(
            from_version_id,
            to_version_id,
            Some(metadata),
            format!(
                "{}；{}；字节数 {} → {}（仅元数据）。",
                reasons.join("；"),
                hint,
                from_bytes.len(),
                to_bytes.len()
            ),
        ));
    }

    // 其它二进制：仅元数据差异（明确写出类型与字节数，不用含糊的「二进制如 PPTX」）。
    let label = if ext.is_empty() { "该文件".to_string() } else { format!(".{ext} 文件") };
    Ok(binary_diff(
        from_version_id,
        to_version_id,
        Some(metadata),
        format!(
            "{label}暂不支持内容级对比，仅比较元数据；字节数 {} → {}。可用本地工具分别打开。",
            from_bytes.len(),
            to_bytes.len()
        ),
    ))
}

// ===== 图片像素级对比 =====

#[derive(Debug, Clone, Copy)]
struct ProbeInfo {
    width: u32,
    height: u32,
    format: Option<image::ImageFormat>,
}

/// 只读图片头拿尺寸/格式（不整图解码）；损坏或非图片返回 Err。
fn probe_image(bytes: &[u8]) -> std::result::Result<ProbeInfo, String> {
    let res = std::panic::catch_unwind(|| {
        let reader = image::ImageReader::new(std::io::Cursor::new(bytes))
            .with_guessed_format()
            .map_err(|e| format!("无法识别图片格式：{e}"))?;
        let format = reader.format();
        let (width, height) =
            reader.into_dimensions().map_err(|e| format!("无法读取图片尺寸：{e}"))?;
        Ok::<ProbeInfo, String>(ProbeInfo { width, height, format })
    });
    match res {
        Ok(r) => r,
        Err(_) => Err("图片解码器发生异常".into()),
    }
}

fn decode_image_rgba(bytes: &[u8]) -> std::result::Result<image::RgbaImage, String> {
    let res = std::panic::catch_unwind(|| {
        image::load_from_memory(bytes).map(|img| img.to_rgba8()).map_err(|e| format!("图片解码失败：{e}"))
    });
    match res {
        Ok(r) => r,
        Err(_) => Err("图片解码器发生异常".into()),
    }
}

fn image_too_large(width: u32, height: u32) -> bool {
    (width as u64) * (height as u64) > MAX_IMAGE_PIXELS
        || width as u64 > MAX_IMAGE_SIDE as u64
        || height as u64 > MAX_IMAGE_SIDE as u64
}

fn media_type_for(format: Option<image::ImageFormat>, ext: &str) -> String {
    let detected = match format {
        Some(image::ImageFormat::Png) => Some("image/png"),
        Some(image::ImageFormat::Jpeg) => Some("image/jpeg"),
        Some(image::ImageFormat::Gif) => Some("image/gif"),
        Some(image::ImageFormat::WebP) => Some("image/webp"),
        Some(image::ImageFormat::Bmp) => Some("image/bmp"),
        _ => None,
    };
    detected
        .map(str::to_string)
        .unwrap_or_else(|| {
            match ext {
                "png" => "image/png",
                "jpg" | "jpeg" => "image/jpeg",
                "gif" => "image/gif",
                "webp" => "image/webp",
                "bmp" => "image/bmp",
                _ => "application/octet-stream",
            }
            .to_string()
        })
}

/// 计算缩略图目标尺寸（最大边约 720px，保持宽高比）。
fn fit_thumbnail(width: u32, height: u32) -> (u32, u32) {
    let max_side = width.max(height).max(1);
    if max_side <= THUMB_MAX_SIDE {
        return (width.max(1), height.max(1));
    }
    let scale = THUMB_MAX_SIDE as f64 / max_side as f64;
    let tw = ((width as f64) * scale).round().max(1.0) as u32;
    let th = ((height as f64) * scale).round().max(1.0) as u32;
    (tw, th)
}

fn make_thumbnail(img: &image::RgbaImage) -> image::RgbaImage {
    let (tw, th) = fit_thumbnail(img.width(), img.height());
    if tw == img.width() && th == img.height() {
        img.clone()
    } else {
        image::imageops::resize(img, tw, th, image::imageops::FilterType::Triangle)
    }
}

/// PNG data URL（`data:image/png;base64,...`）。512 级像素图用默认 PNG 压缩，控制响应体积。
fn encode_png_data_url(img: &image::RgbaImage) -> Result<String> {
    use image::ImageEncoder as _;
    let mut buf: Vec<u8> = Vec::new();
    image::codecs::png::PngEncoder::new(&mut buf)
        .write_image(img.as_raw(), img.width(), img.height(), image::ExtendedColorType::Rgba8)
        .map_err(|e| AppError::Internal(format!("PNG 编码失败：{e}")))?;
    Ok(format!("data:image/png;base64,{}", STANDARD.encode(&buf)))
}

fn thumbnail_data_url(bytes: &[u8]) -> Option<String> {
    let rgba = decode_image_rgba(bytes).ok()?;
    let thumb = make_thumbnail(&rgba);
    encode_png_data_url(&thumb).ok()
}

/// 图片版本对比：像素级差异 + 缩略图 + 红/灰差异遮罩。
/// - 同尺寸：逐像素 RGBA；changedPixels=任一通道差>8 的像素数；bbox=[x,y,w,h]；
///   meanAbsDiff=全图 RGBA 通道绝对差均值（0..255）；diffDataUrl=旧图灰化 + 变化像素标红。
/// - 尺寸不同/过大：changed* 置 0，degraded=true，limitation 说明；仍尽量给 from/to 缩略图。
/// - 解码失败：走 kind="binary" + 明确 note。
fn image_diff_versions(
    from_version_id: i64,
    to_version_id: i64,
    from_bytes: &[u8],
    to_bytes: &[u8],
    from_ext: &str,
    to_ext: &str,
    metadata: Option<VersionDiffMeta>,
) -> VersionDiff {
    let from_probe = probe_image(from_bytes);
    let to_probe = probe_image(to_bytes);
    if from_probe.is_err() || to_probe.is_err() {
        let mut sides: Vec<&str> = Vec::new();
        let mut detail = String::new();
        if let Err(e) = &from_probe {
            sides.push("旧版本");
            detail = e.clone();
        }
        if let Err(e) = &to_probe {
            sides.push("新版本");
            if detail.is_empty() {
                detail = e.clone();
            } else if detail != *e {
                detail = format!("{detail}；{e}");
            }
        }
        return binary_diff(
            from_version_id,
            to_version_id,
            metadata,
            format!(
                "图片内容无法解码（{}）：{}，仅比较元数据；字节数 {} → {}。支持 png/jpg/jpeg/webp/gif/bmp，请检查文件是否损坏或格式不受支持。",
                sides.join("、"),
                detail,
                from_bytes.len(),
                to_bytes.len()
            ),
        );
    }
    let from_info = from_probe.expect("checked ok");
    let to_info = to_probe.expect("checked ok");
    let from_media_type = media_type_for(from_info.format, from_ext);
    let to_media_type = media_type_for(to_info.format, to_ext);

    let from_big = image_too_large(from_info.width, from_info.height);
    let to_big = image_too_large(to_info.width, to_info.height);
    if from_big || to_big {
        let from_data_url = if from_big { None } else { thumbnail_data_url(from_bytes) };
        let to_data_url = if to_big { None } else { thumbnail_data_url(to_bytes) };
        let mut limitation = format!(
            "图片过大（旧：{}×{}，新：{}×{}；逐像素对比上限 {} 像素或单边 {} 像素），已跳过逐像素对比与差异图，仅比较元数据。",
            from_info.width, from_info.height, to_info.width, to_info.height, MAX_IMAGE_PIXELS, MAX_IMAGE_SIDE
        );
        if from_big && to_big {
            limitation.push_str("两个版本均过大，未生成缩略图。");
        } else if from_big {
            limitation.push_str("旧版本过大，未生成旧图缩略图。");
        } else {
            limitation.push_str("新版本过大，未生成新图缩略图。");
        }
        return VersionDiff {
            from_version_id,
            to_version_id,
            kind: "image".into(),
            blocks: Vec::new(),
            metadata,
            note: None,
            image_diff: Some(ImageDiff {
                from_media_type,
                to_media_type,
                from_width: from_info.width,
                from_height: from_info.height,
                to_width: to_info.width,
                to_height: to_info.height,
                from_pixels: from_info.width as u64 * from_info.height as u64,
                to_pixels: to_info.width as u64 * to_info.height as u64,
                changed_pixels: 0,
                changed_ratio: 0.0,
                mean_abs_diff: 0.0,
                bbox: None,
                from_data_url,
                to_data_url,
                diff_data_url: None,
                degraded: true,
                limitation: Some(limitation),
            }),
        };
    }

    let from_rgba = match decode_image_rgba(from_bytes) {
        Ok(img) => img,
        Err(e) => {
            return binary_diff(
                from_version_id,
                to_version_id,
                metadata,
                format!(
                    "旧版本图片解码失败：{e}，仅比较元数据；字节数 {} → {}。请检查文件是否损坏。",
                    from_bytes.len(),
                    to_bytes.len()
                ),
            )
        }
    };
    let to_rgba = match decode_image_rgba(to_bytes) {
        Ok(img) => img,
        Err(e) => {
            return binary_diff(
                from_version_id,
                to_version_id,
                metadata,
                format!(
                    "新版本图片解码失败：{e}，仅比较元数据；字节数 {} → {}。请检查文件是否损坏。",
                    from_bytes.len(),
                    to_bytes.len()
                ),
            )
        }
    };

    let (fw, fh) = from_rgba.dimensions();
    let (tw, th) = to_rgba.dimensions();

    if (fw, fh) != (tw, th) {
        let from_data_url = encode_png_data_url(&make_thumbnail(&from_rgba)).ok();
        let to_data_url = encode_png_data_url(&make_thumbnail(&to_rgba)).ok();
        return VersionDiff {
            from_version_id,
            to_version_id,
            kind: "image".into(),
            blocks: Vec::new(),
            metadata,
            note: None,
            image_diff: Some(ImageDiff {
                from_media_type,
                to_media_type,
                from_width: fw,
                from_height: fh,
                to_width: tw,
                to_height: th,
                from_pixels: fw as u64 * fh as u64,
                to_pixels: tw as u64 * th as u64,
                changed_pixels: 0,
                changed_ratio: 0.0,
                mean_abs_diff: 0.0,
                bbox: None,
                from_data_url,
                to_data_url,
                diff_data_url: None,
                degraded: true,
                limitation: Some(format!(
                    "图片尺寸变化（旧：{fw}×{fh} → 新：{tw}×{th}），不做逐像素对比，仅展示缩略图。"
                )),
            }),
        };
    }

    // 同尺寸：逐像素 RGBA 对比。同时在缩略图分辨率上记录变化桶，避免再分配一张整图尺寸的遮罩。
    let (thumb_w, thumb_h) = fit_thumbnail(fw, fh);
    let from_raw = from_rgba.as_raw();
    let to_raw = to_rgba.as_raw();
    let total = fw as u64 * fh as u64;
    let mut changed_pixels: u64 = 0;
    let mut abs_sum: u64 = 0;
    let mut min_x = u32::MAX;
    let mut min_y = u32::MAX;
    let mut max_x = 0u32;
    let mut max_y = 0u32;
    let mut mask = vec![false; (thumb_w as usize) * (thumb_h as usize)];
    for y in 0..fh {
        let row = (y as usize) * (fw as usize) * 4;
        let ty = ((y as u64 * thumb_h as u64) / fh as u64) as usize;
        for x in 0..fw {
            let i = row + (x as usize) * 4;
            let dr = from_raw[i].abs_diff(to_raw[i]) as u64;
            let dg = from_raw[i + 1].abs_diff(to_raw[i + 1]) as u64;
            let db = from_raw[i + 2].abs_diff(to_raw[i + 2]) as u64;
            let da = from_raw[i + 3].abs_diff(to_raw[i + 3]) as u64;
            abs_sum += dr + dg + db + da;
            if dr > CHANNEL_DIFF_THRESHOLD as u64
                || dg > CHANNEL_DIFF_THRESHOLD as u64
                || db > CHANNEL_DIFF_THRESHOLD as u64
                || da > CHANNEL_DIFF_THRESHOLD as u64
            {
                changed_pixels += 1;
                min_x = min_x.min(x);
                max_x = max_x.max(x);
                min_y = min_y.min(y);
                max_y = max_y.max(y);
                let tx = ((x as u64 * thumb_w as u64) / fw as u64) as usize;
                mask[ty * thumb_w as usize + tx] = true;
            }
        }
    }
    let changed_ratio = if total > 0 { changed_pixels as f64 / total as f64 } else { 0.0 };
    let mean_abs_diff = if total > 0 { abs_sum as f64 / (total as f64 * 4.0) } else { 0.0 };
    let bbox = if changed_pixels > 0 {
        Some([min_x, min_y, max_x - min_x + 1, max_y - min_y + 1])
    } else {
        None
    };

    let from_thumb = make_thumbnail(&from_rgba);
    let to_thumb = make_thumbnail(&to_rgba);
    let from_data_url = encode_png_data_url(&from_thumb).ok();
    let to_data_url = encode_png_data_url(&to_thumb).ok();

    // 差异图：旧图灰化，变化像素（缩略图桶）标红；无变化时整张为灰度旧图。
    let mut diff_thumb = from_thumb;
    for y in 0..thumb_h {
        for x in 0..thumb_w {
            let changed = mask[(y * thumb_w + x) as usize];
            let px = diff_thumb.get_pixel_mut(x, y);
            if changed {
                *px = image::Rgba([239, 51, 64, 255]);
            } else {
                let lum = (px[0] as f32 * 0.299 + px[1] as f32 * 0.587 + px[2] as f32 * 0.114).round() as u8;
                *px = image::Rgba([lum, lum, lum, 255]);
            }
        }
    }
    let diff_data_url = encode_png_data_url(&diff_thumb).ok();

    VersionDiff {
        from_version_id,
        to_version_id,
        kind: "image".into(),
        blocks: Vec::new(),
        metadata,
        note: None,
        image_diff: Some(ImageDiff {
            from_media_type,
            to_media_type,
            from_width: fw,
            from_height: fh,
            to_width: tw,
            to_height: th,
            from_pixels: fw as u64 * fh as u64,
            to_pixels: tw as u64 * th as u64,
            changed_pixels,
            changed_ratio,
            mean_abs_diff,
            bbox,
            from_data_url,
            to_data_url,
            diff_data_url,
            degraded: false,
            limitation: None,
        }),
    }
}
