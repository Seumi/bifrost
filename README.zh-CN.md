# <img src="runtime/bifrost/assets/bifrost-icon.svg" width="44" align="absmiddle" alt="Bifrost" /> Bifrost — PixInsight 与 Siril 双引擎 MCP 桥接平台

[English](README.md) | 简体中文

**Bifrost**（`bifrost-pixinsight`）是一个同时支持 **PixInsight 1.9.2+** 与 **Siril 1.4+** 的双引擎天文后期运行时及 AI 原生 **MCP（Model Context Protocol）** 服务器——基于统一的 **Unix Domain Socket / Windows Named Pipe** 流式 IPC 协议（`bifrost/2`）。

它可将 **PixInsight**（独立 C++20 PCL 原生模块 `Bifrost-pxm` + 嵌入式纯 ES5 兼容 PJSR 引擎，同时覆盖 1.9.2–1.9.3 SpiderMonkey 与 1.9.4+ V8）与 **Siril**（免编译 `sirilpy` 实时 GUI 桥接或自动拉起的无头 `siril-cli` 工作进程）直接连接到 **Antigravity**、**Claude Code / Desktop**、**Cursor**、**Codex** 等 AI Agent。

---

## 让 AI Agent 自动安装

直接把仓库地址甩给你的 AI Agent（**Claude Code**、**Codex**、**Antigravity**、**Cursor**、**Gemini CLI** 等）：

```text
帮我在本机安装并配置 https://github.com/Seumi/bifrost ：自动检测我是否安装了 PixInsight 和/或 Siril 1.4+，配置好对应运行时、注册 Bifrost MCP 服务与 Skills，并验证连通性。
```

<details>
<summary><strong>Agent 自动安装手册（供 AI Agent 直接按步骤执行）</strong></summary>

1. **探测本机环境**：
   - 检查操作系统（`darwin` / `win32` / `linux`）与 Node.js（`node -v`，需 `>= 20`，CI 基于 Node 22+ 验证）。
   - 检测 PixInsight（`C:\Program Files\PixInsight`、`/Applications/PixInsight` 或 `/opt/PixInsight`）与 Siril 1.4+（`PATH` 或默认安装目录中的 `siril-cli`）。
2. **克隆仓库并构建 MCP 服务**：
   ```bash
   git clone https://github.com/Seumi/bifrost.git
   cd bifrost
   npm ci && npm run build
   ```
   产出三个 MCP 入口：`build/unified-index.js`（双引擎统一入口）、`build/index.js`（仅 PixInsight）、`build/siril-index.js`（仅 Siril）。
