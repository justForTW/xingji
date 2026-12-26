# 行迹 · 动效示意（task-29）

只做效果示意与方案；未改 `src/`、`src-tauri/`、`package.json`。完整评估、参数对照与待确认项见 [proposal.md](./proposal.md)。

## 打开

- 双击 `index.html`，或 `open docs/mockups/motion/index.html`（`file://` 可开；单文件、无外链、无 CDN）。
- 每个场景右上角「播放 / 重播」；顶部可「从头依次播放」「模拟 reduced-motion」；场景内控件也可直接点。
- 自检：`node scripts/mockups/motion/verify.mjs` → 47/47，控制台 0 error；重录：`bash scripts/mockups/motion/record.sh`。

## 文件

- `index.html` — 6 个可交互场景 + 暂缓/替代 + 待确认取舍
- `proposal.md` — 8 项评估、首批建议、撤销/深色/星标方案、参数对照、自检证据
- `01-liquid-morph.gif` … `06-jelly-bounce.gif` — 900px 宽，0.11–1.09MB，全部 <2MB
- `keyframes/` — 26 张单帧 PNG + 6 张关键帧条（`0x-…-keyframes.png`）
- `preview-1440.png`、`preview-1024.png` — 整页预览
- `scripts/mockups/motion/` — `cdp.mjs` / `capture.mjs` / `build_gif.py` / `verify.mjs` / `record.sh`

## 6 个动效（落点 · 关键参数）

| 动效 | 行迹落点 | 参数 / 备注 |
|---|---|---|
| 01 液态融合 | 文件中心右下角加号（合并原两个「＋」） | 104px 分叉 · 45° 旋转 · 水滴桥 540ms · 弹性收回；P0 首批 |
| 02 粒子消散 | 看板卡片删除 + 6s 撤销 toast | 2px 取样 · ≤720 粒 · 右→左擦除 · 1.28× 聚回 · 6s 窗口；P1（撤销确认后） |
| 03 动态岛 | 顶栏「监听运行中 · 链路 在线」胶囊 | 220ms 变宽 · +80ms · 320ms 面板 · 收起后监听继续；P0 首批 |
| 04 空间折叠 | 版本中心 AI 变更详情（概述保留；新增/修改/删除折叠） | perspective 540px · 1.56s 展开 · 0.8s 收起 · 交替折向；P1 首批 |
| 05 流光边框 | 版本表 AI 变更总结「分析中」 | 180° 双光束 · 2.37s/圈 · 头亮尾隐 · 0.38s 淡出；P0 首批 |
| 06 弹性果冻 | 版本详情「收藏为关键版本」星标 | 49px 首弹 · 10px 回弹 · 960ms；P2 候补，需新增 `set_version_key` |

## 结论

- **推荐首批 4 个（零后端改动）：** 03 动态岛、05 流光边框、01 液态融合、04 空间折叠。
- **第二批：** 02 粒子消散（待确认「删除后 6 秒撤销」）；**候补：** 06 弹性果冻（需先做关键版本星标）。
- **暂缓：** 07 层叠卡片（无自然场景）、08 径向主题切换（需先做深色主题；局部面板替代方案见 proposal.md §3.8）。
- 需要拍板的 A–G 取舍见 proposal.md §8。
