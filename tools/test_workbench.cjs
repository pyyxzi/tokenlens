'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {matches, barMode, heatStats} = require('../frontend/workbench.js');
const {costRows} = require('../frontend/overview.js');

test('cost breakdown keeps unknown, free, actual zero and estimated amounts distinct', () => {
  const summary = {actual_records: 1, actual_cost: 0, estimated_records: 4, estimated_cost: 9.762,
    free_records: 2, unknown_records: 3, unknown_cost: 999};
  assert.deepEqual(costRows(summary), [
    {kind:'actual',count:1,amount:0},
    {kind:'estimated',count:4,amount:9.762},
    {kind:'free',count:2,amount:0},
    {kind:'unknown',count:3,amount:null},
  ]);
});

test('a partial summary does not manufacture actual charges', () => {
  const rows = costRows({records:4, estimated_records:4, estimated_cost:1.23456});
  assert.equal(rows[0].amount,null);
  assert.equal(rows[1].amount,1.23456);
  assert.equal(rows[3].count,0);
});

test('heatmap totals count active dates, including calls with no token breakdown', () => {
  const days=[{requests:1,total:0},{requests:0,total:0},{total:7000},{requests:4,total:1}];
  assert.deepEqual(heatStats(days),{active:3,tokens:7001});
  assert.deepEqual(heatStats([]),{active:0,tokens:0});
});

test('bars require enough width for each series without silently omitting any day', () => {
  assert.equal(barMode(1,640,1),false);
  assert.equal(barMode(30,440,2),true);
  assert.equal(barMode(90,360,1),true);
  assert.equal(barMode(90,360,2),false);
  assert.equal(barMode(365,600,1),false);
});

test('commands match localized labels and English keywords in any order', () => {
  const commands = [{name:'设置 · 扫描与来源',keywords:'Collection scan'},
    {name:'设置 · 预算提醒',keywords:'Budget'}, {name:'明细流水',keywords:'records'}];
  assert.deepEqual(matches(commands,'  bUDGet   设置  '), [commands[1]]);
  assert.deepEqual(matches(commands,'流水'),[commands[2]]);
  assert.deepEqual(matches(commands,'   '),commands);
  assert.deepEqual(matches(commands,'[]*'),[]);
});

test('commands only include the choices supplied by the visible UI', () => {
  const available=[{name:'总览',keywords:'overview'}];
  assert.deepEqual(matches(available,'assistant'),[]);
  assert.deepEqual(matches(available,'overview'),available);
});