3. **如已安装 PixInsight**：
   - 先识别本机 PixInsight 版本（`1.9.6+` 对应 `pi-1.9.6`，`1.9.4–1.9.5` 对应 `pi-1.9.4-1.9.5`，`1.9.2–1.9.3` 对应 `pi-1.9.2-1.9.3`），从 `https://github.com/Seumi/bifrost/releases/latest` 下载匹配版本轨道与平台的预编译包（`bifrost-pixinsight-<轨道>-windows-x64.zip`、`macos-universal.zip` / `1.9.2–1.9.3` 用 `macos-x64.zip`，或 `linux-x64.tar.gz`），并按 `SHA256SUMS.txt` 校验。*（如尚无对应 Release 资产，则按 [docs/runtime/bifrost/installation.md](docs/runtime/bifrost/installation.md) 方式 B 从源码构建。）*
   - **仅 macOS**：在签名之前先移除隔离属性：`xattr -dr com.apple.quarantine ./Bifrost-pxm.dylib`。
   - **暂停并引导用户**在 PixInsight GUI 中完成两步绑定许可证的签名操作（Agent 严禁伪造 `.xsgn` 密钥）：
     1. 首次一次（如尚无 `.xssk` 密钥文件）：**Script → Development → SigningKeys** → 勾选 **Local signing identity** → 指定输出 `.xssk` 路径与密码 → 点击 **Run**。
     2. 签名模块：**Script → Development → CodeSign** → 点 **+ Add Files** 添加 `Bifrost-pxm.<dll|dylib|so>` → 选择 `.xssk` **Keys file** 并输入密码 → 点击 **Run**（同目录生成 `Bifrost-pxm.xsgn`）。
   - 确认 PixInsight 已关闭（严禁未经用户同意强杀 PixInsight 进程），将 `Bifrost-pxm.<ext>` 与 `Bifrost-pxm.xsgn` **一起**复制到模块目录（Windows：`C:\Program Files\PixInsight\bin\`；macOS：`/Applications/PixInsight/MacOS/`；Linux：`/opt/PixInsight/bin/`）。
   - 提醒用户启动 PixInsight，首次在 **Process → Modules → Install Modules…** 注册模块，再打开 **Process → All Processes → Bifrost** 点击 **Start**。
   - 执行 `npm run bifrost:probe` 验证 `bifrost/2` 握手成功。
4. **如已安装 Siril 1.4+**：
   - 无头 `siril-cli` 模式零配置，首次工具调用自动拉起。
   - 如需实时 GUI 同步，执行 `npm run siril:install`，再提示用户在 Siril 1.4+ 中点击 **Scripts → Refresh Scripts** 并运行 **Scripts → Python Scripts → Bifrost_Bridge.py**。
5. **注册 MCP 服务与 Skills**：
   - 在宿主 MCP 配置中添加 `"bifrost"`（`command: "node"`，`args: ["<仓库绝对路径>/build/unified-index.js"]`，`env: { "BIFROST_MCP_OPTIONAL_TOOLS": "all" }`；仅用单引擎可改为 `build/index.js` 或 `build/siril-index.js`）。
   - 一键安装全部 3 个内置 Skills（`bifrost`、`bifrost-siril`、`astro-postprocessing-craft`）：`npm run skill:install -- --dir ~/.agents/skills`（可用 `npm run skill:verify -- --dir ~/.agents/skills` 校验，或传 `--skill <名称>` 按需安装子集）。
6. **Agent 执行红线**：
   - **严禁**在生成 `Bifrost-pxm.xsgn` 后再次运行 macOS `codesign` 或修改二进制字节（会破坏签名摘要）。
   - **严禁**未经用户确认强行终止运行中的 PixInsight 进程。
   - **严禁**伪造、打印或提交签名私钥。

</details>

---

## 核心亮点

- **PixInsight 原生 C++20 PCL 引擎（`Bifrost-pxm`）**：
  - 多线程 `pcl::PSFEstimator` 二维 Moffat/Gaussian 星点拟合，支持 5 区域（中心 + 四角）像场弯曲/像场倾斜分析，以及亮星同心径向光强剖面（`r = 0..14 px`）。
  - 直接像素遍历计算 65,536-bin 精确直方图（`p001..p999` 分位数、暗部/高光裁切率与 CIE `L*` 亮度）——单帧 3600 万像素 RGB 图像全套 PSF + 直方图 + WCS + 噪声测量仅约 1.2 秒。
  - 真实 `pcl::Process` 进程目录与参数反射（直接读取出厂默认值，不受 GUI 残留参数影响，完整暴露 `[min..max]` 数值区间、枚举选项与官方说明），以及精确 WCS 天体测量与双向像素 ↔ 天球坐标（ICRS RA/Dec）换算。
  - 内置 PJSR 预处理器，自动展开 `#include <pjsr/...>` 与 `#include "..."`、求值 `#define/#undef/#ifdef/#ifndef/#if/#else/#endif`，并剥离 `#feature-*` / `#pragma` 指令，使官方与第三方脚本（`ImageSolver`、`AnnotateImage`、`ColorMask`、`NBtoRGBStars`、`AutoDBE` 等）无需手动打包即可无头运行。
- **Siril 1.4+ 引擎 —— 免费、跨平台、零编译（`runtime/siril/`）**：
  - **双运行模式自动协同**：优先连接运行中的 **Siril 实时 GUI 桥接**（`Scripts → Python Scripts → Bifrost_Bridge.py`），实现画布、ROI、撤销/重做与 STF 显示模式实时同步；未启动 GUI 时自动按需拉起受控的**无头 `siril-cli` 后台工作进程**（支持 FITS、XISF、TIFF、单反 RAW、SER、PNG、JPEG）。
  - **全量命令、管线与 NumPy 像素脚本**：直接执行任意原生 Siril 1.4 命令（`subsky`、`bgextract`、`platesolve`、`spcc`、`pcc`、`rmgreen`、`ght`、`asinh`、`mtf`、`starnet`、`deconv`、`denoise`、`pm`、`crop`、`calibrate`、`register`、`stack`）、原子化多步管线（`run_siril_pipeline`），以及带 `siril` 与 `np` 上下文的 32-bit NumPy/Python 像素脚本（`run_siril_python`）。
  - **32-bit 虚拟快照与叠加前单帧序列筛片**：通过 `manage_snapshots` 无损保存/恢复 32-bit FITS 快照以供 A/B 对比与安全回滚；支持 `inspect_sequence` / `filter_sequence` 按 FWHM、加权 FWHM、圆度与天空背景在叠加前自动筛除劣质单帧（`.seq`）。
  - **32-bit 科学诊断与星点伪影质检**：共享 `measure_image` 诊断能力（直方图、噪声、背景梯度、色偏中性度、5 区域 PSF/倾斜 + 32-bit 星点后期伪影审计——检测黑环、过曝/漂白星核、色边、色斑与非普朗克色星点，以及 WCS）。
