"""Upgrade, source lifecycle and billing regressions for TokenLens 1.2.8."""
from __future__ import annotations

import json
import os
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from tokenlens import adapters as A
from tokenlens.config import Config
from tokenlens.models import UsageRecord
from tokenlens.scanner import Scanner
from tokenlens.server import display_units
from tokenlens.store import Store


class AccountingUpgradeTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name) / "测试目录"
        self.base.mkdir()
        self.logs = self.base / "logs"
        self.logs.mkdir()
        env = patch.dict(os.environ, TOKENLENS_HOME=str(self.base), CODEX_HOME=str(self.base))
        env.start()
        self.addCleanup(env.stop)
        local = patch.object(A, "APPDATA", str(self.base))
        local.start()
        self.addCleanup(local.stop)
        self.cfg = Config(str(self.base / "config.json"))
        self.cfg.update({"api_log_roots": [str(self.logs)], "workers": 2})
        self.store = Store(str(self.base / "index.db"))
        self.addCleanup(self.store.close)
        self.scanner = Scanner(self.cfg, self.store)

    def scan(self, tool="codex", quick=False, *, expect_error=False, force=False):
        with patch.object(A.ApiLogAdapter, "BUILTIN_ROOTS", ()):
            self.assertTrue(self.scanner.start(quick=quick, source_id=tool, force=force))
            self.assertTrue(self.scanner.wait(30))
        self.assertEqual(self.scanner.state.phase, "done", self.scanner.state.errors)
        self.assertEqual(bool(self.scanner.state.errors), expect_error, self.scanner.state.errors)
        return self.store.query(
            "SELECT model,project,cost,cost_kind,cost_source,input+output+reasoning+cache_read+cache_write AS tokens "
            "FROM records WHERE tool=? ORDER BY ts", (tool,))

    def cline_log(self):
        path = self.base / "Code/User/globalStorage/saoudrizwan.claude-dev/tasks/task/ui_messages.json"
        path.parent.mkdir(parents=True)
        payload = dict(tokensIn=12138, tokensOut=149, cacheWrites=618, cacheReads=11520, cost=0)
        path.write_text(json.dumps([dict(say="api_req_started", ts=1767225600000,
                                         text=json.dumps(payload))]), encoding="utf-8")
        return path

    def test_untouched_previous_index_rebuilds_once(self):
        path = self.cline_log()
        row = UsageRecord(tool="cline", ts=1767225600, model="cline", input=618,
                          output=149, cache_write=618, cache_read=11520, cost_kind="actual")
        with patch.object(A, "PARSER_VERSION", "11-mirror-and-crossfile-dedup"):
            old = A.file_fingerprint(str(path))
        self.store.replace_file(str(path), "cline", path.stat().st_size, path.stat().st_mtime,
                                [row], fingerprint=old)
        result = self.scan("cline")
        self.assertEqual((result[0]["tokens"], result[0]["cost_kind"]), (12287, "unknown"))
        self.assertEqual(result, self.scan("cline"))
        self.assertEqual(self.scanner.state.reused_files, 1)

    def test_metadata_creation_update_and_removal(self):
        path = self.cline_log().with_name("task_metadata.json")
        self.assertEqual(self.scan("cline")[0]["model"], "cline")
        for name in ("gpt-5", "gpt-5-mini"):
            path.write_text(json.dumps({"modelId": name, "cwd": "D:/demo"}), encoding="utf-8")
            row, = self.scan("cline")
            self.assertEqual((row["model"], row["tokens"], row["cost_kind"]), (name, 12287, "estimated"))
        path.unlink()
        self.assertEqual(self.scan("cline")[0]["model"], "cline")

    def rollout(self):
        path = self.base / "sessions/rollout-test.jsonl"
        path.parent.mkdir(exist_ok=True)
        values = dict(input_tokens=110, output_tokens=0, cached_input_tokens=0)
        meta = dict(type="session_meta", payload=dict(id="id1", model="gpt-5", cwd="C:/demo"))
        usage = dict(type="event_msg", timestamp="2026-01-01T00:00:10Z",
                     payload=dict(type="token_count", info=dict(total_token_usage=values, last_token_usage=values)))
        path.write_text(json.dumps(meta) + "\n" + json.dumps(usage) + "\n", encoding="utf-8")
        return path

    def quick_database(self, empty=False):
        db = sqlite3.connect(self.base / "state_5.sqlite")
        try:
            db.execute("CREATE TABLE threads(id, cwd, model, tokens_used, created_at, updated_at, title, source, cli_version)")
            if not empty:
                db.execute("INSERT INTO threads VALUES ('id1','C:/demo','gpt-5',500,1767225600,1767225600,'x','cli','1')")
            db.commit()
        finally:
            db.close()

    def test_missing_or_empty_target_preserves_history(self):
        self.rollout()
        full = self.scan()
        self.assertEqual(full[0]["tokens"], 110)
        self.assertEqual(full, self.scan(quick=True, expect_error=True))
        self.quick_database(empty=True)
        self.assertEqual(full, self.scan(quick=True, expect_error=True))
        self.assertEqual(self.store.kv_get("codex_scan_mode"), "full")

    def test_legacy_quick_index_and_already_mixed_index(self):
        path = self.rollout()
        self.quick_database()
        self.assertEqual(self.scan(quick=True)[0]["tokens"], 500)
        self.store.kv_set("codex_scan_mode", "")
        full = self.scan()
        self.assertEqual([r["tokens"] for r in full], [110])
        # Recreate a mixed 1.2.7 index with a marker already claiming full mode.
        db = self.base / "state_5.sqlite"
        self.store.replace_file(str(db), "codex", db.stat().st_size, db.stat().st_mtime,
                                list(A.CodexAdapter({}).scan_db(str(db))))
        self.assertEqual(self.scan(), full)
        self.assertEqual(self.scan(force=True), full)
        self.assertEqual([r["tokens"] for r in self.scan(quick=True)], [500])
        self.assertTrue(path.exists())

    def test_parse_failure_in_second_representation_rolls_back(self):
        self.quick_database()
        self.rollout()
        previous = self.scan(quick=True)
        (self.base / "sessions/rollout-broken.jsonl").write_text("{broken json}\n", encoding="utf-8")
        self.assertEqual(self.scan(expect_error=True), previous)
        self.assertEqual(self.store.kv_get("codex_scan_mode"), "quick")

    def test_api_currency_and_repricing(self):
        path = self.logs / "usage.jsonl"
        rows = [{"cost": 7.2, "currency": "CNY"}, {"cost": 8}, {"cost": 9, "currency": "credits"},
                {"cost_usd": .25}, {"cost": 0, "currency": "usd"}, {"costUSD": 3, "currency": "EUR"}]
        path.write_text("".join(json.dumps(dict(id=str(i), model="gpt-5", timestamp=1767225600+i,
                                                 usage=dict(prompt_tokens=100, completion_tokens=30), **fields)) + "\n"
                                for i, fields in enumerate(rows)), encoding="utf-8")
        result = self.scan("api-log")
        self.assertEqual([r["cost_kind"] for r in result], ["unknown"]*3 + ["actual"]*2 + ["unknown"])
        self.assertEqual(sum(r["cost"] for r in result), .25)
        self.assertEqual(sum(r["tokens"] for r in result), 780)
        self.assertEqual(self.store.recalc_costs("gpt-5", (1, 2, 0, 0)), 0)
        self.assertEqual(self.scan("api-log", force=True), result)

    def test_currency_correction_supersedes_old_actual(self):
        path = self.logs / "usage.csv"
        path.write_text("timestamp,model,input,output,cost,currency\n1767225600,gpt-5,12,3,7.2,CNY\n", encoding="utf-8")
        old = UsageRecord(tool="api-log", model="gpt-5", ts=1767225600, input=12, output=3,
                          cost=7.2, cost_kind="actual", cost_source="source-report")
        self.store.replace_file(str(path), "api-log", 0, 0, [old])
        row, = self.scan("api-log")
        self.assertEqual((row["cost"], row["cost_source"], row["tokens"]), (0, "currency-unconfirmed", 15))
        self.assertEqual(json.loads(self.store.query_one("SELECT extra FROM records")["extra"])["reported_currency"], "CNY")

    def test_first_paint_matches_full_totals(self):
        from tokenlens.aggregator import Aggregator
        from tokenlens.server import cost_quality
        self.cline_log()
        self.scan("cline")
        self.rollout()
        self.scan()
        agg = Aggregator(self.store, self.cfg)
        for period in ("today", "all"):
            quick = agg.overview_totals(period)
            full = {**agg.summary(period), **cost_quality(self.store, agg, period)}
            for key in ("records", "total", "input_total", "sessions", "cost", "actual_records",
                        "estimated_cost", "unknown_records", "cache_hit_ratio", "avg_tokens_per_request"):
                self.assertEqual(quick[key], full[key], (period, key))

    def test_read_only_projection_still_closes_the_store(self):
        connection = self.store.conn()
        connection.execute("PRAGMA query_only=ON")
        self.store.close()
        with self.assertRaises(sqlite3.ProgrammingError):
            connection.execute("SELECT 1")

    def test_tray_and_app_currency(self):
        self.assertEqual(display_units(self.cfg)["display_currency"], "CNY")
        self.cfg.update({"language": "en-US"})
        self.assertEqual(display_units(self.cfg)["display_currency"], "USD")
        self.cfg.update({"display_currency": "cny", "usd_to_cny": 6.85})
        self.assertEqual(display_units(self.cfg), {"display_currency": "CNY", "usd_to_cny": 6.85})


