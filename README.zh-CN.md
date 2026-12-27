# <img src="runtime/bifrost/assets/bifrost-icon.svg" width="44" align="absmiddle" alt="Bifrost" /> Bifrost — PixInsight、Siril 与 Seti Astro Suite Pro 三引擎 MCP 桥接平台

[English](README.md) | 简体中文 · [![npm version](https://img.shields.io/npm/v/bifrost-astro.svg)](https://www.npmjs.com/package/bifrost-astro)

**Bifrost**（`bifrost-astro`）是一个同时支持 **PixInsight 1.9.2+**、**Siril 1.4+** 与 **Seti Astro Suite Pro 2.0+（SASpro）** 的三引擎天文后期运行时及 AI 原生 **MCP（Model Context Protocol）** 服务器——基于统一的 **Unix Domain Socket / Windows Named Pipe** 流式 IPC 协议（`bifrost/2`）。

它可将 **PixInsight**（独立 C++20 PCL 原生模块 `Bifrost-pxm` + 嵌入式纯 ES5 兼容 PJSR 引擎，同时覆盖 1.9.2–1.9.3 SpiderMonkey 与 1.9.4+ V8）、**Siril**（免编译 `sirilpy` 实时 GUI 桥接或自动拉起的无头 `siril-cli` 工作进程）与 **Seti Astro Suite Pro**（零点击 `--run-script` PyQt6 实时 GUI 桥接 + 无头 CLI `process`/`cc`/`solve`/`quickstack`/`stack`）直接连接到 **Antigravity**、**Claude Code / Desktop**、**Cursor**、**Codex** 等 AI Agent。

---

## 让 AI Agent 自动安装

直接把仓库地址甩给你的 AI Agent（**Claude Code**、**Codex**、**Antigravity**、**Cursor**、**Gemini CLI** 等）：

```text
帮我在本机安装并配置 https://github.com/Seumi/bifrost ：自动检测我是否安装了 PixInsight、Siril 1.4+ 和/或 Seti Astro Suite Pro 2.0+，配置好对应运行时、注册 Bifrost MCP 服务与 Skills，并验证连通性。
```

<details>
<summary><strong>Agent 自动安装手册（供 AI Agent 直接按步骤执行）</strong></summary>

1. **探测本机环境**：
   - 检查操作系统（`darwin` / `win32` / `linux`）与 Node.js（`node -v`，需 `>= 20`，CI 基于 Node 22+ 验证）。
   - 检测 PixInsight（`C:\Program Files\PixInsight`、`/Applications/PixInsight` 或 `/opt/PixInsight`）、Siril 1.4+（`PATH` 或默认安装目录中的 `siril-cli`）与 Seti Astro Suite Pro 2.0+（`/Applications/SetiAstroSuitePro.app`、`SetiAstroSuitePro.exe` 或 `setiastrosuitepro`）。
2. **通过 npm 安装（推荐，零克隆零编译）或从源码构建**：
   - **npm / `npx`（最快，尤其适合 Siril / SASpro 与 PixInsight 预编译包用户）**：直接在 MCP 客户端配置 `npx -y bifrost-astro`（或全局安装 `npm i -g bifrost-astro`）。
   - **从源码构建（开发者或需要本地编译 C++ 模块）**：
     ```bash
     git clone https://github.com/Seumi/bifrost.git
     cd bifrost
     npm ci && npm run build
     ```
     产出四个 MCP 入口：`build/unified-index.js`（三引擎统一入口）、`build/index.js`（仅 PixInsight）、`build/siril-index.js`（仅 Siril）、`build/saspro-index.js`（仅 Seti Astro Suite Pro）。
3. **如已安装 PixInsight**：
   - 先识别本机 PixInsight 版本（`1.9.6+` 对应 `pi-1.9.6`，`1.9.4–1.9.5` 对应 `pi-1.9.4-1.9.5`，`1.9.2–1.9.3` 对应 `pi-1.9.2-1.9.3`），从 `https://github.com/Seumi/bifrost/releases/latest` 下载匹配版本轨道与平台的预编译包（`bifrost-pixinsight-<轨道>-windows-x64.zip`、`macos-universal.zip` / `1.9.2–1.9.3` 用 `macos-x64.zip`，或 `linux-x64.tar.gz`），并按 `SHA256SUMS.txt` 校验。*（如尚无对应 Release 资产，则按 [docs/runtime/bifrost/installation.md](docs/runtime/bifrost/installation.md) 方式 B 从源码构建。）*
   - **仅 macOS**：在签名之前先移除隔离属性：`xattr -dr com.apple.quarantine ./Bifrost-pxm.dylib`。
   - **暂停并引导用户**在 PixInsight GUI 中完成绑定许可证的本地签名步骤（Agent 严禁伪造 `.xsgn` 密钥）：
     1. 首次一次（生成本地密钥）：先确保输出目录已存在（例如 `mkdir -p ~/.bifrost/signing`），打开 **Script → Development → SigningKeys** → **务必勾选 `Local signing identity`**（切勿未勾选并填自定义 `Developer` ID）→ 指定输出 `.xssk` 路径与密码 → 点击 **Run**（确认控制台打印 `Signing keys file generated, local signing identity:`）。
     2. 首次一次（持久化激活）：打开 **Edit → Local Signing Identity…** → 选中**刚刚新生成的那个 `.xssk`** 并输入密码 → 勾选 **`Make the local signing identity persistent`** → 点击 **OK**。*（如报 `CreateLocalDeveloper(): file is not valid for the local signing identity`，通常是选到了未勾选 `Local signing identity` 生成的旧 `.xssk`、输出目录不存在导致新文件未写入，或密钥与本机 License 不匹配。）*
     3. 签名模块：**Script → Development → CodeSign** → 点 **+ Add Files** 添加 `Bifrost-pxm.<dll|dylib|so>` → 选择 `.xssk` **Keys file** 并输入密码 → 点击 **Run**（同目录生成 `Bifrost-pxm.xsgn`）。
   - 确认 PixInsight 已关闭（严禁未经用户同意强杀 PixInsight 进程），将 `Bifrost-pxm.<ext>` 与 `Bifrost-pxm.xsgn` **一起**复制到模块目录（Windows：`C:\Program Files\PixInsight\bin\`；macOS：`/Applications/PixInsight/MacOS/`；Linux：`/opt/PixInsight/bin/`）。
   - 提醒用户启动 PixInsight，首次在 **Process → Modules → Install Modules…** 注册模块，再打开 **Process → All Processes → Bifrost** 点击 **Start**。
   - 执行 `npm run bifrost:probe` 验证 `bifrost/2` 握手成功。
4. **如已安装 Siril 1.4+**：
   - 无头 `siril-cli` 模式零配置，首次工具调用自动拉起。
   - 如需实时 GUI 同步，执行 `npm run siril:install`，再提示用户在 Siril 1.4+ 中点击 **Scripts → Refresh Scripts** 并运行 **Scripts → Python Scripts → Bifrost_Bridge.py**。
5. **如已安装 Seti Astro Suite Pro 2.0+**：
   - **完全零配置开箱即用**：只要 SASpro 处于打开状态，首次工具调用即自动通过 `SetiAstroSuitePro --run-script` 挂载实时 GUI 桥接；即使未打开 GUI 也可直接调用 `run_saspro_cli` 执行无头处理。*（可选：`npm run saspro:install` 添加 Scripts 菜单入口。）*
6. **注册 MCP 服务与 Skills**：
   - 在宿主 MCP 配置中添加 `"bifrost"`（推荐 `command: "npx"`，`args: ["-y", "bifrost-astro"]`，`env: { "BIFROST_MCP_OPTIONAL_TOOLS": "all" }`；或使用本地源码构建路径 `command: "node"`，`args: ["<仓库绝对路径>/build/unified-index.js"]`）。
   - 一键零克隆安装全部 4 个内置 Skills（`bifrost`、`bifrost-siril`、`bifrost-saspro`、`astro-postprocessing-craft`）：
     ```bash
     npx -y -p bifrost-astro bifrost-install-skills --dir ~/.agents/skills
     npx -y -p bifrost-astro bifrost-install-skills --dir ~/.agents/skills --check
     ```
     *（本地源码仓库也可直接跑 `npm run skill:install -- --dir ~/.agents/skills`；传 `--skill <名称>` 可按需安装子集。）*
7. **Agent 执行红线**：
   - **严禁**在生成 `Bifrost-pxm.xsgn` 后再次运行 macOS `codesign` 或修改二进制字节（会破坏签名摘要）。
   - **严禁**未经用户确认强行终止运行中的 PixInsight 进程。
   - **严禁**伪造、打印或提交签名私钥。

</details>

---

## 核心亮点

- **PixInsight 原生 C++20 PCL 引擎（`Bifrost-pxm`，28 项操作 / 13 项原生 C++20）**：
  - 多线程 `pcl::PSFEstimator` 二维 Moffat/Gaussian 星点拟合，支持 5 区域（中心 + 四角）像场弯曲/倾斜分析、亮星同心径向光强剖面（`r = 0..14 px`）与 32-bit 星点后期伪影审计。
  - 直接像素遍历计算 65,536-bin 精确直方图（`p001..p999` 分位数、暗部/高光裁切率与 CIE `L*` 亮度）——单帧 3600 万像素 RGB 图像全套 PSF + 直方图 + WCS + 噪声测量仅约 1.2 秒。
  - **5 大原生 C++20 科学诊断算子**（旧版 PI 模块自动回退 PJSR，Siril 与 SASpro 拥有同构 32-bit NumPy 实现）：`noise_spectrum`（4 尺度 CIE `L*a*b*` 暗坑/色斑/偏度 + `baselineViewId` 处理前后纹理跌落 `>35%` 磨皮预警）、`color_spectrum`（12 色相扇区 + 发脏指数 `muddyChromaIndexPct` + `C*(L*)` 高光洗白曲线 + `∇h°` 色相断层率 + 本地参考图 `referencePath` 光谱 Diff）、`diff_audit`（背景 SNR 增益 dB vs. 星云 8×8 SSIM、`2–5 px` 振铃暗环、帕累托评分与 `Hα` `truthViewId` 真伪细节校验）、`channel_regression`（Theil-Sen + Huber IRLS 一键解算 `Ha - k*R` PCS 连续谱扣除与 HDR 缩放系数）与 `artifact_scan`（快速 Radon 卫星/飞机划痕像素端点 + `15–120 px` 亮星光学光晕溢出扫描）。
  - 离线星表查询与自动标注（`query_field_objects`，覆盖 PixInsight 自带 40 套 `.xesd` 深空数据库 `Sh2`/`LDN`/`LBN`/`Barnard`/`vdB`/`Open-Clusters` 等与 `Messier`/`NGC-IC`）；WCS 无损保留裁剪/磨砂相框/旋转裁切（`manage_metadata(action="crop_pad_wcs")`）；一次调用批量导出 `32-bit XISF + 16-bit TIFF + sRGB ICC JPG + 社交压缩版`（`save_image(deliverables=[...])`），溯源账本统一收敛至 `~/.bifrost/ledgers/`。
  - 真实 `pcl::Process` 进程目录与参数反射（直接读取出厂默认值，不受 GUI 残留参数影响，完整暴露 `[min..max]` 数值区间、枚举选项与官方说明），以及精确 WCS 天体测量与双向像素 ↔ 天球坐标（ICRS RA/Dec）换算。
  - 内置 PJSR 预处理器，自动展开 `#include <pjsr/...>` 与 `#include "..."`（含 `prelude`）、求值 `#define/#undef/#ifdef/#ifndef/#if/#else/#endif`，剥离 `#feature-*` / `#pragma` 指令并保留 ES2022 `#privateField` 语法，使官方与第三方脚本（`ImageSolver`、`AnnotateImage`、`ColorMask`、`NBtoRGBStars`、`AutoDBE` 等）无需手动打包即可无头运行。
- **引擎无关磁盘批量选片质检（`inspect_subframes`）**：
  - 纯 Node.js 直接读取磁盘 `.fit/.fits/.fts`（8/16/32/-32/-64 位，自动提取 CFA Bayer 绿通道子网格）与 `.xisf`（未压缩 + `zlib/zlib+sh/zstd/zstd+sh`），**无需打开 PixInsight、Siril 或 SASpro** 即可按 `FILTER` 分组批量测算每帧 FWHM、偏心率/拖线角、星数与天空背景，自动标记云雾/失焦/拖线/星数骤降、生成 SubframeSelector 综合权重，并支持干跑预览或非破坏性隔离移动（`moveRejectedTo` + `applyQuarantine:true`）。
- **Siril 1.4+ 引擎 —— 免费、跨平台、零编译（`runtime/siril/`）**：
  - **双运行模式自动协同**：优先连接运行中的 **Siril 实时 GUI 桥接**（`Scripts → Python Scripts → Bifrost_Bridge.py`），实现画布、ROI、撤销/重做与 STF 显示模式实时同步；未启动 GUI 时自动按需拉起受控的**无头 `siril-cli` 后台工作进程**（支持 FITS、XISF、TIFF、单反 RAW、SER、PNG、JPEG）。
  - **全量命令、管线与 NumPy 像素脚本**：直接执行任意原生 Siril 1.4 命令（`subsky`、`bgextract`、`platesolve`、`spcc`、`pcc`、`rmgreen`、`ght`、`asinh`、`mtf`、`starnet`、`deconv`、`denoise`、`pm`、`crop`、`calibrate`、`register`、`stack`）、原子化多步管线（`run_siril_pipeline`），以及带 `siril` 与 `np` 上下文的 32-bit NumPy/Python 像素脚本（`run_siril_python`）。
  - **32-bit 虚拟快照与叠加前单帧序列筛片**：通过 `manage_snapshots` 无损保存/恢复 32-bit FITS 快照以供 A/B 对比与安全回滚；支持 `inspect_sequence` / `filter_sequence` 按 FWHM、加权 FWHM、圆度与天空背景在叠加前自动筛除劣质单帧（`.seq`）。
  - **32-bit 科学诊断与星点伪影质检**：共享 `measure_image` 诊断能力（直方图、噪声、背景梯度、色偏中性度、5 区域 PSF/倾斜 + 32-bit 星点后期伪影审计——检测黑环、过曝/漂白星核、色边、色斑与非普朗克色星点，以及 WCS）。
- **Seti Astro Suite Pro 2.0+ 引擎 —— 零点击实时 GUI + 无头 CLI（`runtime/saspro/`）**：
  - **零点击实时挂载**：当 SASpro 处于打开状态时，首次工具调用自动通过 `SetiAstroSuitePro --run-script bifrost_saspro_bridge.py`（约 0.3 秒返回 `exit 0`）将持久化 `bifrost/2` 服务挂载至 PyQt6 主事件循环（约 2ms 往返、弹窗拦截防卡死、零阻塞）。
  - **动态工具目录自省与全能执行**：实时反射 `COMMAND_REGISTRY`（39 个核心命令：`abe`、`graxpert`、`background_neutral`、`sfcc`、`cosmic_clarity`、`remove_stars`、`syqon_starless`、`stat_stretch`、`ghs`、`star_stretch`、`wavescale_hdr`、`nbextract`、`plate_solve`、`aberration_ai` 等）与 `tool_registry.TOOLS`（`clahe`、`levels`、`pedestal`、`rgb_align`、`satchroma`、`texture_clarity`）的准确参数 Schema，支持原子化多步管线（`run_saspro_pipeline`）、内置 Python 3.12 + NumPy/SciPy/Astropy/OpenCV 实时脚本（`run_saspro_python`），以及即使未打开 GUI 也可运行的原生无头 CLI（`run_saspro_cli`：`process`、`cc`、`solve`、`quickstack`、`stack`）。
  - **多文档窗口、蒙版、32-bit 快照与并排对比板**：支持文档克隆、亮度蒙版绑定/反转、无阻塞批量关闭与实时自动拉伸同步、无损 32-bit 虚拟快照、`astropy.wcs` 精确天体测量，以及 2–4 视图带标题并排对比板（`render_view(viewIds=[...])`）。
- **原生内联渲染与多图并排对比**：
  - 零弹窗原生 JPEG 渲染与带标题 2–4 图并排对比板（`render_view(viewIds=[...], inline=true)`，PixInsight 与 SASpro 均支持），支持共享裁切 `rect`、一致 STF 并自动清理临时文件。
- **四种灵活的 MCP 服务入口**（`npm i -g bifrost-astro` 或 `npx -y bifrost-astro`）：
  - **`bifrost-astro` / `bifrost`**（`build/unified-index.js`）：统一三引擎服务器，自动探测并在 PixInsight、Siril 与 Seti Astro Suite Pro 间无缝切换。
  - **`bifrost-pixinsight`**（`build/index.js`）：纯 PixInsight 专用 MCP 服务器。
  - **`bifrost-siril`**（`build/siril-index.js`）：纯 Siril 1.4+ 专用 MCP 服务器（无需安装 PixInsight）。
  - **`bifrost-saspro`**（`build/saspro-index.js`）：纯 Seti Astro Suite Pro 2.0+ 专用 MCP 服务器（无需安装 PixInsight）。

---

## 项目架构

| 路径 | 职责 |
| --- | --- |
| [`runtime/bifrost/`](runtime/bifrost/) | 独立的 C++20 PCL 原生模块（`Bifrost-pxm`）、不依赖 PCL 的 `core` UDS/Named Pipe IPC 服务端（`IpcServer`），以及嵌入式纯 ES5 兼容 PJSR 协议原语（28 项 `bifrost/2` 操作，含 13 项原生 C++20 操作）。 |
| [`runtime/siril/`](runtime/siril/) | 免编译 Siril 1.4+ Python 桥接（`Bifrost_Bridge.py`、`bifrost_siril_bridge.py`）与共享 32-bit 科学测量及多视图对比板渲染模块（`siril_metrics.py`），以同一套 `bifrost/2` UDS/Named Pipe 协议同时支撑实时 GUI 与无头 `siril-cli`。 |
| [`runtime/saspro/`](runtime/saspro/) | 原创 MITNC-1.1 协议 Seti Astro Suite Pro 2.0+ PyQt6 桥接（`bifrost_saspro_bridge.py`、`Bifrost_Bridge.py`），实现零点击 `--run-script` 挂载、`bifrost/2` IPC、动态工具反射、弹窗拦截与共享 32-bit 科学指标。 |
| [`packages/contracts/`](packages/contracts/) | 版本化 `bifrost/2` 协议类型与运行时校验 Schema（`@bifrost/contracts`）。 |
| [`packages/engine/`](packages/engine/) | 持久化 NDJSON 流式 IPC 客户端、PixInsight / Siril / SASpro 会话管理器、PJSR `#include` 预处理器、测量/渲染/工作流构建器，以及经实证的 PixInsight 行为事实库（`@bifrost/engine`）。 |
| [`apps/mcp-server/`](apps/mcp-server/) | MCP 服务器适配层（`@bifrost/mcp-server`），构建产出 `build/unified-index.js`（三引擎统一入口）、`build/index.js`（PixInsight）、`build/siril-index.js`（Siril）与 `build/saspro-index.js`（SASpro）。 |
| [`integrations/skills/`](integrations/skills/) | 四套内置 Agent Skills —— [`bifrost`](integrations/skills/bifrost/SKILL.md)（PixInsight + 实证 `facts.md`）、[`bifrost-siril`](integrations/skills/bifrost-siril/SKILL.md)（Siril 1.4+）、[`bifrost-saspro`](integrations/skills/bifrost-saspro/SKILL.md)（Seti Astro Suite Pro 2.0+）与 [`astro-postprocessing-craft`](integrations/skills/astro-postprocessing-craft/SKILL.md)（跨引擎通用深空后期工艺指南、色彩美学与 7 维出图终审）。 |
| [`tooling/`](tooling/) | 跨平台构建、签名、发布打包、Siril 与 SASpro 桥接安装、校验、探针、依赖边界检查与测试工具。 |
| [`docs/`](docs/) | 协议规范、图像/历史契约、安装指南、验证手册与 MCP 工具完整参考。 |

依赖方向由 `npm run check:boundaries` 严格强制校验：

```text
packages/contracts  --->  packages/engine  --->  apps/mcp-server
runtime/bifrost     (完全独立的 C++20 PCL 模块)
runtime/siril       (完全独立的 Python sirilpy 桥接)
runtime/saspro      (完全独立的 MITNC-1.1 Python PyQt6 桥接)
```

---

## 快速开始

### 1A. PixInsight 环境安装（支持 PixInsight 1.9.2+，已在 1.9.6 实机验证）

#### 方式 A：下载 GitHub Releases 预编译二进制（推荐 —— 约 1 分钟，无需编译器）

由于 PixInsight 在 `1.9.2–1.9.3`、`1.9.4–1.9.5` 与 `1.9.6+` 之间存在 PCL ABI 变更，Bifrost 在 [GitHub Releases](https://github.com/Seumi/bifrost/releases) 提供**三轨道 × 三平台**预编译未签名原生模块（`Bifrost-pxm.dll`、`Bifrost-pxm.dylib`、`Bifrost-pxm.so`），既保留 **100% 完整能力**（含任意 PJSR `run_script` 与 `#include` 预处理），又可通过 PixInsight 官方内置的 **Local Signing Identity**（绑定用户本人的 PixInsight 许可证，无第三方审核限制或远程吊销风险）在本地完成签名：

| PixInsight 版本 | PCL ABI / PJSR 引擎 | Windows x64 | macOS | Linux x64 |
| --- | --- | --- | --- | --- |
| **1.9.6+** | PCL `0x0188` · V8 | `bifrost-pixinsight-pi-1.9.6-windows-x64.zip` | `bifrost-pixinsight-pi-1.9.6-macos-universal.zip`（`arm64` + `x86_64`） | `bifrost-pixinsight-pi-1.9.6-linux-x64.tar.gz` |
| **1.9.4 – 1.9.5** | PCL `0x0187` · V8 | `bifrost-pixinsight-pi-1.9.4-1.9.5-windows-x64.zip` | `bifrost-pixinsight-pi-1.9.4-1.9.5-macos-universal.zip`（`arm64` + `x86_64`） | `bifrost-pixinsight-pi-1.9.4-1.9.5-linux-x64.tar.gz` |
| **1.9.2 – 1.9.3** | PCL `0x0183` · SpiderMonkey（ES5） | `bifrost-pixinsight-pi-1.9.2-1.9.3-windows-x64.zip` | `bifrost-pixinsight-pi-1.9.2-1.9.3-macos-x64.zip`（`x86_64` / Rosetta 2） | `bifrost-pixinsight-pi-1.9.2-1.9.3-linux-x64.tar.gz` |

1. 前往 [GitHub Releases](https://github.com/Seumi/bifrost/releases) 下载并解压匹配**你当前 PixInsight 版本与操作系统**的压缩包。
2. *（仅 macOS，首次执行一次）* 在签名之前先移除 Gatekeeper 隔离属性：
   ```bash
   xattr -dr com.apple.quarantine ./Bifrost-pxm.dylib
   ```
3. 打开 PixInsight（首次一次性设置），生成并激活 **Local Signing Identity**：
   - 前往 **Script → Development → SigningKeys**，**务必勾选 `Local signing identity`**（不要留空未勾选填自定义 `Developer`），在**已存在的目录**下设置输出 `.xssk` 路径与密码并点 **Run**（确认 Console 打印 `Signing keys file generated, local signing identity:`；后续升级复用同一个 `.xssk` 即可）。
   - 前往 **Edit → Local Signing Identity…**，选中**刚生成的这个 `.xssk` 文件**，输入密码并勾选 **`Make the local signing identity persistent`** 点 **OK**。
4. 打开 **Script → Development → CodeSign**，点 **+ Add Files** 添加刚解压的 `Bifrost-pxm.<dll|dylib|so>`，选择你的 `.xssk` **Keys file** 并输入密码，点击 **Run**，同目录会生成对应的 `Bifrost-pxm.xsgn`。
5. 关闭 PixInsight，将 `Bifrost-pxm.<dll|dylib|so>` 与 `Bifrost-pxm.xsgn` **两个文件一起** 复制到 PixInsight 模块目录：
   - **Windows**：`C:\Program Files\PixInsight\bin\`
   - **macOS**：`/Applications/PixInsight/MacOS/`
   - **Linux**：`/opt/PixInsight/bin/`
6. 启动 PixInsight；首次安装时前往 **Process → Modules → Install Modules…**，选中 `Bifrost-pxm.<ext>` 点击 **Install** 完成注册。
7. 打开 **Process → All Processes → Bifrost**（或 **Process → Utilities → Bifrost**），点击 **Start**（可勾选 **Auto-start on PixInsight launch** 随启动自动运行）。
8. 在终端执行探针验证连通性：
   ```bash
   npm run bifrost:probe
   ```

> 完整的 SHA-256 校验、版本升级、回滚以及 **方式 B（从源码自行编译）** 详见 [安装指南（英文）](docs/runtime/bifrost/installation.md)。

> **为什么不走 PixInsight 官方更新仓库（CPD 签名分发）？**
>
> PixInsight 官方的 **Certified PixInsight Developer（CPD）** 规则限制了动态脚本求值（`script.evaluate` / 任意 PJSR 脚本执行）与外部安装器，并保留单方面远程吊销权限。这套规则对传统独立插件或许合身，但对需要按需组合并调用 `ImageSolver`、`AnnotateImage`、`ColorMask`、`AutoDBE` 等 PJSR 生态的 AI Agent 来说确实不太友好。
>
> 因此 Bifrost 选择在 GitHub Releases 公开透明地发布 CI 自动编译的三平台二进制，由用户使用 PixInsight 官方自带的 **Local Signing Identity** 在本地一键签名——**你的许可证、你自己的签名、100% 完整能力、无需第三方审批，也无远程停用风险**。*（如果希望跳过签名仪式、直接体验更开放且对 AI 友好的生态，下方开箱即用的 **Siril 1.4+** 也是很好的选择。）*

### 1B. Siril 1.4+ 环境安装（零编译、无需签名）

需要本机已安装 **Siril 1.4.0+**（macOS / Windows / Linux 均可）。

- **无头模式（零配置开箱即用）**：直接配置下方的 MCP 客户端（`bifrost` 或 `bifrost-siril`）。当没有运行 Siril GUI 桥接时，Bifrost 会在首次工具调用时自动定位 `siril-cli` 并拉起后台工作进程。
- **实时 GUI 模式（可选 —— 画布与 STF 实时同步）**：
  1. 将桥接脚本安装到 Siril 用户脚本目录：
     ```bash
     npm run siril:install
     ```
  2. 在 Siril 1.4+ 中点击 **Scripts → Refresh Scripts**，再运行 **Scripts → Python Scripts → Bifrost_Bridge.py**。
  3. Bifrost 会自动发现并优先连接运行中的 Siril GUI 桥接。

### 1C. Seti Astro Suite Pro 2.0+ 环境安装（零配置、免编译、免签名）

需要本机已安装 **Seti Astro Suite Pro 2.0+**（macOS / Windows / Linux 均可）。

- **零点击实时 GUI 模式**：直接打开 Seti Astro Suite Pro 并配置下方 MCP 客户端（`bifrost` 或 `bifrost-saspro`）。首次调用工具时，Bifrost 自动定位 `SetiAstroSuitePro` 并执行 `--run-script bifrost_saspro_bridge.py`（约 0.3 秒），将持久化 `bifrost/2` 桥接注入 PyQt6 主循环。
- **无头 CLI 模式**：即使 SASpro GUI 未打开，仍可直接调用 `run_saspro_cli` 执行 `process`、`cc`、`solve`、`quickstack`、`stack` 与 `report`。
- **可选 Scripts 菜单入口**：执行 `npm run saspro:install` 即可额外在 SASpro 菜单中注册 **Scripts → Bifrost → Bifrost Bridge**。

### 2. 配置 MCP 客户端

推荐直接通过 npm 的 **`npx -y bifrost-astro`** 零安装运行（或 `npm i -g bifrost-astro` 全局安装），也支持本地源码构建（`npm install && npm run build`）：

| 入口模式 | `npx` 命令 | 本地构建路径 | 适用场景 |
| --- | --- | --- | --- |
| **统一三引擎（PixInsight + Siril + SASpro）** | `npx -y bifrost-astro` | `build/unified-index.js` | 单一三引擎服务，自动识别并在 PixInsight、Siril 与 SASpro 间无缝切换 |
| **仅 PixInsight** | `npx -y -p bifrost-astro bifrost-pixinsight` | `build/index.js` | 专注 PixInsight 的 MCP 工具面 |
| **仅 Siril 1.4+** | `npx -y -p bifrost-astro bifrost-siril` | `build/siril-index.js` | 专注 Siril 的免费跨平台 MCP 工具面（无需安装 PixInsight） |
| **仅 Seti Astro Suite Pro 2.0+** | `npx -y -p bifrost-astro bifrost-saspro` | `build/saspro-index.js` | 专注 SASpro 的跨平台 MCP 工具面（无需安装 PixInsight） |

MCP 客户端配置示例（**`npx` 零克隆方式**，适用于 Antigravity、Claude Desktop / Code、Cursor、Codex 等）：

```json
{
  "mcpServers": {
    "bifrost": {
      "command": "npx",
      "args": ["-y", "bifrost-astro"],
      "env": {
        "BIFROST_MCP_OPTIONAL_TOOLS": "all"
      }
    }
  }
}
```

或直接指向本地构建产物（`build/unified-index.js`、`build/index.js`、`build/siril-index.js` 或 `build/saspro-index.js`）：

```json
{
  "mcpServers": {
    "bifrost": {
      "command": "node",
      "args": ["/absolute/path/to/bifrost/build/unified-index.js"],
      "env": {
        "BIFROST_MCP_OPTIONAL_TOOLS": "all"
      }
    }
  }
}
```

### 3. 安装 Agent Skills（可选）

一条零克隆 npm 命令即可将全部四套内置 Skill——**PixInsight**（`bifrost` + 实证 `facts.md`）、**Siril 1.4+**（`bifrost-siril`）、**Seti Astro Suite Pro 2.0+**（`bifrost-saspro`）以及跨引擎共享的**《深空天文后期指南》**（`astro-postprocessing-craft`）——安装到你的 Agent 技能目录：

```bash
npx -y -p bifrost-astro bifrost-install-skills --dir ~/.agents/skills
npx -y -p bifrost-astro bifrost-install-skills --dir ~/.agents/skills --check
```

*（如只需安装部分 Skill，可加 `--skill bifrost-saspro,astro-postprocessing-craft` 等逗号分隔子集；本地源码仓库也可执行 `npm run skill:install -- --dir ~/.agents/skills`。）*

---

## 升级指南

已安装过旧版 Bifrost？直接把下面这段话发给你的 AI Agent，或按下方 4 步清单手动升级：

```text
帮我升级本机的 Bifrost（https://github.com/Seumi/bifrost）：拉取最新代码并重新构建 MCP 服务，同步更新内置 Agent Skills，检查我的 PixInsight 原生模块 Bifrost-pxm 是否需要升级（如需则引导我用已有本地密钥重签），刷新 Siril / SASpro 桥接，并做一次实机探针验证。
```

<details>
<summary><strong>Agent 自动升级手册（供 AI Agent 直接按步骤执行）</strong></summary>

1. **升级 MCP 服务本体**：
   - **npm / `npx` 用户**：使用 `npx -y bifrost-astro@latest`（或执行 `npm update -g bifrost-astro`），并重启 MCP 客户端。
   - **本地 Git 源码仓库**：
     ```bash
     cd <本机 bifrost 仓库路径>
     git pull --ff-only
     npm ci && npm run build
     ```
2. **同步更新内置 Agent Skills**：
   - 找到用户之前安装的 Skills 目录（通常为 `~/.agents/skills` 或 `~/.gemini/config/plugins/bifrost-pixinsight/skills`）并执行：
     ```bash
     npx -y -p bifrost-astro@latest bifrost-install-skills --dir <skills目录>
     npx -y -p bifrost-astro@latest bifrost-install-skills --dir <skills目录> --check
     ```
     *（本地源码仓库也可直接执行 `npm run skill:install -- --dir <skills目录>`。）*
3. **检查 PixInsight 原生模块 `Bifrost-pxm` 是否需要升级**：
   - 执行 `npm run bifrost:probe`（当 PI 运行时），对比运行中的模块 `version` 与 `operations.length` 和仓库 `runtime/bifrost/version.lock.json` / `runtime/bifrost/manifest.json`（当前共 `28` 项操作 / `13` 项原生 C++20 算子）。
   - **兼容说明**：新增加的科学诊断算子在旧版模块上会自动回退 PJSR 正常运行；升级原生模块即可解锁完整的 C++20 `float32_native` 极速路径。另请注意：如果用户自己升级了 PixInsight 跨大版本（如 `1.9.5 → 1.9.6`），必须切换到匹配该版本 PCL ABI 轨道的预编译包。
   - **通过 GitHub Releases 预编译包升级（推荐）**：
     1. 从 `https://github.com/Seumi/bifrost/releases/latest` 下载对应 PixInsight 版本轨道与操作系统的最新压缩包，并校验 `SHA256SUMS.txt`。
     2. *（仅 macOS）* 在签名之前先移除隔离属性：`xattr -dr com.apple.quarantine ./Bifrost-pxm.dylib`。
     3. **趁 PixInsight 仍处于打开状态**，引导用户用已有 `.xssk` 密钥文件运行 **Script → Development → CodeSign**（点 **+ Add Files** 选中新下载的 `Bifrost-pxm.<ext>` → 输入密码 → 点 **Run**，约 10 秒生成新 `Bifrost-pxm.xsgn`；严禁伪造密钥，也严禁签名后再执行 macOS `codesign`）。
     4. 提醒用户在 Bifrost 面板点 **Stop** 并**彻底关闭 PixInsight**（未经同意严禁强杀进程），然后将新的 `Bifrost-pxm.<ext>` 与 `Bifrost-pxm.xsgn` **一起覆盖**进 PixInsight 模块目录。
     5. 提醒用户重新启动 PixInsight（**升级无需再次执行 `Install Modules…`**），点击 **Start** 后执行 `npm run bifrost:probe` 验证新版本与算子数。
   - **从源码本地构建升级（开发者）**：依次运行 `npm run bifrost:build`、`PI_SIGN_KEY_FILE=... npm run bifrost:sign && npm run bifrost:verify`，关闭 PixInsight 后执行 `npm run bifrost:install`，重启 PI 并运行 `npm run bifrost:probe`。
4. **刷新 Siril / SASpro 桥接（如已安装）**：
   - **Siril**：无头模式下执行 `list_instances(sirilAction="stop_cli")` 结束旧 worker，下次调用自动拉起新版 `runtime/siril/`；Live GUI 模式如菜单包装脚本有变更再跑一次 `npm run siril:install`，并在 Siril 中重跑 **Scripts → Python Scripts → Bifrost_Bridge.py**。
   - **Seti Astro Suite Pro**：调用 `list_instances(sasproAction="detach_gui")`（或重启 SASpro），下次调用会自动通过 `--run-script` 热挂载新版 `runtime/saspro/bifrost_saspro_bridge.py`；如使用 Scripts 菜单入口可顺手重跑 `npm run saspro:install`。
5. **提醒用户重启/刷新 MCP 宿主客户端**，使新增 MCP 工具与参数 Schema 立即生效。

</details>

**手动升级 4 步速查**：
1. **MCP 服务本体**：`npm update -g bifrost-astro` / `npx -y bifrost-astro@latest`（本地源码仓库则 `git pull && npm ci && npm run build`），随后重启/刷新 MCP 客户端。
2. **Skills 同步**：`npx -y -p bifrost-astro@latest bifrost-install-skills --dir ~/.agents/skills`（本地源码仓库则 `npm run skill:install -- --dir ~/.agents/skills`）。
3. **PixInsight 原生模块** *（当 `npm run bifrost:probe` 显示旧版算子数，或 PixInsight 跨 `1.9.3 / 1.9.5 / 1.9.6` 升级时）*：下载新包 → *（macOS）*清 `quarantine` → 在运行中的 PI 里用旧 `.xssk` 走 **CodeSign** 签名 → 点 **Stop** 并关闭 PI → 覆盖 `Bifrost-pxm.<ext>` 与 `Bifrost-pxm.xsgn` → 重启 PI（无需重新注册）。详见 [docs/runtime/bifrost/installation.md#upgrading](docs/runtime/bifrost/installation.md#upgrading)。
4. **Siril / SASpro 桥接**：Siril GUI 重跑 `Bifrost_Bridge.py`（或 `stop_cli`）；SASpro 卸载重挂（`detach_gui` 或重启 SASpro）。

---

## MCP 工具面概览

全部工具均采用扁平严格 JSON Schema（零 `prefixItems` 与元组数组），广泛兼容各类 MCP 宿主。PixInsight 完整契约详见 [docs/reference/mcp-tools.md](docs/reference/mcp-tools.md)。

### PixInsight 引擎（`bifrost-pixinsight` / 统一入口 —— 默认 21 + 可选 4）

| 分组 | 工具列表 | 核心能力 |
| --- | --- | --- |
| **图像与窗口（6）** | `list_open_images`、`inspect_image`、`open_image`、`clone_image`、`save_image`、`manage_windows` | 精简默认窗口摘要（`verbose:false`）、保留 WCS 克隆、无损 XISF 与一键多规格 sRGB ICC `deliverables` 批量导出（溯源账本收敛于 `~/.bifrost/ledgers/`）、通配符 `closeMatching` + `keepIds`、桌面图标网格重排 `arrangeIcons`、GUI STF 同步与防弹窗安全退出 `quitHost`。 |
| **ROI、蒙版与元数据（3）** | `set_mask`、`manage_previews`、`manage_metadata` | 蒙版绑定/反转/开关、ROI 预览框（`Window->Preview01`）、FITS 关键字读写、跨窗口复制 FITS/WCS/`RGBWorkingSpace`，以及自动保留 WCS 的 `crop_pad_wcs`（裁剪、磨砂相框留边、旋转 `DynamicCrop`）。 |
| **科学测量、星表、选片与渲染（4）** | `measure_image`、`query_field_objects`、`inspect_subframes`、`render_view` | 原生 C++20 PCL（旧模块自动回退 PJSR）全套指标：`psf`、`histogram`、`wcs`、`gradient`、`neutrality`、`noise_spectrum`、`color_spectrum`、`diff_audit`、`channel_regression`、`artifact_scan` 及 PJSR `statistics`/`noise`/`stars`/`structure_color`/`regions`；离线 `.xesd`/CSV 星表投影与标注图；引擎无关磁盘 FITS/XISF 批量选片；内联 JPEG 与 2–4 图对比板（支持混拼本地磁盘参考图）。 |
| **进程与脚本（5）** | `get_process_parameters`、`run_process`、`run_pipeline`、`run_script`、`get_request_status` | 已安装进程目录（省略 `processId`）、原生 PCL 参数元数据与预检、进程或桌面 Process Icon 执行（`iconId`）、带保证清理的原子化多步管线、支持 `#include` 预处理（含 `prelude`）的内联/文件 PJSR 执行，以及异步任务状态查询。 |
| **历史与检查点（3）** | `get_history`、`seek_history`、`workspace_checkpoint` | 带书签的分页历史检查、确定性历史跳转，以及全工作区 32-bit 无损 XISF 快照保存/恢复（附一键 `restore_workspace.js`）。 |
| **可选扩展（4）** | `discover_assets`、`render_critic_pack`、`export_container`、`list_instances` | 通过 `BIFROST_MCP_OPTIONAL_TOOLS` 启用：磁盘 PJSR 脚本与桌面 Process Icon 发现、盲审质检图包、原生 XPSM ProcessContainer 导出与多实例心跳健康探测。 |

### Siril 1.4+ 引擎（`bifrost-siril` / 统一入口 —— 默认 19）

| 分组 | 工具列表 | 核心能力 |
| --- | --- | --- |
| **图像、显示与快照（6）** | `list_open_images`、`inspect_image`、`open_image`、`save_image`、`manage_snapshots`、`manage_display` | 读写 FITS/XISF/TIFF/RAW/PNG/JPEG、创建/恢复 32-bit 无损虚拟快照以供 A/B 对比，以及实时 GUI ROI 框选与 STF 显示同步。 |
| **命令、管线与 Python（4）** | `run_siril_command`、`run_siril_pipeline`、`run_siril_python`、`set_working_directory` | 执行任意 Siril 1.4 原生命令（`subsky`、`bgextract`、`spcc`、`ght`、`rmgreen`、`starnet`、`deconv`、`denoise`、`platesolve`、`pm` 等）、带自动前后快照的原子化管线、基于 `sirilpy` 的 32-bit NumPy/Python 像素处理，以及工作目录切换（`cd`）。 |
| **选片与单帧序列质检（3）** | `inspect_subframes`、`inspect_sequence`、`filter_sequence` | 引擎无关磁盘 FITS/XISF 批量选片与安全隔离（`inspect_subframes`），以及 Siril `.seq` 序列逐帧 FWHM/圆度/背景检查与叠加前剔除。 |
| **科学测量、星表与渲染（3）** | `measure_image`、`query_field_objects`、`render_view` | 全套 32-bit 科学诊断（`histogram`、`noise`、`noise_spectrum`、`color_spectrum`、`diff_audit`、`channel_regression`、`artifact_scan`、`gradient`、`neutrality`、`psf`、`wcs`）、离线 CSV 星表投影与标注图，以及 1–4 图对比板（含磁盘参考图）。 |
| **历史与实例管理（3）** | `get_history`、`seek_history`、`list_instances` | FITS 历史检查、相对步进撤销/重做（`delta`）、命名撤销点，以及实时 GUI / 无头 `siril-cli` 工作进程管理。 |

### Seti Astro Suite Pro 2.0+ 引擎（`bifrost-saspro` / 统一入口 —— 默认 20）

| 分组 | 工具列表 | 核心能力 |
| --- | --- | --- |
| **文档、蒙版与快照（8）** | `list_open_images`、`inspect_image`、`open_image`、`save_image`、`clone_image`、`manage_windows`、`set_mask`、`manage_snapshots` | 多文档读写/克隆（支持批量 `deliverables` + `maxEdge`）、无阻塞关闭（`closeIds`/`closeMatching`/`closeAllExcept`）/激活/重命名/实时自动拉伸同步、亮度蒙版绑定/反转/移除与无损 32-bit 虚拟快照。 |
| **动态工具、管线、Python 与 CLI（5）** | `get_saspro_tools`、`run_saspro_tool`、`run_saspro_pipeline`、`run_saspro_python`、`run_saspro_cli` | 动态反射 `COMMAND_REGISTRY` + `tool_registry.TOOLS` 全量工具与参数 Schema（`abe`、`cosmic_clarity` 含 **Cosmic Clarity AI5** 与 **DarkStar AI5**、`graxpert`、`sfcc`、`stat_stretch`、`ghs`、`remove_stars`、`wavescale_hdr`、`clahe`、`satchroma` 等）、防弹窗执行与原子管线、内置 Python 3.12 + NumPy/SciPy/Astropy/OpenCV 脚本与无头 CLI（`process`、`cc`、`solve`、`quickstack`、`stack`）。 |
| **科学测量、星表、选片与渲染（4）** | `measure_image`、`query_field_objects`、`inspect_subframes`、`render_view` | 共享 32-bit 科学诊断（`histogram`、`noise`、`noise_spectrum`、`color_spectrum`、`diff_audit`、`channel_regression`、`artifact_scan`、`gradient`、`neutrality`、`psf`、真实 `astropy.wcs` 天体测量）、离线 CSV 星表投影与标注图、引擎无关磁盘 FITS/XISF 批量选片，以及 1–4 图带标题并排对比板（支持混拼磁盘参考图）。 |
| **历史与实例管理（3）** | `get_history`、`seek_history`、`list_instances` | 实时撤销/重做栈检查、步进/定位回溯，以及零点击 `--run-script` GUI 桥接挂载与卸载。 |

---

## 开发与测试

```bash
npm install
npm run build             # 编译全部 workspace 并打包统一入口、PixInsight 与 Siril 服务
npm test                  # 构建、校验文档本地链接并运行全量 Node 与 Siril 实机测试
npm run test:package      # 打包 npm tarball、洁净安装并校验 stdio MCP 与 Skills
npm run check:boundaries  # 强制校验 workspace 依赖边界
npm run bifrost:check     # 校验 PixInsight runtime TypeScript、源码边界与版本锁
npm run bifrost:test      # 运行 PixInsight 运行时协议测试 + 原生 C++ CoreTests
```

### 编译、签名与安装运行时

**PixInsight C++20 原生模块** —— 需要 CMake、C++20 编译器（macOS Xcode CLT / Windows MSVC / Linux GCC 或 Clang）以及开源 PCL SDK（`PCLINCDIR` / `PCLLIBDIR` 或默认 `~/pcl-build`）。平台细节见 [docs/runtime/bifrost/installation.md](docs/runtime/bifrost/installation.md)。

```bash
npm run bifrost:version   # 修改 runtime/bifrost/ 后同步版本锁
npm run bifrost:build     # 编译原生模块（macOS 自动产出 arm64 + x86_64 Universal）
npm run bifrost:package   # 打包未签名发布目录（含 macOS ad-hoc 签名、SHA256SUMS、INSTALL.txt）
PI_SIGN_KEY_FILE=/path/to/signing-key.json npm run bifrost:sign
npm run bifrost:verify    # 公钥验签与 SHA-256 校验
npm run bifrost:install   # 本地开发安装助手（需先关闭 PixInsight）
npm run bifrost:probe     # 探测运行中的 Bifrost PixInsight 实例
```

**Siril 1.4+ 与 Seti Astro Suite Pro 2.0+ 可选菜单安装脚本**：

```bash
npm run siril:install     # 将 Bifrost_Bridge.py 安装到 Siril 1.4+ 用户 Python 脚本目录
npm run saspro:install    # 可选：将 Bifrost_Bridge.py 安装到 SASpro Scripts 菜单目录
```

---

## 环境变量配置

| 环境变量 | 旧版兼容名 | 默认值 | 用途 |
| --- | --- | --- | --- |
| `BIFROST_ENGINE` | — | 自动探测 | 统一入口 `bifrost` 的默认活跃引擎（`pixinsight`、`siril` 或 `saspro`） |
| `BIFROST_HOME` | `SOTHIS_BIFROST_HOME` | `~/.bifrost` | PixInsight 运行时 Spool 根目录 |
| `BIFROST_INSTANCE` | `SOTHIS_BIFROST_INSTANCE` | `1` | 默认 PixInsight 实例 ID |
| `BIFROST_MCP_OPTIONAL_TOOLS` | `SOTHIS_MCP_OPTIONAL_TOOLS` | *（空）* | 逗号分隔的 PixInsight 可选工具名或 `all` |
| `BIFROST_TIMEOUT_MS` | — | `150000` | 客户端默认请求超时（毫秒） |
| `PI_SIGN_KEY_FILE` | — | `~/.bifrost/signing/key.json` | 开发者签名私钥路径（供 `bifrost:sign` 使用） |
| `PI_ROOT` / `PI_BIN` | — | 自动探测 | 显式覆盖 PixInsight 安装或模块目录 |
| `BIFROST_SIRIL_CLI` | — | 自动探测 | 显式指定 `siril-cli` 可执行文件路径 |
| `BIFROST_SIRIL_AUTO_SPAWN` | — | `1`（启用） | 无 Siril GUI 桥接时自动拉起受控无头 `siril-cli` |
| `BIFROST_SIRIL_HOME` | — | `~/.bifrost/siril` | Siril 桥接 Spool 与快照根目录 |
| `BIFROST_SIRIL_WD` | — | *（当前目录）* | 无头 `siril-cli` 的初始工作目录（`cd`） |
| `BIFROST_SIRIL_SCRIPTS_DIR` | — | 自动探测 | 覆盖 `npm run siril:install` 的 Siril Python 脚本安装目录 |
| `BIFROST_SASPRO_BIN` | — | 自动探测 | 显式指定 `SetiAstroSuitePro` 可执行文件路径 |
| `BIFROST_SASPRO_AUTO_ATTACH` | — | `1`（启用） | 当 SASpro GUI 运行时自动通过 `--run-script` 挂载桥接 |
| `BIFROST_SASPRO_HOME` | — | `~/.bifrost/saspro` | SASpro 桥接 Spool 与快照根目录 |
| `BIFROST_SASPRO_SCRIPTS_DIR` | — | 自动探测 | 覆盖 `npm run saspro:install` 的 SASpro 用户脚本安装目录 |

---

## 安全说明

`run_process`、`run_script`、`run_siril_command`、`run_siril_python`、`run_saspro_tool`、`run_saspro_python` 与 `run_saspro_cli` 拥有完整的 PixInsight / Siril / Seti Astro Suite Pro 宿主执行权限，不运行在沙箱内。在 PixInsight 侧，Bifrost 要求用户手动点击 **Start** 才会启动 IPC 服务，并将每次请求绑定至当次会话的随机令牌。在执行批量或破坏性操作前，请先保存重要进度（PixInsight 可用 `workspace_checkpoint`，Siril / SASpro 可用 `manage_snapshots`）。详见 [SECURITY.md](SECURITY.md)。

---

## 上游项目与致谢

Bifrost 基于并扩展了上游 MIT 协议的 PixInsight MCP 项目脉络，所有原始上游版权声明与 MIT 许可全文均完整保留在 [NOTICE](NOTICE) 中：

- **[pardovot/pixinsight-mcp](https://github.com/pardovot/pixinsight-mcp)** —— 直接上游仓库（由 **pardovot** 主导架构与运行时演进）
- **[aescaffre/pixinsight-mcp](https://github.com/aescaffre/pixinsight-mcp)** —— 最初的 `pixinsight-mcp` 原始项目（作者 **Alain Escaffre**）
- 感谢 **Andre Couto**（V8 运行时贡献者）以及所有上游社区贡献者

---

## 贡献与许可协议

欢迎贡献代码与反馈！提交 Pull Request 前请先阅读 [CONTRIBUTING.md](CONTRIBUTING.md) 与 [AGENTS.md](AGENTS.md)。

本项目基于 **[MIT + No Capture License (MITNC-1.1)](LICENSE)**（`LicenseRef-MITNC-1.1`，源码可用协议）发布；上游 MIT 组件版权与许可声明保留于 [NOTICE](NOTICE)。