- **原生内联渲染与多图并排对比**：
  - 零弹窗原生 JPEG 渲染与 PixInsight `Bitmap + Graphics` 带标题 2–4 图并排对比板（`render_view(viewIds=[...], inline=true)`），支持共享裁切 `rect`、锁定 `displayFunction` 并自动清理临时文件。
- **三种灵活的 MCP 服务入口**：
  - **`bifrost`**（`build/unified-index.js`）：统一双引擎服务器，自动探测并在 PixInsight 与 Siril 间无缝切换。
  - **`bifrost-pixinsight`**（`build/index.js`）：纯 PixInsight 专用 MCP 服务器。
  - **`bifrost-siril`**（`build/siril-index.js`）：纯 Siril 1.4+ 专用 MCP 服务器（完全无需安装 PixInsight）。

---

## 项目架构

| 路径 | 职责 |
| --- | --- |
| [`runtime/bifrost/`](runtime/bifrost/) | 独立的 C++20 PCL 原生模块（`Bifrost-pxm`）、不依赖 PCL 的 `core` UDS/Named Pipe IPC 服务端（`IpcServer`），以及嵌入式纯 ES5 兼容 PJSR 协议原语（23 项 `bifrost/2` 操作，含 8 项原生 C++20 操作）。 |
| [`runtime/siril/`](runtime/siril/) | 免编译 Siril 1.4+ Python 桥接（`Bifrost_Bridge.py`、`bifrost_siril_bridge.py`）与 32-bit 科学测量模块（`siril_metrics.py`），以同一套 `bifrost/2` UDS/Named Pipe 协议同时支撑实时 GUI 与无头 `siril-cli`。 |
| [`packages/contracts/`](packages/contracts/) | 版本化 `bifrost/2` 协议类型与运行时校验 Schema（`@bifrost/contracts`）。 |
| [`packages/engine/`](packages/engine/) | 持久化 NDJSON 流式 IPC 客户端、PixInsight & Siril 实例探测与无头自动拉起管理器、PJSR `#include` 预处理器、测量/渲染/工作流构建器，以及经实证的 PixInsight 行为事实库（`@bifrost/engine`）。 |
| [`apps/mcp-server/`](apps/mcp-server/) | MCP 服务器适配层（`@bifrost/mcp-server`），构建产出 `build/unified-index.js`（双引擎统一入口）、`build/index.js`（PixInsight）与 `build/siril-index.js`（Siril）。 |
| [`integrations/skills/`](integrations/skills/) | 三套内置 Agent Skills —— [`bifrost`](integrations/skills/bifrost/SKILL.md)（PixInsight + 实证 `facts.md`）、[`bifrost-siril`](integrations/skills/bifrost-siril/SKILL.md)（Siril 1.4+）与 [`astro-postprocessing-craft`](integrations/skills/astro-postprocessing-craft/SKILL.md)（双引擎通用深空后期工艺指南、色彩美学与 7 维出图终审）。 |
| [`tooling/`](tooling/) | 跨平台构建、签名、发布打包、Siril GUI 桥接安装、校验、探针、依赖边界检查与测试工具。 |
| [`docs/`](docs/) | 协议规范、图像/历史契约、安装指南、验证手册与 MCP 工具完整参考。 |

依赖方向由 `npm run check:boundaries` 严格强制校验：

