# TokenLens

**A local AI coding ledger for Windows.** See usage across tools, distinguish paid amounts from estimates, and trace costs to individual days, projects and sessions.

[Windows x64 installer and portable ZIP](https://github.com/pyyxzi/tokenlens/releases/latest) · [1.5.1 release notes](docs/1.5.1.md) · [Source coverage](backend/tokenlens/SOURCES.md)

[![CI](https://github.com/pyyxzi/tokenlens/actions/workflows/ci.yml/badge.svg)](https://github.com/pyyxzi/tokenlens/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-Windows%20x64-0078D4)](https://aka.ms/windows)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](CONTRIBUTING.md)

[简体中文](README.zh-CN.md) | English

---

![Overview dashboard](docs/screenshots/en/overview.png)

*Screenshots use synthetic data, including a partial source. Local review and drill-downs work without a model.*

**1.5.1** fixes interrupted AI answers and weekly or monthly reports when desktop stream acknowledgements arrive out of order. The interface uses Microsoft YaHei UI for Chinese text and keeps Consolas for Latin characters and numbers. The compact 1120 × 740 window retains the original icon, themes and cost management tools. Press `Ctrl + K` to find a page, setting or record. Select the cost tile to check how charges were calculated. Click a date in the trend chart or heatmap to open that day's records.

[Cost changes](docs/screenshots/en/anomalies.png) · [Project assignment](docs/screenshots/en/assignment.png) · [Bill evidence](docs/screenshots/en/bill.png) · [History](docs/screenshots/en/history.png)

<details>
<summary><b>More screenshots</b></summary>

| Usage by tool | Data sources |
| :---: | :---: |
| ![Usage by tool](docs/screenshots/en/by-tool.png) | ![Data sources](docs/screenshots/en/sources.png) |

| Cost breakdown | Dark mode |
| :---: | :---: |
| ![Cost breakdown](docs/screenshots/en/cost.png) | ![Dark mode](docs/screenshots/en/dark.png) |

| Quick actions | Appearance |
| :---: | :---: |
| ![Quick actions](docs/screenshots/en/quick.png) | ![Settings](docs/screenshots/en/settings.png) |

</details>

## Why TokenLens

If you use several AI tools — Claude Code, Codex CLI, Gemini CLI, Cursor, Copilot, … — available usage logs vary in format and detail. Answering *"what did I actually burn this month, on which model, in which project?"* means reverse-engineering a dozen log formats by hand.

TokenLens brings these records together locally.

- **One unified ledger.** 25+ data sources normalized into a single schema: input / output / cache-read / cache-write / reasoning tokens, with detail ranging from individual calls to session aggregates.
- **Cache efficiency at every level.** Input token cache hit rate appears in the overview, tool/model/project/session views, records and reports, with average tokens per call where applicable. Cache hit rate is cache-read tokens divided by all input tokens (uncached + cache read + cache write), computed after aggregation; no input data is shown as N/A.
- **Cost you can reason about.** Public per-model price tables plus your own manual prices produce USD estimates; provider-reported actuals are kept when the source exposes them. Subscription-only sources are labeled honestly instead of being mislabeled as dollars.
- **Local-first privacy.** Everything runs on your machine and lands in a local SQLite database. API keys for the optional AI assistant are protected with Windows DPAPI. No telemetry, no cloud dashboard.
- **Built for big histories.** Incremental scanning (unchanged files are skipped by fingerprint), paginated drill-downs, background aggregation — validated against a 300k-record, ~260 MiB database.
- **Import & export.** CSV / JSON / JSONL import with full pre-validation, snapshot backup & restore, CSV export.
- **AI Assistant.** Review peak days, projects and sessions locally. Connect a model for questions, reports and price checks.
- **Signed auto-updates.** The app quietly checks GitHub Releases and offers one-click signed updates (tray menu → *Check for updates…*).

## Supported data sources

| Default detail | Examples |
| --- | --- |
| Event data | Claude Code, Codex CLI rollouts, Gemini CLI, DeepSeek Harness, ZCode, Kimi, Cline, Pi, Qwen Code, API logs and imports |
| Aggregate | Hermes Agent, Kilo CLI, OpenClaw (local transcripts only), OpenCode, WorkBuddy, Copilot CLI, Aider, Codex quick mode |
| Heuristic | Ollama, LM Studio, Cherry Studio, JetBrains AI, Zed, Kiro and others |
| Detection or activity only | Native cloud token counts from Cursor, Trae and Windsurf are excluded from the local total |

See [source accounting notes](backend/tokenlens/SOURCES.md). Fields depend on the installed tool version. Collection status and data granularity are separate.

![Local assistant review](docs/screenshots/en/assistant.png)

## Getting started

Download the latest installer from [**Releases**](https://github.com/pyyxzi/tokenlens/releases/latest) (Windows 10/11 x64, NSIS installer), or build from source:

**Requirements:** Windows 10/11 x64, WebView2, Node.js LTS, Rust (MSVC toolchain), Python 3.14 series (3.14.8+ recommended).

```powershell
git clone https://github.com/pyyxzi/tokenlens.git
cd tokenlens
.\build.ps1 -Python 'C:\path\to\python.exe' -WorkDir 'D:\tokenlens-build'
```

`WorkDir` holds the virtual environment, dependencies and build caches and should live **outside** the repository; the installer ends up in `<WorkDir>\target\...\bundle`. Append `-Dev` for a development build, or `-UseExistingPython` if you already have an isolated environment.

Install the Python dependencies before running the backend tests.

```bash
python -m pip install -r backend/requirements.txt
python -m unittest discover -s backend/tests -v
```

## How it works

```text
┌──────────────┐   spawns    ┌──────────────────┐   reads    ┌─────────────┐
│  src-tauri/  │ ──────────▶ │    backend/      │ ─────────▶ │ tool logs   │
│  Rust host:  │  sidecar    │  Python service: │            │ (25+ tools) │
│  window,tray │ ◀────────── │  scan · parse ·  │            └─────────────┘
│  IPC bridge  │  localhost  │  aggregate ·     │
└──────┬───────┘  + secret   │  price · serve   │   writes   ┌─────────────┐
       │ loads     token     └──────────────────┘ ─────────▶ │ SQLite DB   │
       ▼                                                      └─────────────┘
┌──────────────┐
│  frontend/   │  vanilla JS/CSS workbench: dashboard, rankings,
│  UI bundle   │  drill-downs, themes, zh-CN / en-US
└──────────────┘
```

- **`src-tauri/`** — native window, tray, single-instance, and the Python sidecar lifecycle (job objects, crash recovery, generation-based reconnection).
- **`backend/`** — the analytics engine: adapters for every data source, incremental scanner, aggregator, price tables, AI assistant services, import/backup.
- **`frontend/`** — the workbench UI, no framework, no build step.

## Data & privacy

- Statistics are computed locally; the database lives in the system app-data directory.
- The analytics service binds to `127.0.0.1` on a random port, authenticated with a per-launch secret; the frontend talks to it only through the native bridge.
- Model lookup, checks and AI tasks contact your selected provider. Analysis and reports share scoped usage summaries and relevant conversation. See [SECURITY.md](SECURITY.md).
- Price lookup contacts public pricing pages. Reference lists are the default. Official and fallback lookup can use Bing to search for model names. Automatic update checks contact GitHub Releases and verify signed updates before installation.

## Documentation

- [Data-source accounting reference](backend/tokenlens/SOURCES.md) — granularity, selected log formats and upstream links
- [Validation record](VALIDATION.md) — functional, robustness and performance test results
- [Adding a data source](docs/adding-a-source.md) — how to write a new adapter

## Contributing

Issues and pull requests are welcome! New data-source adapters are the single most valuable contribution — see the [adapter guide](docs/adding-a-source.md) and [CONTRIBUTING.md](CONTRIBUTING.md) to start. Good first issues are labeled `good first issue`.

<!-- 搜索关键词 / Search keywords: token statistics · token counter · token usage tracker · AI usage analytics · AI cost calculator · LLM spend tracker · Claude Code usage · Codex CLI usage · Gemini CLI usage · Cursor usage · token 统计 · token计数 · 用量统计 · AI 用量 · AI 费用统计 · 大模型 token 统计 · token 消耗 · 模型费用 · 本地统计 -->

## License

[MIT](LICENSE) — third-party notices in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) and [`licenses/`](licenses/).
