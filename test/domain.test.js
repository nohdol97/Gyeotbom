import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { transitionVisit, transitionReport, safeCsv, costOf } from '../src/domain.js';

process.env.CAREOS_DB_PATH = join(mkdtempSync(join(tmpdir(), 'careos-domain-')), 'domain.sqlite');
const { server, db } = await import('../src/server.js');
const listening = new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
await listening; const address = server.address();
const port = typeof address === 'object' && address !== null ? address.port : 0;
const base = `http://127.0.0.1:${port}`;
after(() => server.close());

async function loginOperator() {
  const response = await fetch(base + '/login', { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ email: 'operator@gyeotbom.demo', password: 'demo-careos-2026' }) });
  assert.equal(response.status, 303);
  return { cookie: response.headers.get('set-cookie').split(';')[0] };
}
function parseCsvRows(text) {
  return text.replace(/^﻿/, '').trim().split('\n').map((line) => [...line.matchAll(/"((?:[^"]|"")*)"/g)].map((m) => m[1].replaceAll('""', '"')));
}

test('visit transition blocks direct completion from incident hold', () => {
  assert.throws(() => transitionVisit({ status: 'incident_hold', heldFromStatus: 'report_submitted' }, 'completed', { role: 'operator', resolved: true }), /안전 확인/);
});
test('assigned manager can start and submitted report can finish', () => {
  assert.equal(transitionVisit({ status: 'assigned' }, 'in_progress', { role: 'manager', assigned: true }).status, 'in_progress');
  assert.equal(transitionVisit({ status: 'in_progress' }, 'report_submitted', { role: 'manager', reportSubmitted: true }).status, 'report_submitted');
});
test('report state and CSV safety follow the domain contract', () => {
  assert.equal(transitionReport('submitted', 'changes_requested'), 'changes_requested');
  assert.equal(safeCsv('=SUM(A1:A2)'), "'=SUM(A1:A2)");
  assert.equal(costOf({ actualMinutes: 90, travelMinutes: 20, directCost: 3000 }, { activityRate: 22000, travelRate: 10000 }), 39333);
});

test('visit and report state matrices accept only declared edges and keep rejected input unchanged',()=>{
  const statuses=['requested','confirmed','assigned','in_progress','report_submitted','completed','cancelled'];const allowed=new Set(['requested>confirmed','requested>cancelled','confirmed>assigned','confirmed>cancelled','assigned>in_progress','assigned>cancelled','in_progress>report_submitted','report_submitted>completed']);for(const from of statuses)for(const to of statuses){const key=`${from}>${to}`,visit={status:from};const context={role:to==='in_progress'||to==='report_submitted'?'manager':'operator',assigned:true,reportSubmitted:true};if(allowed.has(key))assert.equal(transitionVisit(visit,to,context).status,to,key);else {assert.throws(()=>transitionVisit(visit,to,context),undefined,key);assert.equal(visit.status,from)}}
  for(const from of ['confirmed','assigned','in_progress','report_submitted']){const held=transitionVisit({status:from},'incident_hold',{role:'manager'});assert.equal(held.heldFromStatus,from);assert.equal(transitionVisit(held,from,{role:'operator',resolved:true}).status,from);assert.throws(()=>transitionVisit(held,'completed',{role:'operator',resolved:true}))}
  assert.throws(()=>transitionVisit({status:'assigned'},'in_progress',{role:'operator',assigned:true}));assert.throws(()=>transitionVisit({status:'assigned'},'in_progress',{role:'manager',assigned:false}));assert.throws(()=>transitionVisit({status:'in_progress'},'report_submitted',{role:'manager',reportSubmitted:false}));assert.throws(()=>transitionVisit({status:'report_submitted'},'completed',{role:'operator',incidentOpen:true}));
  {const v={status:'assigned'};assert.throws(()=>transitionVisit(v,'in_progress',{role:'manager',assigned:false}));assert.equal(v.status,'assigned')}
  const reportEdges=new Set(['draft>submitted','submitted>changes_requested','submitted>approved','changes_requested>submitted']);for(const from of ['draft','submitted','changes_requested','approved'])for(const to of ['draft','submitted','changes_requested','approved'])reportEdges.has(`${from}>${to}`)?assert.equal(transitionReport(from,to),to):assert.throws(()=>transitionReport(from,to));
});