class AssistantWorkflowTests(unittest.TestCase):
    """Exercise real profile storage with synthetic providers, never external calls."""
    def setUp(self):
        from tokenlens.server import App
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        env = patch.dict(os.environ, TOKENLENS_HOME=folder.name, CCSWITCH_HOME=folder.name)
        env.start()
        self.addCleanup(env.stop)
        local = patch("tokenlens.ccswitch.catalog", return_value={"connections": []})
        local.start()
        self.addCleanup(local.stop)
        self.app = App(Config(os.path.join(folder.name, "config.json")))
        self.addCleanup(self.shutdown)
        self.settings = self.app.ai_settings

    def shutdown(self):
        self.app.stop_event.set()
        self.app._auto_scan_thread.join(timeout=6)
        self.app.assistant.close()
        self.app.backup.close()
        self.app.store.close()

    def connect(self, model):
        body = {"target": "assistant", "connection_id": "custom", "protocol": "openai",
                "model": model, "thinking": "auto", "custom": {
                    "name": model, "base_url": "https://example.invalid/v1",
                    "api_key": "synthetic-profile-example-only"}}
        with patch.object(self.app.prompt, "check", return_value={"ok": True}):
            self.assertTrue(self.settings.check(body)["ok"])
            result = self.settings.save(body)
        self.assertNotIn(body["custom"]["api_key"], json.dumps(result))
        self.assertTrue(result["selection"]["configured"])
        return result["selection"]["connection_id"]

    def test_disconnect_and_delete_are_distinct_and_persistent(self):
        from tokenlens.ai_settings import AISettings
        first = self.connect("demo-first")
        second = self.connect("demo-second")
        value = self.settings.manage({"action": "disconnect", "connection_id": second})
        self.assertFalse(value["assignments"]["assistant"]["configured"])
        self.assertEqual(len(value["connections"]), 2)
        self.assertEqual(AISettings(self.app).selection("assistant"), {})
        value = self.settings.manage({"action": "delete", "connection_id": first})
        self.assertEqual([r["id"] for r in value["connections"]], [second])
        self.assertFalse(value["assignments"]["assistant"]["configured"])
        with self.assertRaises(ValueError):
            self.settings.manage({"action": "delete", "connection_id": "ccs_external"})

    def test_delete_active_does_not_select_another_provider(self):
        self.connect("demo-one")
        current = self.connect("demo-two")
        value = self.settings.manage({"action": "delete", "connection_id": current})
        self.assertFalse(value["assignments"]["assistant"]["configured"])
        self.assertEqual(len(value["connections"]), 1)
        with self.assertRaises(ValueError):
            self.settings.resolve("assistant")

    def test_reference_only_policy_skips_search_and_fallback(self):
        prices = self.app.assistant_prices
        body = {"models": ["gpt-5"], "source_policy": "direct", "preview_only": True}
        with patch.object(prices, "inspect", return_value={"ok": False}) as fetch:
            outcome = prices.fill(body, {})
        self.assertEqual(outcome["updated"], 0)
        fetch.assert_called_once()
        self.assertEqual(fetch.call_args.args[0]["scope"], "reference")
        self.assertFalse(fetch.call_args.args[0]["search_sources"])

    def test_report_history_and_evidence_without_paid_requests(self):
        self.connect("demo")
        events = []
        def answer(*args, **kwargs):
            text = "Review the selected time window. [E1]"
            kwargs["on_delta"](text)
            return {"ok": True, "text": text}
        with patch.object(self.app.assistant, "generate", side_effect=answer):
            result = self.app.assistant.run({"action": "weekly", "range": "7d"}, on_event=events.append)
        self.assertTrue(result["ok"])
        self.assertIn("evidence", [e["type"] for e in events])
        self.assertEqual(events[-1]["type"], "result")
        self.assertEqual(self.app.assistant.reports()[0]["id"], result["report"]["id"])