```text
packages/contracts  --->  packages/engine  --->  apps/mcp-server
runtime/bifrost     (完全独立的 C++20 PCL 模块)
runtime/siril       (完全独立的 Python sirilpy 桥接)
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
3. 打开 PixInsight，通过 **Script → Development → SigningKeys** 一次性生成本地签名密钥文件（勾选 **Local signing identity**，设置输出 `.xssk` 路径与密码并点 **Run**；后续升级复用同一个 `.xssk` 即可）。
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

### 2. 配置 MCP 客户端

本地构建（`npm install && npm run build`）或发布到 npm 后通过 `npx` 运行，按需选择最适合你的入口：

| 入口模式 | 本地构建路径 | `npx` 命令名 | 适用场景 |
| --- | --- | --- | --- |
| **统一双引擎（PixInsight + Siril）** | `build/unified-index.js` | `bifrost` | 单一双引擎服务，自动识别并在 PixInsight 与 Siril 间无缝切换 |
| **仅 PixInsight** | `build/index.js` | `bifrost-pixinsight` | 专注 PixInsight 的 MCP 工具面 |
| **仅 Siril 1.4+** | `build/siril-index.js` | `bifrost-siril` | 专注 Siril 的免费跨平台 MCP 工具面（无需安装 PixInsight） |

MCP 客户端配置示例（Antigravity、Claude Desktop / Code、Cursor、Codex 等）：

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

也可以将路径替换为 `build/index.js`（仅 PixInsight）或 `build/siril-index.js`（仅 Siril），或使用 `npx`：

```json
{
  "mcpServers": {
    "bifrost": {
      "command": "npx",
      "args": ["-y", "-p", "bifrost-pixinsight", "bifrost"],
      "env": {
        "BIFROST_MCP_OPTIONAL_TOOLS": "all"
      }
    }
  }
}
```

### 3. 安装 Agent Skills（可选）

一条命令即可将全部三套内置 Skill——**PixInsight**（`bifrost` + 实证 `facts.md`）、**Siril 1.4+**（`bifrost-siril`）以及双引擎共享的**《深空天文后期指南》**（`astro-postprocessing-craft`）——安装到你的 Agent 技能目录：

```bash
npm run skill:install -- --dir ~/.agents/skills
npm run skill:verify -- --dir ~/.agents/skills
```

*（如只需安装部分 Skill，可加 `--skill bifrost,astro-postprocessing-craft` 或 `--skill bifrost-siril,astro-postprocessing-craft`。）*

---

## MCP 工具面概览

全部工具均采用扁平严格 JSON Schema（零 `prefixItems` 与元组数组），广泛兼容各类 MCP 宿主。PixInsight 完整契约详见 [docs/reference/mcp-tools.md](docs/reference/mcp-tools.md)。

### PixInsight 引擎（`bifrost-pixinsight` / 统一入口）

| 分组 | 工具列表 | 核心能力 |
| --- | --- | --- |
| **图像与窗口（6）** | `list_open_images`、`inspect_image`、`open_image`、`clone_image`、`save_image`、`manage_windows` | 窗口元信息检查、无损 XISF 保存、非破坏性成品导出（`bitDepth`/`iccProfile`/`maxEdge`/`quality`）、批量关闭/图标化/显示，以及 GUI STF 实时同步（`auto`/`auto_unlinked`/`reset`/`explicit`）。 |
| **ROI、蒙版与元数据（3）** | `set_mask`、`manage_previews`、`manage_metadata` | 蒙版绑定/反转/开关、ROI 预览框（`Window->Preview01`）、FITS 关键字读写，以及跨窗口复制 FITS/WCS/`RGBWorkingSpace`。 |
| **科学测量与渲染（2）** | `measure_image`、`render_view` | 单次调用混合执行 PJSR（`statistics`、`noise`、`gradient`、`neutrality`、`stars`、`structure_color`、`regions`）与原生 C++20 PCL（`psf`、`histogram`、`wcs`）指标；内联 JPEG 预览与 2–4 图原生带标题并排对比板。 |
| **进程与脚本（5）** | `get_process_parameters`、`run_process`、`run_pipeline`、`run_script`、`get_request_status` | 已安装进程目录（省略 `processId`）、原生 PCL 参数元数据与预检、进程或桌面 Process Icon 执行（`iconId`）、带保证清理的原子化多步管线、支持 `#include` 预处理的内联/文件 PJSR 执行，以及异步任务状态查询。 |
| **历史与检查点（3）** | `get_history`、`seek_history`、`workspace_checkpoint` | 带书签的分页历史检查、确定性历史跳转，以及全工作区 32-bit 无损 XISF 快照保存/恢复（附一键 `restore_workspace.js`）。 |
| **可选扩展（4）** | `discover_assets`、`render_critic_pack`、`export_container`、`list_instances` | 通过 `BIFROST_MCP_OPTIONAL_TOOLS` 启用：磁盘 PJSR 脚本与桌面 Process Icon 发现、盲审质检图包、原生 XPSM ProcessContainer 导出与多实例发现。 |

