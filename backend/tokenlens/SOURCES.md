Data-source accounting reference
===============================

Initial format review took place on 2026-10-15. These references establish local formats;
installed versions may expose fewer fields. Detected installations without
readable usage remain excluded from totals. An empty log is not a zero bill.

Accounting hardening (2026-10-26, PARSER_VERSION 11) — dedup semantics
changed for seven adapters; the first scan after upgrading rebuilds:

- Kimi: unscoped records are now classified per session. A monotonic,
  doubling sequence whose last value covers the session's turn totals is a
  cumulative mirror and is dropped (it used to be summed as turns, doubling
  totals). Sessions without turn detail keep the latest session-level value
  per model, so multi-model sessions no longer lose all but one model.
- CherryStudio: records are identified by their (prompt, completion, total)
  triple, so the same usage surviving in several LevelDB files (.log + .ldb
  during compaction) is stored once. Identical legitimate calls collapse too;
  undercount is preferred over the previous overcount in this approximate
  source.
- Aider: model names are extracted from chat-history headings with their
  date/time prefix stripped, so estimates match the price table again.
- ApiLog: flat reasoning_tokens are treated as included in completion_tokens
  for OpenRouter-style logs (nested usage.cost object or a provider field);
  other gateways keep them separate.
- Copilot CLI: cumulative shutdown snapshots are identified by (session,
  model) instead of file path, so a resumed session writing a new
  session-state directory no longer double-counts.
- LM Studio: a node whose usage equals the sum of its recorded children is
  an aggregate wrapper and is skipped.
- DeepSeek Harness: projection caches are matched to parsed event streams by
  the session id inside the JSON, not by filename, so naming mismatches no
  longer double-count.

1.2.8 accounting rules (parser version 12)
------------------------------------------

- The first scan invalidates older file fingerprints and JSONL cursors. Later
  scans reuse unchanged inputs. Cline subtracts both cache reads and writes
  from tokensIn. Either task metadata file can invalidate the stored result.
- Codex checks the indexed file types when switching modes, including indexes
  predating the mode marker and mixed indexes. Missing, malformed or empty
  targets keep the last usable representation. No original tool logs are deleted.
- Automatic API logs require an explicit USD field (cost_usd or costUSD) or
  a reported USD currency. Ambiguous or non-USD charges are unpriced, carry
  currency-unconfirmed provenance, and remain excluded from automatic repricing.
  Raw tokens remain included. Normalize charges to USD before manual CSV import.
- Collection status describes scan success. Detail can be exact, aggregate,
  heuristic or detection only. The latter does not contribute native tokens.

Codex CLI
---------
https://github.com/openai/codex

Reads rollout JSONL under ~/.codex/sessions/YYYY/MM/DD/ and
~/.codex/archived_sessions/ (CODEX_HOME is honoured when set). Current Codex
versions compress each rollout to .jsonl.zst; compressed files are decompressed
transparently, so a scan never silently skips a whole history. Per-response
token_usage_record ledgers are authoritative; legacy event_msg/token_count
cumulative counters are converted to deltas and a compaction/reset starts a new
segment. Forked rollouts replay the parent's history with fresh timestamps, so
usage from a non-owner thread is skipped. input_tokens includes
cached_input_tokens; the cached subset is split out so totals and costs do not
double count. The optional quick mode reads threads.tokens_used from
state_5.sqlite and is marked aggregate.

Gemini CLI
----------
Official session management and recording implementation:
https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/session-management.md
https://github.com/google-gemini/gemini-cli/blob/main/packages/core/src/services/chatRecordingService.ts
https://github.com/google-gemini/gemini-cli/blob/main/packages/core/src/services/chatRecordingTypes.ts
https://ai.google.dev/api/generate-content#UsageMetadata

Legacy JSON and current JSONL sessions (including nested subagents) are supported.
JSONL metadata/checkpoints, repeated message IDs, patches and rewinds are replayed
before usage is totaled. Cached tokens are a subset of the reported input;
thought tokens are separate from candidate output. Migrated JSON/JSONL siblings
are not counted twice. Only accounting fields are retained in replay state.

GitHub Copilot CLI
------------------
https://github.com/github/copilot-cli/issues/2000
https://github.com/github/copilot-sdk/blob/main/docs/features/streaming-events.md
https://docs.github.com/en/copilot/how-tos/copilot-sdk/features/usage-and-billing
https://github.com/github/copilot-cli/issues/3994

The adapter reads persisted session.shutdown per-model cumulative snapshots in
~/.copilot/session-state/*/events.jsonl, using the latest available snapshot.
Reasoning is a subset of output. Copilot premium-request and AIU multipliers
are not dollars; no native billing unit is mislabeled as a USD charge. Public
model prices are estimates. Live sessions and CLI versions that omit shutdown
metrics may have incomplete local totals, so this source is marked aggregate.

Pi Coding Agent
---------------
https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/session-format.md
https://github.com/earendil-works/pi/blob/main/packages/ai/src/models.ts
https://github.com/earendil-works/pi/blob/main/packages/ai/src/types.ts

Reads assistant messages and dedicated usage, compaction and branch_summary
entries under ~/.pi/agent/sessions/**/*.jsonl. Input and cache buckets are
separate. Reasoning is a subset of output. Reported usage.cost.total is retained
as actual; missing costs use model-price estimates or remain unknown.

