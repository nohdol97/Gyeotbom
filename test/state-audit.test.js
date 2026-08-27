// @ts-nocheck
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { encrypt } from '../src/db.js';

process.env.CAREOS_DB_PATH = join(mkdtempSync(join(tmpdir(), 'careos-state-audit-')), 'state.sqlite');
const { server, db } = await import('../src/server.js');
const listening = new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
await listening; const port = server.address().port; const base = `http://127.0.0.1:${port}`;
after(() => server.close());

async function login(email) { const response = await fetch(base + '/login', { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ email, password: 'demo-careos-2026' }) }); assert.equal(response.status, 303); const user = db.prepare('SELECT id FROM users WHERE email=?').get(email); const session = db.prepare('SELECT csrf_token FROM sessions WHERE user_id=? ORDER BY rowid DESC LIMIT 1').get(user.id); return { cookie: response.headers.get('set-cookie').split(';')[0], csrf: session.csrf_token }; }
async function post(path, auth, data = {}) { const response = await fetch(base + path, { method: 'POST', redirect: 'manual', headers: { cookie: auth.cookie, origin: base, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ ...data, csrf: auth.csrf }) }); assert.notEqual(response.status, 500, `${path} must not return 500`); return response; }
function auditCount(targetType, targetId, action) { return db.prepare('SELECT count(*) n FROM audit_events WHERE target_type=? AND target_id=? AND action=?').get(targetType, targetId, action).n; }
function visitStatus(id) { return db.prepare('SELECT status FROM visits WHERE id=?').get(id).status; }
function reportStatus(id) { return db.prepare('SELECT status FROM visit_reports WHERE id=?').get(id).status; }

