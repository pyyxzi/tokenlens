# TokenLens

**Windows 本地 AI 编程用量与成本分析。** 从本机日志汇总多种工具的 Token，区分实付与估算，查看哪些日期、项目和会话推高了费用。

[下载 Windows x64 安装包和便携版](https://github.com/pyyxzi/tokenlens/releases/latest) · [1.5.1 变更与升级说明](docs/1.5.1.md) · [数据来源与计量范围](backend/tokenlens/SOURCES.md)

[![CI](https://github.com/pyyxzi/tokenlens/actions/workflows/ci.yml/badge.svg)](https://github.com/pyyxzi/tokenlens/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-Windows%20x64-0078D4)](https://aka.ms/windows)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](CONTRIBUTING.md)

[English](README.md) | 简体中文

---

![总览仪表盘](docs/screenshots/overview.png)

*截图均来自模拟数据，演示了部分采集时的提醒。未配置模型也能使用本地摘要和明细。*

**1.5.1** 修复了桌面端响应确认乱序导致 AI 提问、周报和月报中断的问题。默认使用微软雅黑与 Consolas，保留原版 K 图标、主题和 1120 × 740 窗口。打开「成本管理」可以按项目归集多条路径、分析异常增长、核对账单差异，并按需开启每日历史汇总。按 `Ctrl + K` 搜索页面、设置或流水。点击费用卡核对金额，点选趋势图或热力图查看当天流水。

[成本异常](docs/screenshots/anomalies.png) · [项目归属](docs/screenshots/assignment.png) · [账单差异](docs/screenshots/bill.png) · [历史保留](docs/screenshots/history.png)

<details>
<summary><b>更多截图（中文界面）</b></summary>

| 按工具分布 | 数据源 |
| :---: | :---: |
| ![按工具分布](docs/screenshots/by-tool.png) | ![数据源](docs/screenshots/sources.png) |

| 费用构成 | 深色主题 |
| :---: | :---: |
| ![费用构成](docs/screenshots/cost.png) | ![深色主题](docs/screenshots/dark.png) |

| 快速操作 | 外观与语言 |
| :---: | :---: |
| ![快速操作](docs/screenshots/quick.png) | ![设置](docs/screenshots/settings.png) |

</details>

> English UI screenshots are available in the [English README](README.md).

## 为什么需要 TokenLens

如果你同时用多个 AI 工具——Claude Code、Codex CLI、Gemini CLI、Cursor、Copilot……可读取的记录格式和详细程度各不相同。想回答"这个月我到底烧了多少 token、花在哪个模型、哪个项目上"，就得手工逆向十几种日志格式。

TokenLens 在本地整理这些记录，方便按同一口径核对。

- **一本统一台账。** 25+ 个数据源归一化到同一套 schema：输入 / 输出 / 缓存读 / 缓存写 / 推理 Token。不同工具可提供逐次记录、会话汇总或有限的活动信息。
- **逐层查看缓存效率。** 总览、工具、模型、项目、会话、流水与报告支持输入缓存命中率，适用位置同时展示均次消耗。缓存命中率取缓存读 Token 除以全部输入（未缓存输入 + 缓存读 + 缓存写），先汇总再计算；没有输入数据时显示“—”。
- **费用可核对。** 公开模型价目表加上你手动设置的单价生成 USD 估算；来源自带实际账单时保留实际值。只有订阅单位的来源会被如实标注，绝不冒充美元账单。
- **本地优先隐私。** 全部计算在本机完成，数据落在本地 SQLite。可选 AI 助手的 API 密钥用 Windows DPAPI 保护。没有遥测，没有云端面板。
- **为大量历史而生。** 增量扫描（未变化的文件按指纹跳过）、分页下钻、后台聚合——已在 30 万条记录、约 260 MiB 数据库上验证。
- **导入导出。** CSV / JSON / JSONL 导入（先完整校验再入库）、快照备份恢复、CSV 导出。
- **AI 助手。** 先在本机查看费用峰值、重点项目和会话。选好模型后可提问、生成报告和核对公开价格。
- **签名自动更新。** 后台检查 GitHub Releases，一键安装经过 minisign 签名校验的更新（托盘菜单 → 检查更新…）。

## 支持的数据源

| 默认统计粒度 | 代表来源 |
| --- | --- |
| 逐条记录 | Claude Code、Codex CLI 明细、Gemini CLI、DeepSeek Harness、ZCode、Kimi、Cline、Pi、Qwen Code、通用 API 日志与导入 |
| 汇总 | Hermes Agent、Kilo CLI、OpenClaw（仅本地可读记录）、OpenCode、WorkBuddy、Copilot CLI、Aider、Codex 快速模式 |
| 启发式识别 | Ollama、LM Studio、Cherry Studio、JetBrains AI、Zed、Kiro 等 |
| 检测与活动信息 | Cursor、Trae、Windsurf 的原生云端 Token 不计入本地合计 |

详见[来源与计量说明](backend/tokenlens/SOURCES.md)。实际字段随工具版本变化。成功读取与可获得的明细粒度分开标注。

![AI 助手的本地用量速览](docs/screenshots/assistant.png)

## 快速开始

从 [**Releases**](https://github.com/pyyxzi/tokenlens/releases/latest) 下载最新安装包（Windows 10/11 x64，NSIS 安装器），或从源码构建：

**环境要求：** Windows 10/11 x64、WebView2、Node.js LTS、Rust（MSVC 工具链）、Python 3.14 系列（建议 3.14.8+）。

```powershell
git clone https://github.com/pyyxzi/tokenlens.git
cd tokenlens
.\build.ps1 -Python 'C:\path\to\python.exe' -WorkDir 'D:\tokenlens-build'
```

`WorkDir` 存放虚拟环境、依赖和构建缓存，应放在仓库**外**；安装包输出到 `<WorkDir>\target\...\bundle`。开发调试追加 `-Dev`，已有隔离环境追加 `-UseExistingPython`。

安装运行依赖后即可单独运行后端测试。

```bash
python -m pip install -r backend/requirements.txt
python -m unittest discover -s backend/tests -v
```

## 工作原理

```text
┌──────────────┐   spawns    ┌──────────────────┐   reads    ┌─────────────┐
│  src-tauri/  │ ──────────▶ │    backend/      │ ─────────▶ │ 工具日志    │
│  Rust 宿主:  │  sidecar    │  Python 服务:    │            │ (25+ 工具)  │
│  窗口、托盘  │ ◀────────── │  扫描 · 解析 ·   │            └─────────────┘
│  IPC 桥接    │  localhost  │  聚合 · 计价 ·   │
└──────┬───────┘  + 密钥     │  服务            │   writes   ┌─────────────┐
       │ loads     token     └──────────────────┘ ─────────▶ │ SQLite 数据 │
       ▼                                                      └─────────────┘
┌──────────────┐
│  frontend/   │  原生 JS/CSS 工作台：仪表盘、排行、
│  界面包      │  下钻明细、主题、zh-CN / en-US
└──────────────┘
```

- **`src-tauri/`** — 原生窗口、托盘、单实例，以及 Python sidecar 生命周期管理（Job 对象、崩溃恢复、按代数重连）。
- **`backend/`** — 分析引擎：各数据源适配器、增量扫描器、聚合器、价目表、AI 助手服务、导入与备份。
- **`frontend/`** — 工作台界面，无框架、无构建步骤。

## 数据与隐私

- 统计在本机完成，数据库保存在系统应用数据目录。
- 统计服务只绑定 `127.0.0.1` 的随机端口，用每次启动生成的一次性密钥鉴权；前端只通过原生桥接访问它。
- 主动连接、自检或使用 AI 功能时会访问你选择的服务商。分析与报告会发送范围内的统计摘要及相关对话。凭据处理见 [SECURITY.md](SECURITY.md)。
- 核价会读取公开报价页。默认仅查参考价目表，选择官方来源或自动回退时可能通过 Bing 搜索模型名。应用也会检查 GitHub Releases，正式更新需通过签名校验。

## 文档

- [数据源记账参考](backend/tokenlens/SOURCES.md) — 统计粒度、主要日志格式与上游链接
- [验证记录](VALIDATION.md) — 功能、健壮性与性能测试结果
- [新增数据源](docs/adding-a-source.md) — 如何编写一个新适配器

## 参与贡献

欢迎 Issue 和 PR！新增数据源适配器是最有价值的贡献——见[适配器指南](docs/adding-a-source.md)和 [CONTRIBUTING.md](CONTRIBUTING.md)。适合上手的任务标注了 `good first issue`。

<!-- 搜索关键词 / Search keywords: token 统计 · token计数 · 用量统计 · AI 用量 · AI 费用统计 · 大模型 token 统计 · token 消耗 · 模型费用 · 本地统计 · token statistics · token counter · token usage tracker · AI cost calculator · LLM spend tracker -->

## 许可

[MIT](LICENSE) — 第三方声明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) 和 [`licenses/`](licenses/)。
