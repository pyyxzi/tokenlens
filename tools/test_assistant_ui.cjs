'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const file = name => fs.readFileSync(path.join(__dirname, '..', 'frontend', name), 'utf8');

function context(snapshot, english=false) {
  return {
    t: (zh, en) => english ? en : zh,
    english, chat: [], localSnapshot: snapshot, connection: null,
    btn: (action, label, cls, extra) => `<button data-action="${action}" ${extra||''}>${label}</button>`,
  };
}
function renderer() {
  const sandbox = {window: {}};
  for (const script of ['money.js', 'usage-metrics.js', 'assistant-presenter.js']) {
    vm.runInNewContext(file(script), sandbox, {filename: script});
  }
  return sandbox.window;
}
function sample() {
  const now = {cost: 10, records: 2, tokens: 24000, requests: 2, actual_cost: 0,
    estimated_cost: 10, unknown_records: 0, input: 2000, cache_read: 5000, cache_write: 3000};
  return {
    current: now, previous: {records: 0}, evidence: [{filter: {range: '7d'}}],
    cost_breakdown: [{kind: 'estimated', records: 2}],
    daily: [{day: '2026-12-20', current: now, filter: {range: '2026-12-20~2026-12-20'}}],
    sessions: [{session: 'test', project: 'project', tool: 'codex', metrics: now,
      filter: {session: 'test', tool: 'codex'}}],
    groups: {project: [{name: 'demo', metrics: {current: now}, filter: {project: 'demo'}}]},
  };
}

test('removed workspaces are absent from navigation and settings', () => {
  const markup = file('index.html');
  assert.doesNotMatch(markup, /data-view="(?:prompt|ai-test)"|plEnabledToggle|iqEnabledToggle|aisSummaryprompt/);
  assert.match(markup, /data-ai-configure="assistant"/);
  assert.match(markup, /id="aaConnect"/);
});

test('an empty local review gives a next action without inventing a zero bill', () => {
  const {TLAssistantPresenter:p,TLMoney:m} = renderer();
  const html = p.chat(context({current: {records: 0}}));
  assert.match(html, /查看数据源/);
  assert.doesNotMatch(html, /¥0|已计价/);
  assert.equal(m.coverage({records: 0}), '暂无记录');
});

test('unconnected assistant shows a scoped local review and valid drill targets', () => {
  const {TLAssistantPresenter:p} = renderer();
  const html = p.chat(context(sample()));
  assert.match(html, /估算费用/);
  assert.match(html, /¥72\.00/);
  assert.match(html, /50\.0%/);
  assert.match(html, /2026-12-20~2026-12-20/);
  assert.match(html, /重点会话/);
  assert.match(html, /暂无可比/);
  assert.match(html, /复制摘要/);
});

test('an unresolved charge stays visibly unpriced in English', () => {
  const {TLAssistantPresenter:p,TLMoney:m} = renderer();
  const s = sample();
  Object.assign(s.current,{unknown_records: 2,cost: 0,estimated_cost: 0});
  s.cost_breakdown = [{kind:'unknown',records:2}];
  m.configure({language:'en-US',currency:'usd'});
  const html = p.chat(context(s,true));
  assert.match(html, /2 unpriced/);
  assert.doesNotMatch(html, /\$0\.00/);
});

test('project names stay text in local review cards', () => {
  const s = sample();
  s.groups.project[0].name = '<b>example';
  const html = renderer().TLAssistantPresenter.chat(context(s));
  assert.match(html, /&lt;b&gt;example/);
  assert.doesNotMatch(html, /<b>example/);
});