function makeVisit(id, status, managerId, extra = {}) {
  db.prepare('INSERT INTO visits VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,1)').run(
    id, 'hh-1', 'cr-1', '안심방문', '2027-01-01T09:00:00.000Z', '2027-01-01T10:00:00.000Z', status,
    extra.heldFrom || null, null, extra.actualStart || null, extra.actualEnd || null, extra.actualMinutes || 0, extra.travelMinutes || 0, 0,
  );
  if (managerId) db.prepare('INSERT INTO assignments VALUES(?,?,?,?,?,?)').run(`as-${id}`, id, managerId, 22000, 10000, new Date().toISOString());
}
function makeReport(id, visitId, status, extra = {}) {
  db.prepare('INSERT INTO visit_reports VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(id, visitId, status, encrypt('내용'), encrypt('전달'), 0, extra.submittedAt || null, extra.approvedAt || null, extra.publishedAt || null, extra.reviewerId || null, extra.changeReason || null);
}

test('every allowed visit and report transition succeeds under its role and precondition and writes exactly one audit event (C21)', async () => {
  const operator = await login('operator@gyeotbom.demo');
  const manager1 = await login('manager1@gyeotbom.demo');

  // confirmed -> assigned via manual assignment
  makeVisit('sa-v-assign', 'confirmed', null);
  const before1 = db.prepare('SELECT version FROM visits WHERE id=?').get('sa-v-assign').version;
  assert.equal((await post('/api/ops/visits/sa-v-assign/assign', operator, { expectedVersion: String(before1), managerId: 'manager-1' })).status, 303);
  assert.equal(visitStatus('sa-v-assign'), 'assigned');
  assert.equal(auditCount('visit', 'sa-v-assign', 'assigned'), 1);

  // assigned -> in_progress via manager start
  assert.equal((await post('/api/manager/visits/sa-v-assign/start', manager1)).status, 303);
  assert.equal(visitStatus('sa-v-assign'), 'in_progress');
  assert.equal(auditCount('visit', 'sa-v-assign', 'visit_started'), 1);

  // in_progress -> report_submitted via manager finish (after acknowledging attention and submitting a report)
  assert.equal((await post('/api/manager/visits/sa-v-assign/attention', manager1, { attention: 'on' })).status, 303);
  assert.equal((await post('/api/manager/visits/sa-v-assign/draft', manager1, { notes: '메모', message: '전달', follow: '' })).status, 303);
  assert.equal((await post('/api/manager/visits/sa-v-assign/submit', manager1, { notes: '메모', message: '전달', follow: '' })).status, 303);
  assert.equal((await post('/api/manager/visits/sa-v-assign/finish', manager1, { travel: '10' })).status, 303);
  assert.equal(visitStatus('sa-v-assign'), 'report_submitted');
  assert.equal(auditCount('visit', 'sa-v-assign', 'visit_finished'), 1);

  // report_submitted -> completed (visit) and submitted -> approved (report) via operator review
  const submittedReport = db.prepare('SELECT id FROM visit_reports WHERE visit_id=?').get('sa-v-assign');
  assert.equal((await post(`/api/ops/reports/${submittedReport.id}/review`, operator, { decision: 'approved' })).status, 303);
  assert.equal(visitStatus('sa-v-assign'), 'completed');
  assert.equal(reportStatus(submittedReport.id), 'approved');
  assert.equal(auditCount('report', submittedReport.id, 'report_published'), 1);

  // requested/confirmed/assigned -> cancelled
  makeVisit('sa-v-cancel-requested', 'requested', null);
  assert.equal((await post('/api/ops/visits/sa-v-cancel-requested/cancel', operator, { expectedVersion: '1' })).status, 303);
  assert.equal(visitStatus('sa-v-cancel-requested'), 'cancelled');
  assert.equal(auditCount('visit', 'sa-v-cancel-requested', 'visit_cancelled'), 1);

  // in_progress -> incident_hold, then resolve back to in_progress
  makeVisit('sa-v-incident', 'in_progress', 'manager-1', { actualStart: new Date().toISOString() });
  assert.equal((await post('/api/manager/visits/sa-v-incident/incidents', manager1, { type: '현장 안전 확인', description: '확인 필요' })).status, 303);
  assert.equal(visitStatus('sa-v-incident'), 'incident_hold');
  assert.equal(auditCount('incident', 'sa-v-incident', 'incident_opened'), 1);
  const incident = db.prepare("SELECT id FROM incidents WHERE visit_id=? AND status='open'").get('sa-v-incident');
  assert.equal((await post(`/api/ops/incidents/${incident.id}/resolve`, operator, { resolution: '조치 없음' })).status, 303);
  assert.equal(visitStatus('sa-v-incident'), 'in_progress');
  assert.equal(auditCount('incident', incident.id, 'incident_resolved'), 1);

  // submitted -> changes_requested, then changes_requested -> submitted (manager resubmission), then submitted -> approved
  makeVisit('sa-v-changes', 'report_submitted', 'manager-1');
  makeReport('sa-r-changes', 'sa-v-changes', 'submitted', { submittedAt: new Date().toISOString() });
  assert.equal((await post('/api/ops/reports/sa-r-changes/review', operator, { decision: 'changes_requested' })).status, 303);
  assert.equal(reportStatus('sa-r-changes'), 'changes_requested');
  assert.equal(visitStatus('sa-v-changes'), 'report_submitted', '수정 요청은 방문 상태를 바꾸지 않아야 한다');
  assert.equal(auditCount('report', 'sa-r-changes', 'report_changes_requested'), 1);

  db.prepare('INSERT OR REPLACE INTO visit_attention VALUES(?,?)').run('sa-v-changes', new Date().toISOString());
  assert.equal((await post('/api/manager/visits/sa-v-changes/draft', manager1, { notes: '보완', message: '전달', follow: '' })).status, 303);
  assert.equal((await post('/api/manager/visits/sa-v-changes/submit', manager1, { notes: '보완', message: '전달', follow: '' })).status, 303);
  assert.equal(reportStatus('sa-r-changes'), 'submitted');
  assert.equal(auditCount('report', 'sa-r-changes', 'report_resubmitted'), 1);

  assert.equal((await post('/api/ops/reports/sa-r-changes/review', operator, { decision: 'approved' })).status, 303);
  assert.equal(reportStatus('sa-r-changes'), 'approved');
  assert.equal(visitStatus('sa-v-changes'), 'completed');
  assert.equal(auditCount('report', 'sa-r-changes', 'report_published'), 1);
});

test('every forbidden transition, start without assignment, finish without submission and completion during an open incident returns 409 with no state change (C22)', async () => {
  const operator = await login('operator@gyeotbom.demo');
  const manager1 = await login('manager1@gyeotbom.demo');
  const manager2 = await login('manager2@gyeotbom.demo');

  // forbidden visit transition: completed -> in_progress (start an already-completed visit)
  makeVisit('sa-v-completed', 'completed', 'manager-1', { actualStart: '2027-01-01T09:00:00.000Z', actualEnd: '2027-01-01T10:00:00.000Z', actualMinutes: 60 });
  {
    const beforeSnapshot = visitStatus('sa-v-completed');
    const auditBefore = db.prepare('SELECT count(*) n FROM audit_events').get().n;
    const response = await post('/api/manager/visits/sa-v-completed/start', manager1);
    assert.equal(response.status, 409);
    assert.equal(visitStatus('sa-v-completed'), beforeSnapshot);
    assert.equal(db.prepare('SELECT count(*) n FROM audit_events').get().n, auditBefore);
  }

  // forbidden visit transition: completed -> cancelled
  {
    const auditBefore = db.prepare('SELECT count(*) n FROM audit_events').get().n;
    const response = await post('/api/ops/visits/sa-v-completed/cancel', operator, { expectedVersion: '1' });
    assert.equal(response.status, 409);
    assert.equal(visitStatus('sa-v-completed'), 'completed');
    assert.equal(db.prepare('SELECT count(*) n FROM audit_events').get().n, auditBefore);
  }

  // forbidden reassignment after start (assign an in-progress visit)
  makeVisit('sa-v-inprogress', 'in_progress', 'manager-2', { actualStart: new Date().toISOString() });
  {
    const version = db.prepare('SELECT version FROM visits WHERE id=?').get('sa-v-inprogress').version;
    const auditBefore = db.prepare('SELECT count(*) n FROM audit_events').get().n;
    const response = await post('/api/ops/visits/sa-v-inprogress/assign', operator, { expectedVersion: String(version), managerId: 'manager-1' });
    assert.equal(response.status, 409);
    assert.equal(visitStatus('sa-v-inprogress'), 'in_progress');
    assert.equal(db.prepare('SELECT count(*) n FROM assignments WHERE visit_id=?').get('sa-v-inprogress').n, 1, '기존 배정이 그대로 유지되어야 한다');
    assert.equal(db.prepare('SELECT count(*) n FROM audit_events').get().n, auditBefore);
  }

  // start without assignment: an assignment record exists but the visit itself never reached 'assigned'
  makeVisit('sa-v-unassigned-start', 'confirmed', 'manager-1');
  {
    const auditBefore = db.prepare('SELECT count(*) n FROM audit_events').get().n;
    const response = await post('/api/manager/visits/sa-v-unassigned-start/start', manager1);
    assert.equal(response.status, 409);
    assert.equal(visitStatus('sa-v-unassigned-start'), 'confirmed');
    assert.equal(db.prepare('SELECT count(*) n FROM audit_events').get().n, auditBefore);
  }

  // finish without submission: report still in draft when the manager tries to finish
  makeVisit('sa-v-nosubmit', 'in_progress', 'manager-1', { actualStart: new Date().toISOString() });
  makeReport('sa-r-nosubmit', 'sa-v-nosubmit', 'draft');
  {
    const auditBefore = db.prepare('SELECT count(*) n FROM audit_events').get().n;
    const response = await post('/api/manager/visits/sa-v-nosubmit/finish', manager1, { travel: '5' });
    assert.equal(response.status, 409);
    assert.equal(visitStatus('sa-v-nosubmit'), 'in_progress');
    assert.equal(reportStatus('sa-r-nosubmit'), 'draft');
    assert.equal(db.prepare('SELECT count(*) n FROM audit_events').get().n, auditBefore);
  }

  // completion during an open incident
  makeVisit('sa-v-incident-open', 'report_submitted', 'manager-1');
  makeReport('sa-r-incident-open', 'sa-v-incident-open', 'submitted', { submittedAt: new Date().toISOString() });
  db.prepare('INSERT INTO incidents VALUES(?,?,?,?,?,?,?,?,?,?,?)').run('sa-i-open', 'sa-v-incident-open', 'high', 'open', '현장 확인 필요', encrypt('설명'), encrypt('내부 메모'), encrypt('안전 확인 중'), 'op-1', null, null);
  {
    const auditBefore = db.prepare('SELECT count(*) n FROM audit_events').get().n;
    const response = await post('/api/ops/reports/sa-r-incident-open/review', operator, { decision: 'approved' });
    assert.equal(response.status, 409);
    assert.equal(visitStatus('sa-v-incident-open'), 'report_submitted');
    assert.equal(reportStatus('sa-r-incident-open'), 'submitted');
    assert.equal(db.prepare('SELECT count(*) n FROM audit_events').get().n, auditBefore);
  }

  // forbidden report transition: approving a changes_requested report directly, skipping manager resubmission
  makeVisit('sa-v-skip-resubmit', 'report_submitted', 'manager-1');
  makeReport('sa-r-skip-resubmit', 'sa-v-skip-resubmit', 'changes_requested', { submittedAt: new Date().toISOString(), changeReason: '보완 요청' });
  {
    const auditBefore = db.prepare('SELECT count(*) n FROM audit_events').get().n;
    const response = await post('/api/ops/reports/sa-r-skip-resubmit/review', operator, { decision: 'approved' });
    assert.equal(response.status, 409);
    assert.equal(reportStatus('sa-r-skip-resubmit'), 'changes_requested');
    assert.equal(visitStatus('sa-v-skip-resubmit'), 'report_submitted');
    assert.equal(db.prepare('SELECT count(*) n FROM audit_events').get().n, auditBefore);
  }

  // forbidden report transition: requesting changes on an already-approved (published) report
  makeVisit('sa-v-already-approved', 'completed', 'manager-1', { actualStart: '2027-01-01T09:00:00.000Z', actualEnd: '2027-01-01T10:00:00.000Z', actualMinutes: 60 });
  makeReport('sa-r-already-approved', 'sa-v-already-approved', 'approved', { submittedAt: new Date().toISOString(), approvedAt: new Date().toISOString(), publishedAt: new Date().toISOString(), reviewerId: 'op-1' });
  {
    const auditBefore = db.prepare('SELECT count(*) n FROM audit_events').get().n;
    const response = await post('/api/ops/reports/sa-r-already-approved/review', operator, { decision: 'changes_requested' });
    assert.equal(response.status, 409);
    assert.equal(reportStatus('sa-r-already-approved'), 'approved');
    assert.equal(visitStatus('sa-v-already-approved'), 'completed');
    assert.equal(db.prepare('SELECT count(*) n FROM audit_events').get().n, auditBefore);
  }
});

test('major-change audit rows carry only actor, role, action, target, status and reason code alongside the timestamp (C28)', () => {
  const columns = db.prepare('PRAGMA table_info(audit_events)').all().map((c) => c.name).sort();
  assert.deepEqual(columns, ['action', 'actor_role', 'actor_user_id', 'after_status', 'before_status', 'created_at', 'id', 'reason_code', 'target_id', 'target_type'].sort());

  const rows = db.prepare('SELECT * FROM audit_events').all();
  assert.ok(rows.length > 0);
  for (const row of rows) {
    assert.equal(Object.keys(row).sort().join(','), columns.join(','));
    assert.ok(row.actor_role, 'actor role must be present');
    assert.ok(row.action, 'action must be present');
    assert.ok(row.target_type && row.target_id, 'target must be present');
    assert.ok(row.created_at, 'timestamp must be present');
    for (const value of [row.action, row.target_type, row.target_id, row.before_status, row.after_status, row.reason_code]) {
      if (value != null) assert.doesNotMatch(String(value), /\.[A-Za-z0-9+/]{16,}\.[A-Za-z0-9+/]{16,}/, '감사 값에 암호문 형태의 원문이 섞이면 안 된다');
    }
  }
});