test('safeCsv neutralizes every CSV formula-leading character and leaves other content untouched (C19)', () => {
  for (const leading of ['=', '+', '-', '@', '\t', '\r']) {
    assert.equal(safeCsv(`${leading}cmd|'/C calc'!A1`), `'${leading}cmd|'/C calc'!A1`);
  }
  assert.equal(safeCsv('일반 텍스트'), '일반 텍스트');
  assert.equal(safeCsv('a=b+c'), 'a=b+c');
  assert.equal(safeCsv(null), '');
  assert.equal(safeCsv(0), '0');
});

test('full-cost formula matches the exported CSV row by row for a seeded period, and injected fields are neutralized in the real export (C19)', async () => {
  const operator = await loginOperator();

  const allCompleted = db.prepare("SELECT v.id,v.service,v.scheduled_start,v.actual_minutes,v.travel_minutes,v.direct_cost,x.activity_rate,x.travel_rate FROM visits v JOIN assignments x ON x.visit_id=v.id WHERE v.status='completed'").all();
  assert.ok(allCompleted.length >= 2, 'seed must contain at least two completed, assigned visits to exercise period filtering');
  const expectedFullCost = new Map(allCompleted.map((v) => [v.id, costOf({ actualMinutes: v.actual_minutes, travelMinutes: v.travel_minutes, directCost: v.direct_cost }, { activityRate: v.activity_rate, travelRate: v.travel_rate })]));

  const fullCsv = await fetch(base + '/api/ops/exports/costs.csv', { headers: { cookie: operator.cookie } });
  const fullRows = parseCsvRows(await fullCsv.text());
  assert.deepEqual(fullRows[0], ['방문ID', '서비스', '추정완전원가']);
  assert.equal(fullRows.length - 1, expectedFullCost.size, '내보내기 행 수는 완료된 방문 수와 일치해야 한다');
  for (const [id, service, cost] of fullRows.slice(1)) {
    assert.ok(expectedFullCost.has(id), `${id} must be a real completed visit`);
    assert.equal(Number(cost), expectedFullCost.get(id), `${id} exported cost must equal activity_minutes*activity_rate/60 + travel_minutes*travel_rate/60 + direct_cost`);
  }

  const period = { from: '2026-08-19', to: '2026-08-19' };
  const inPeriod = allCompleted.filter((v) => v.scheduled_start >= period.from && v.scheduled_start <= `${period.to}T23:59:59.999Z`);
  assert.ok(inPeriod.length > 0 && inPeriod.length < allCompleted.length, '기간 필터가 실제로 일부만 남겨야 검증 의미가 있다');
  const periodCsv = await fetch(base + `/api/ops/exports/costs.csv?from=${period.from}&to=${period.to}`, { headers: { cookie: operator.cookie } });
  const periodRows = parseCsvRows(await periodCsv.text()).slice(1);
  assert.equal(periodRows.length, inPeriod.length);
  for (const v of inPeriod) {
    const row = periodRows.find(([id]) => id === v.id);
    assert.ok(row, `${v.id} must appear in the period export`);
    assert.equal(Number(row[2]), expectedFullCost.get(v.id));
  }
  for (const v of allCompleted.filter((v) => !inPeriod.includes(v))) {
    assert.ok(!periodRows.some(([id]) => id === v.id), `${v.id} is outside the period and must not appear`);
  }

  const dangerousId = 'req-csv-injection-check';
  db.prepare('INSERT INTO service_requests VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run(dangerousId, null, '어르신', '도움', '=1+1|calc', '\t+cmd', null, null, 'submitted', new Date().toISOString(), new Date(Date.now() + 86400000).toISOString(), null);
  const requestsCsv = await (await fetch(base + '/api/ops/exports/requests.csv', { headers: { cookie: operator.cookie } })).text();
  const requestRow = parseCsvRows(requestsCsv).find(([id]) => id === dangerousId);
  assert.ok(requestRow, 'injected request must still be exported');
  assert.equal(requestRow[1], "'=1+1|calc", '수식으로 해석될 수 있는 지역 필드는 무력화되어야 한다');
  assert.equal(requestRow[2], "'\t+cmd", '탭으로 시작하는 주기 필드도 무력화되어야 한다');
});
