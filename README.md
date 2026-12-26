# 行迹 · 个人工作管理系统（xingji）

> 🌐 项目主页：<https://justfortw.github.io/xingji/> ｜ ⬇️ [下载 v0.1.0](https://github.com/justForTW/xingji/releases) ｜ 📖 [使用说明](docs/release/使用说明.md) ｜ 🎨 [明亮科幻设计纲领](docs/DESIGN-LIGHT-SCI-FI.md) ｜ 📊 [测试报告](docs/release/测试报告.md)
>


本地优先的个人工作管理系统：专题—任务—工作目录—逻辑文档—版本—成果闭环 + AI 能力。
设计基线：《个人工作管理系统需求规格书 V1.1》《个人工作台_高保真交互原型.html》《开发计划 V1.0》（位于上级目录）。
新增范围：周期 AI 工作总结（周/月/季度/半年/年，FR-34 扩展）。

## 技术栈
Tauri 2 + Vue 3 / TypeScript + Pinia + Vue Router；Rust 本地服务；SQLite（WAL）元数据；SHA-256 内容寻址快照仓库（S2）。

## 目录与并行分工
| 路径 | 内容 | 负责 |
|---|---|---|
| docs/CONTRACT.md | 命令契约/类型/错误码（共享基线，改动须通知 lead） | lead |
| src-tauri/migrations/0001_init.sql | 核心库表（共享基线） | lead |
| src-tauri/ | Rust 服务与 Tauri 壳 | rust-core → file-version → ai |
| src/ | Vue 前端（设计系统/页面/stores/API 层） | frontend-core |
| spikes/ | S0 技术验证 PoC 与结论 | spikes |
| tests/ | AC 验收集成测试 | lead |

## 开发命令
```sh
pnpm install          # 前端依赖
pnpm dev              # 浏览器开发（无 Tauri 时 API 层自动走 mock）
pnpm build            # vue-tsc 类型检查 + vite build → dist/
pnpm test             # vitest
cd src-tauri && cargo test    # Rust 单元/集成测试
cd src-tauri && cargo tauri dev   # 桌面调试（需 pnpm dev 或 beforeDevCommand）
```

## 迭代路线
S0 验证+骨架 → S1 任务闭环(AC-01) → S2 文件与版本(AC-02~05,07) → S3 归档备份(AC-06,08) → S4 AI(AC-09~15，含周期总结) → S5 增强发布。
当前：S0/S1 并行进行中。
