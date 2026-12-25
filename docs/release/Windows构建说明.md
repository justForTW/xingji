# Windows 构建说明（行迹 S5）

## 本机限制（重要）

- **本机 macOS 无法可靠交叉编译 Tauri 到 Windows**：Tauri 的 Windows 产物（exe/NSIS 安装器）依赖 Windows 原生工具链（MSVC、WebView2、NSIS），且载体 npm 闭包的 `.node` 预编译与 Node 运行时按平台分发。**Windows exe 由 CI 的 `windows-latest` runner 产出**，不在 macOS 本机生成。
- macOS 本机仅可靠产出 `darwin-arm64` 的 `.app`/`.dmg`。
- 签名/公证需外部证书：macOS 需 Developer ID（签名+公证），Windows 需代码签名证书（signtool）。CI 默认不签名（配置就绪即可）。

## 一、CI 自动构建（推荐）

`.github/workflows/build.yml` 提供 `macos-latest` + `windows-latest` 矩阵：

1. checkout → setup Node 24 / pnpm 9 / Rust stable → Rust 缓存。
2. `pnpm install --frozen-lockfile`（前端依赖）。
3. `sh scripts/prepare-carrier.sh --platform <darwin-arm64|win-x64>`（按平台准备载体）。
4. `pnpm tauri build`（前端构建 + Rust release + 打包）。
5. upload 产物：
   - macOS：`src-tauri/target/release/bundle/dmg/*.dmg`、`bundle/macos/*.app`。
   - Windows：`src-tauri/target/release/bundle/nsis/*.exe`（及 msi 若启用）。

触发：push 到 main / `v*` tag / PR / 手动 workflow_dispatch。

## 二、本机 Windows 构建步骤

在 **Windows x64** 机器（或 CI runner）上：

1. 安装前置：Node 24、Rust stable（MSVC 工具链）、pnpm 9、Git（含 bash）、Python 3（瘦身脚本）。
2. 安装前端依赖：`pnpm install --frozen-lockfile`。
3. 准备载体：
   ```bash
   CARGO_HOME=<repo>/.cargo-home sh scripts/prepare-carrier.sh --platform win-x64
   ```
   该脚本会：
   - 构建 `xingji-mcp.exe`（release）→ `src-tauri/binaries/xingji-mcp.exe`；
   - 下载 Node `v24.22.3` win-x64 → `spikes/harness-packaging/node-vendor.exe`；
   - 在 `vendor-node` 内 `npm rebuild` 拉取 **win 平台 `.node` 预编译**；
   - 生成 Windows 载体 wrapper `dsh-node-wrapper.cmd`（`node-vendor.exe` 运行 npm 闭包 `bin.js`）；
   - `python3 scripts/slim-closure.py --platform win-x64` 瘦身（删非 win 预编译/无关 locale/source map）。
4. 打包：`pnpm tauri build` → `src-tauri/target/release/bundle/nsis/*-setup.exe`。

## 三、打包配置（tauri.conf.json）

- `bundle.targets`: `["app", "dmg", "nsis"]`（各平台仅构建其有效目标：mac→app/dmg，win→nsis）。
- `bundle.windows.webviewInstallMode`: `downloadBootstrapper`（安装时按需下载 WebView2 运行时）。
- `bundle.nsis`: `installMode=currentUser`、`languages=[SimpChinese, English]`、`displayLanguageSelector=true`、`installerIcon=icons/icon.ico`。
- `bundle.resources`（映射到 `carrier/`）：`dsh-node-wrapper`、`node-vendor`（按平台）、`vendor-node` npm 闭包、`controlled_profile.patch.yml`、`binaries/xingji-mcp`。
- 图标：`icons/icon.ico`（Win）、`icons/icon.icns`（macOS）已由 `icon.png` 生成。

## 四、签名（需外部证书）

- **Windows**：用 `signtool sign /fd sha256 /tr <时间戳URL> /td sha256 /f <证书.pfx> /p <密码> <exe>` 对安装包与 `xingji-mcp.exe`/`node-vendor.exe` 签名；或在 CI 配置 `bundle.windows.certificateThumbprint`（证书须先导入 runner 证书存储）。
- **macOS**：`bundle.macOS.signingIdentity` 设 Developer ID，配合 `APPLE_CERTIFICATE`/`APPLE_ID`/`APPLE_PASSWORD` 公证（notarize）。

## 五、载体跨平台注意

- Node 运行时与 npm 闭包 `.node` 预编译**按平台**：win-x64 须用 win Node + win 预编译（`npm rebuild` 在 win runner 执行）；darwin-arm64 复用 spike ad-hoc 签名 Node。
- Windows 中文文件名/长路径/锁文件/移动磁盘须**在 Windows 实测**（NFR-04），含载体对话链路。
- wrapper：macOS 用 `dsh-node-wrapper`（sh），Windows 用 `dsh-node-wrapper.cmd`；运行时按平台选择（`dshWrapperPath` 配置）。

## 六、待办（不阻塞配置就绪）

- [ ] CI windows runner 首次实跑验证 exe 产出与载体对话。
- [ ] Windows 代码签名证书接入 + signtool 实测。
- [ ] macOS Developer ID 签名 + 公证。
- [ ] Windows 中文文件名/长路径/锁文件/移动磁盘专项实测（NFR-04）。