### Siril 1.4+ 引擎（`bifrost-siril` / 统一入口）

| 分组 | 工具列表 | 核心能力 |
| --- | --- | --- |
| **图像、显示与快照（6）** | `list_open_images`、`inspect_image`、`open_image`、`save_image`、`manage_snapshots`、`manage_display` | 读写 FITS/XISF/TIFF/RAW/PNG/JPEG、创建/恢复 32-bit 无损虚拟快照以供 A/B 对比，以及实时 GUI ROI 框选与 STF 显示同步。 |
| **命令、管线与 Python（4）** | `run_siril_command`、`run_siril_pipeline`、`run_siril_python`、`set_working_directory` | 执行任意 Siril 1.4 原生命令（`subsky`、`bgextract`、`spcc`、`ght`、`rmgreen`、`starnet`、`deconv`、`denoise`、`platesolve`、`pm` 等）、带自动前后快照的原子化管线、基于 `sirilpy` 的 32-bit NumPy/Python 像素处理，以及工作目录切换（`cd`）。 |
| **单帧序列质检（2）** | `inspect_sequence`、`filter_sequence` | 检查 `.seq` 序列逐帧 FWHM、加权 FWHM、圆度、背景亮度与星数，并在叠加前按阈值自动剔除离群单帧。 |
| **科学测量与渲染（2）** | `measure_image`、`render_view` | 32-bit 科学诊断（直方图、噪声、梯度、中性度、5 区域 PSF/倾斜 + 星点后期伪影审计、WCS）以及带 1:1 ROI 裁切的 MTF 拉伸内联 JPEG 预览。 |
| **历史与实例管理（3）** | `get_history`、`seek_history`、`list_instances` | FITS 历史检查、相对步进撤销/重做（`delta`）、命名撤销点，以及实时 GUI / 无头 `siril-cli` 工作进程管理。 |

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

**Siril 1.4+ 实时 GUI 桥接**：

```bash
npm run siril:install     # 将 Bifrost_Bridge.py 安装到 Siril 1.4+ 用户 Python 脚本目录
```

---

## 环境变量配置

| 环境变量 | 旧版兼容名 | 默认值 | 用途 |
| --- | --- | --- | --- |
| `BIFROST_ENGINE` | — | 自动探测 | 统一入口 `bifrost` 的默认活跃引擎（`pixinsight` 或 `siril`） |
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

---

## 安全说明

`run_process`、`run_script`、`run_siril_command` 与 `run_siril_python` 拥有完整的 PixInsight / Siril 宿主执行权限，不运行在沙箱内。在 PixInsight 侧，Bifrost 要求用户手动点击 **Start** 才会启动 IPC 服务，并将每次请求绑定至当次会话的随机令牌。在执行批量或破坏性操作前，请先保存重要进度（PixInsight 可用 `workspace_checkpoint`，Siril 可用 `manage_snapshots`）。详见 [SECURITY.md](SECURITY.md)。

---

## 上游项目与致谢

Bifrost 基于并扩展了开源 PixInsight MCP 项目脉络，完整保留原始 [MIT License](LICENSE) 与上游版权声明：

- **[pardovot/pixinsight-mcp](https://github.com/pardovot/pixinsight-mcp)** —— 直接上游仓库（由 **pardovot** 主导架构与运行时演进）
- **[aescaffre/pixinsight-mcp](https://github.com/aescaffre/pixinsight-mcp)** —— 最初的 `pixinsight-mcp` 原始项目（作者 **Alain Escaffre**）
- 感谢 **Andre Couto**（V8 运行时贡献者）以及所有上游社区贡献者

---

## 贡献与开源协议

欢迎贡献代码与反馈！提交 Pull Request 前请先阅读 [CONTRIBUTING.md](CONTRIBUTING.md) 与 [AGENTS.md](AGENTS.md)。

本项目基于 [MIT License](LICENSE) 开源。
