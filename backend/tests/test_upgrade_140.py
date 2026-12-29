"""Synthetic source migrations, retained summaries and cost analysis for 1.4."""
import base64
import datetime as dt
from contextlib import closing
import json
import os
from pathlib import Path
import sqlite3
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from tokenlens import adapters as A
from tokenlens.backup_service import BackupService
from tokenlens.config import Config
from tokenlens.finance import Finance
from tokenlens.models import UsageRecord
from tokenlens.scanner import Scanner
from tokenlens.store import Store


class Upgrade(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.home = self.root / "测试工作区[14]"
        self.home.mkdir()
        env = patch.dict(os.environ, TOKENLENS_HOME=tmp.name, CLAUDE_CONFIG_DIR=str(self.home),
                         OPENCLAW_STATE_DIR=str(self.home), QWEN_HOME=str(self.home), HERMES_HOME=str(self.home),
                         XDG_DATA_HOME=str(self.home), CODEX_HOME=str(self.home))
        env.start()
        self.addCleanup(env.stop)
        self.cfg = Config(str(self.root / "config.json"))
        self.db = Store(str(self.root / "index.db"))
        self.addCleanup(self.db.close)
        self.fin = Finance(self.db, self.cfg)
        self.scan = Scanner(self.cfg, self.db)

    def run_scan(self, tool, fail=False):
        self.assertTrue(self.scan.start(source_id=tool))
        self.assertTrue(self.scan.wait(20))
        state = self.scan.state
        self.assertEqual(state.phase, "done", state.errors)
        self.assertEqual(bool(state.errors), fail, state.errors)
        return self.db.query("SELECT * FROM records WHERE tool=?", (tool,))

    def log(self, path, *rows):
        path = self.home / path
        path.parent.mkdir(exist_ok=True, parents=True)
        path.write_text("".join(json.dumps(r)+"\n" for r in rows), encoding="utf-8")
        return path

    @staticmethod
    def qwen(n=100):
        return dict(type="assistant", sessionId="s", uuid="event1", model="qwen3-coder", cwd="C:/Demo",
                    timestamp="2026-12-17T12:00:00Z", usageMetadata=dict(promptTokenCount=n,
                    cachedContentTokenCount=80, candidatesTokenCount=20, thoughtsTokenCount=7,
                    totalTokenCount=n+20), message={"text":"excluded"})

    def test_qwen_migration_and_replay(self):
        self.log("tmp/hash/chats/x.jsonl", self.qwen(), self.qwen())
        r, = self.run_scan("qwen-code")
        self.assertEqual((r["input"],r["cache_read"],r["output"],r["reasoning"]), (20,80,13,7))
        self.assertNotIn("excluded", r["extra"])
        self.log("projects/dir/chats/x.jsonl", self.qwen(50))
        self.assertEqual(self.run_scan("qwen-code", True)[0]["input"], 20)
        self.log("projects/dir/chats/x.jsonl", self.qwen(200))
        r, = self.run_scan("qwen-code")
        self.assertEqual(r["input"], 120)
        self.assertEqual(self.run_scan("qwen-code"), [r])
        self.assertEqual(self.scan.state.reused_files, 1)

    def test_claude_subagents_request_identity(self):
        row = dict(type="assistant", sessionId="s", uuid="u", requestId="r", timestamp=1767225600,
                   message=dict(id="m", model="claude", usage=dict(input_tokens=100, output_tokens=25)))
        self.log("projects/a/s.jsonl", row, {**row, "uuid":"u2"})
        self.log("projects/a/s/subagents/agent-abc.jsonl", {**row, "requestId":"sub"})
        self.assertEqual(len(self.run_scan("claude-code")), 2)
        self.run_scan("claude-code")
        self.assertEqual(self.scan.state.reused_files, 2)

    def test_custom_folder_validated_before_replacing(self):
        self.log("projects/a/chats/x.jsonl", self.qwen())
        self.run_scan("qwen-code")
        self.cfg.set("source_homes", {"qwen-code":str(self.home / "custom")})
        self.assertEqual(self.run_scan("qwen-code", True)[0]["input"], 20)
        self.log("custom/projects/a/chats/x.jsonl", self.qwen(120))
        r, = self.run_scan("qwen-code")
        self.assertEqual(r["input"], 40)
        with self.assertRaises(ValueError):
            self.cfg.set("source_homes", {"qwen-code":"../a*"})

    def test_codex_numbered_state_and_optional_columns(self):
        self.cfg.update({"codex_quick": True, "source_homes":{"codex":str(self.home / "override")}})
        (self.home / "override").mkdir()
        for version in (9,10):
            with closing(sqlite3.connect(self.home / "override" / ("state_%d.sqlite" % version))) as c,c:
                c.execute("CREATE TABLE threads(id,updated_at_ms,tokens_used)")
                c.execute("INSERT INTO threads VALUES('s',1767225600000,?)", (version,))
        r, = self.run_scan("codex")
        self.assertEqual((r["ts"],r["input"]), (1767225600,10))

    def test_hermes_cost_and_cache(self):
        with closing(sqlite3.connect(self.home / "state.db")) as c,c:
            c.execute("CREATE TABLE sessions(id,started_at,model,git_repo_root,input_tokens,output_tokens,"
                      "cache_read_tokens,reasoning_tokens,actual_cost_usd,estimated_cost_usd,api_call_count)")
            c.execute("INSERT INTO sessions VALUES('s',1767225600,'gpt-5','D:/Repo',20,12,5,10,0,9,3)")
        r, = self.run_scan("hermes")
        self.assertEqual((r["input"],r["output"],r["cache_read"],r["reasoning"]), (20,2,5,10))
        self.assertEqual((r["requests"],r["project"],r["cost_kind"],r["cost"]), (3,"d:/repo","actual",0))

    def test_kilo_partial_session_schema(self):
        (self.home / "kilo").mkdir()
        with closing(sqlite3.connect(self.home / "kilo/kilo.db")) as c,c:
            c.execute("CREATE TABLE session(id,time_created,model,tokens_input,tokens_output,cost)")
            c.execute("INSERT INTO session VALUES('s',1767225600000,'gpt-5',77,12,0.2)")
        r, = self.run_scan("kilo-cli")
        self.assertEqual((r["input"],r["cost"],r["cost_kind"]), (77,0.2,"estimated"))

    def test_opencode_message_project(self):
        (self.home / "opencode").mkdir()
        with closing(sqlite3.connect(self.home / "opencode/opencode.db")) as c,c:
            c.execute("CREATE TABLE session(id,directory)")
            c.execute("INSERT INTO session VALUES('s','D:/App')")
            c.execute("CREATE TABLE message(id,session_id,time_created,data)")
            c.execute("INSERT INTO message VALUES('m','s',1767225600000,?)",
                      (json.dumps({"role":"assistant","modelID":"gpt-5","tokens":{"input":10,"output":2}}),))
        r, = self.run_scan("opencode")
        self.assertEqual(r["project"], "d:/app")

    def test_openclaw_prefers_sqlite_after_migration(self):
        obj = dict(type="message", id="e", timestamp=1767225600000, message=dict(role="assistant", model="gpt-5",
                   usage=dict(input=100, output=7, cacheRead=50, cost=dict(total=0.2))))
        self.log("agents/foo/sessions/s.jsonl", dict(type="session",id="s"), obj)
        self.assertEqual(len(self.run_scan("openclaw")), 1)
        folder = self.home / "agents/foo/agent"
        folder.mkdir()
        with closing(sqlite3.connect(folder / "openclaw-agent.sqlite")) as c,c:
            c.execute("CREATE TABLE transcript_events(session_id,seq,event_json,event_zstd,event_utf8_bytes)")
            c.execute("INSERT INTO transcript_events VALUES('s',1,?,NULL,NULL)",(json.dumps(obj),))
            if A._zstandard:
                raw=json.dumps({**obj,"id":"e2"}).encode()
                c.execute("INSERT INTO transcript_events VALUES('s',2,NULL,?,?)",
                          (A._zstandard.ZstdCompressor().compress(raw),len(raw)))
        rows=self.run_scan("openclaw")
        self.assertEqual(len(rows), 2 if A._zstandard else 1)
        self.assertTrue(all(r["cost_kind"]=="estimated" and r["src"].endswith(".sqlite") for r in rows))

    def test_archive_opt_in_backup_recovery_and_clear(self):
        self.cfg.set("retain_history", True)
        path = self.log("projects/t/chats/a.jsonl", self.qwen())
        self.run_scan("qwen-code")
        path.unlink()
        self.assertFalse(self.run_scan("qwen-code"))
        self.run_scan("qwen-code")
        self.assertEqual(self.fin.history("all")["rows"][0]["tokens"], 120)
        self.assertNotIn(str(self.home), str(self.db.query("SELECT * FROM usage_archive")))
        self.db.reset()
        backup = BackupService(SimpleNamespace(cfg=self.cfg, store=self.db))
        self.addCleanup(backup.close)
        raw,_ = backup.export()
        self.assertTrue(backup.preview(base64.b64encode(raw).decode())["token"])
        self.log("projects/t/chats/a.jsonl", self.qwen())
        self.assertEqual(len(self.run_scan("qwen-code")),1)
        self.assertEqual(self.fin.history("all")["all_records"],0)
        path.unlink()
        self.run_scan("qwen-code")
        with self.assertRaises(ValueError):
            self.fin.action({"action":"history_clear"})
        self.fin.action({"action":"history_clear","confirm":True})
        self.assertEqual(self.fin.history("all")["rows"],[])

    def test_archive_disabled(self):
        p=self.log("projects/t/chats/a.jsonl",self.qwen())
        self.run_scan("qwen-code")
        p.unlink()
        self.run_scan("qwen-code")
        self.assertEqual(self.fin.history("all")["rows"],[])

    def usage(self):
        def row(day, project, value, n, model="demo", kind="estimated"):
            return UsageRecord(tool="cli", ts=int(dt.datetime(2026,12,day,12).timestamp()), model=model,
                input=n, project=project, session="session", cost=value, cost_kind=kind,
                price_version="plan-a" if value else "")
        self.db.replace_file("s", "cli", 1, 1, [row(10,"a",2,100),row(11,"a",5,200),row(11,"b",1,50),
            row(11,"b",0,3,"unpriced","unknown"),row(11,"c",1,10,"new","actual")])
        return self.fin.save_project(dict(project="a",paths=["a","b"],name="repo"))["project"]["id"]

    def test_ownership_and_rate_volume_math(self):
        owner=self.usage()
        period="2026-12-11~2026-12-11"
        managed=next(p for p in self.fin._project_rows(period) if p["managed"])
        from tokenlens.aggregator import Aggregator
        page = Aggregator(self.db, self.cfg).rankings("projects", period)
        self.assertEqual(page["total"],2)
        self.assertEqual(page["rows"][0]["owner_id"],owner)
        self.assertEqual(page["rows"][0]["total"],253)
        self.assertEqual((managed["sessions"],managed["cost"],managed["tokens"]), (1,6,253))
        rows=self.fin.anomalies(period)
        model=next(r for r in rows if r.get("model")=="demo")
        self.assertEqual((model["volume_delta"],model["mix_delta"],model["level"]), (3,1,"spike"))
        self.assertEqual(next(r for r in rows if r.get("model")=="new")["ratio"],None)
        self.assertIsNone(next(r for r in rows if r.get("project")==owner)["volume_delta"])
        self.assertFalse(self.fin.anomalies("all"))
        with self.assertRaises(ValueError):
            self.fin.save_project(dict(project="c",paths=["a","c"]))
        self.fin.action(dict(action="project_release",id=owner))
        self.assertEqual(len(self.fin._project_rows(period)),3)

    def test_bill_explanation_and_snapshot(self):
        self.usage()
        body=dict(csv="date,model,cost_usd,project\n2026-12-11,demo,8,repo\n2026-12-11,unpriced,2,b\n"
                  "2026-12-11,new,3,a\n2026-12-11,other,1,\n")
        report=self.fin.reconcile(body,save=True)
        by_model={r["model"]:r for r in report["rows"]}
        self.assertEqual(by_model["demo"]["difference"],2)
        self.assertEqual(by_model["demo"]["price_versions"],["plan-a"])
        self.assertEqual(by_model["new"]["hints"],["scope"])
        self.assertEqual(by_model["other"]["hints"],["missing"])
        self.assertEqual(by_model["unpriced"]["hints"],["unpriced"])
        self.assertEqual(self.fin.reconciliation(report["id"]),report)
        self.assertTrue(self.fin.reconcile(body,save=True)["duplicate"])
        self.assertFalse(self.fin.reconcile(dict(csv=body["csv"]+"2026-12-11,demo,9,a\n"))["importable"])