Goose
-----
https://github.com/aaif-goose/goose/blob/main/crates/goose/src/config/paths.rs
https://github.com/aaif-goose/goose/blob/main/crates/goose/src/session/session_manager.rs
https://github.com/aaif-goose/goose/blob/main/crates/goose-provider-types/src/conversation/token_usage.rs

Discovers sessions/sessions.db in platform data directories and an absolute
GOOSE_PATH_ROOT/data override. Reads the authoritative usage_ledger first;
older sessions without ledger entries use accumulated session totals, never
both. Goose input includes cache reads/writes, so those subsets are separated
before totals and costs. provider_reported cost is actual; estimated and older
ambiguous costs remain estimates. Read-only SQLite, query time limits and source
fingerprints protect the previous committed index on failure.

Imports
-------
User-selected CSV / JSON / JSONL and supported native CLI logs are validated in
full before publication. Limit: 32 MiB input, 100,000 accounting records, four
pending previews, 64 MiB total preview storage and 15-minute preview lifetime.
Every accounting row needs a model, valid timestamp and nonnegative finite usage.
One malformed row rejects the entire file. Prompt text, response content, keys
and arbitrary metadata are discarded before saving normalized ledgers.

Retained import ledgers live in the app data directory and survive restart and
rescanning. Reimports merge by source/session/provider ID; anonymous rows use
canonical accounting fields plus an occurrence number so legitimate identical
calls within a file are not collapsed. A file selection upload grants no API
permission to read arbitrary filesystem paths. Only normalized USD costs are
accepted as charges; subscription units cannot substitute for actual fees.

Further researched sources
--------------------------
Amp: https://ampcode.com/api/external documents authenticated per-thread cloud
usage. No stable authoritative local usage format was established, so no guessed
token extraction or automatic cloud request is added. Existing broad adapters
continue to report unmeasured sources honestly. New adapters should be added only
with a reproducible accounting schema, identity and cache normalization.


1.4.0 format review (2026-12-29)
--------------------------------

Revisions are now adapter-specific on top of the shared fingerprint version.
Claude Code, OpenCode and Gemini project metadata trigger targeted re-indexing.
Folder overrides are validated per tool and take effect on the next scan.
A failed migration leaves the previous representation intact.

- [Claude Code](https://code.claude.com/docs/en/sub-agents) adds
  projects/*/*/subagents/agent-*.jsonl and respects CLAUDE_CONFIG_DIR.
  Repeated chunks within a file use the request and message IDs before the
  envelope UUID. Cache creation and cache reads are separate.
- Codex quick mode orders numbered state databases numerically, reads one
  version and accepts either seconds or millisecond timestamp columns. It
  still requires a threads table with id, tokens_used and a timestamp.
- [Gemini CLI](https://github.com/google-gemini/gemini-cli/blob/main/packages/core/src/services/chatRecordingService.ts)
  tracks .project_root for nested transcripts. Pi supports PI_CODING_AGENT_DIR.
- [Qwen Code recording](https://github.com/QwenLM/qwen-code/blob/main/packages/core/src/services/chatRecordingService.ts)
  and [storage](https://github.com/QwenLM/qwen-code/blob/main/packages/core/src/config/storage.ts):
  QWEN_HOME or ~/.qwen, projects/*/chats/*.jsonl before legacy tmp siblings.
  Only assistant usageMetadata counts. Cache is a prompt subset. If the
  reported total already equals prompt plus candidates, thoughts are split
  from candidates. An identical UUID replay in the same file counts once.
- [Hermes sessions](https://github.com/NousResearch/hermes-agent/blob/main/persistence/conversation/sessions.py)
  and [usage normalization](https://github.com/NousResearch/hermes-agent/blob/main/agent/usage_pricing.py):
  HERMES_HOME or ~/.hermes, state.db and profiles/*/state.db. Sessions are
  attributed to their start day and reported model. Input excludes cache,
  output includes reasoning. Actual USD takes precedence over estimates.
  Session-level grouping cannot reconstruct split bills for mixed-model runs.
- [Kilo CLI storage](https://github.com/Kilo-Org/kilocode/blob/main/packages/opencode/src/storage/db.ts)
  and [data folder](https://github.com/Kilo-Org/kilocode/blob/main/packages/core/src/global.ts):
  XDG_DATA_HOME/kilo/kilo.db or KILO_DB. Kilo and OpenCode support partial
  session token schemas and fall back to assistant messages if token columns
  are absent. Kilo client costs are estimates. VS Code tasks remain in Cline.
- [OpenClaw sessions](https://docs.openclaw.ai/concepts/session) and the
  [2026.12.23 package](https://www.npmjs.com/package/openclaw/v/2026.12.23):
  OPENCLAW_STATE_DIR or ~/.openclaw. Each agent uses agent/openclaw-agent.sqlite
  transcript_events (event_json or bounded event_zstd) before sessions/*.jsonl.
  Payloads moved to external cold storage are excluded. Agent estimates are
  separate from provider invoices. Use the OpenClaw format explicitly when
  importing older Pi-compatible JSONL.

Retained history is off by default. A successful, complete scan can archive
summaries for vanished files by day, tool and a one-way path fingerprint.
No original paths, prompts or per-session details enter the archive. The
archive stays outside live records, billing, rankings, AI and exports of
current usage. Same-path recovery retires its summary on successful publication.
Renamed files may retain a separate historical entry. This is not a backup of
edits, truncations, database row deletions or logs lost before the first scan.
Schema 6 backups include the archive. Schema 4 and 5 backups remain readable.
