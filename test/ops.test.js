// @ts-nocheck
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.CAREOS_DB_PATH = join(mkdtempSync(join(tmpdir(), 'careos-ops-')), 'ops.sqlite');
const { server, db } = await import('../src/server.js');
const { encrypt, decrypt } = await import('../src/db.js');
const { costOf } = await import('../src/domain.js');
const listening = new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
await listening; const port = server.address().port; const base = `http://127.0.0.1:${port}`;

async function login(email) { const response = await fetch(base + '/login', { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ email, password: 'demo-careos-2026' }) }); assert.equal(response.status, 303); const user = db.prepare('SELECT id FROM users WHERE email=?').get(email); const session = db.prepare('SELECT csrf_token FROM sessions WHERE user_id=? ORDER BY rowid DESC LIMIT 1').get(user.id); return { cookie: response.headers.get('set-cookie').split(';')[0], csrf: session.csrf_token }; }
async function post(path, auth, data = {}) { const response = await fetch(base + path, { method: 'POST', redirect: 'manual', headers: { cookie: auth.cookie, origin: base, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ ...data, csrf: auth.csrf }) }); assert.notEqual(response.status, 500, `${path} must not return 500`); return response; }
async function get(path, auth) { const response = await fetch(base + path, { headers: { cookie: auth.cookie } }); assert.notEqual(response.status, 500, `${path} must not return 500`); return response; }
after(() => server.close());

const unesc = (s) => s.replace(/&amp;/g, '&');
function queueLinks(html) { return [...html.matchAll(/<a href="([^"]+)"><strong>([^<]+)<\/strong><br>(?:<span[^>]*>)?([^<]+)/g)].map((m) => ({ href: unesc(m[1]), value: m[2], label: m[3] })); }
function sectionLinks(html, heading) { const idx = html.indexOf(`<h2>${heading}</h2>`); if (idx === -1) return []; const ulMatch = html.slice(idx).match(/<ul>([\s\S]*?)<\/ul>/); if (!ulMatch) return []; return [...ulMatch[1].matchAll(/<a href="([^"]+)">([^<]+)<\/a>/g)].map((m) => ({ href: unesc(m[1]), text: m[2] })); }
function rowsOf(html) { const bodyMatch = html.match(/<tbody>([\s\S]*?)<\/tbody>/); return bodyMatch ? (bodyMatch[1].match(/<tr>/g) || []).length : 0; }
function articlesOf(html, cls) { return (html.match(new RegExp(`<article class="${cls}"`, 'g')) || []).length; }

test('KPI figures on the metrics screen equal the seed data\'s own status, time, feedback and incident counts (C18)', async () => {
  const operator = await login('operator@gyeotbom.demo');
  const html = await (await get('/ops/metrics', operator)).text();

  for (const s of ['requested', 'confirmed', 'assigned', 'in_progress', 'report_submitted', 'completed', 'cancelled', 'incident_hold']) {
    const dbCount = db.prepare('SELECT count(*) n FROM visits WHERE status=?').get(s).n;
    const match = html.match(new RegExp(`<strong>(\\d+)</strong><br><span class="status ${s}">`));
    if (dbCount === 0) { assert.ok(!match, `${s} visits absent must not appear as a KPI tile`); continue; }
    assert.ok(match, `${s} KPI tile must exist`);
    assert.equal(Number(match[1]), dbCount, s);
  }

  const unassignedDb = db.prepare("SELECT count(*) n FROM visits v LEFT JOIN assignments a ON a.visit_id=v.id WHERE v.status IN ('confirmed','assigned') AND a.id IS NULL").get().n;
  assert.match(html, new RegExp(`<strong>${unassignedDb}</strong><br>미배정`));

  const startedRows = db.prepare('SELECT * FROM visits WHERE actual_start IS NOT NULL').all();
  const onTimeDb = startedRows.filter((v) => (Date.parse(v.actual_start) - Date.parse(v.scheduled_start)) / 60000 <= 15).length;
  const onTimePercent = startedRows.length ? Math.round((onTimeDb / startedRows.length) * 100) : 0;
  assert.match(html, new RegExp(`<strong>${onTimePercent}%</strong><br>정시 도착률`));

  const completedRows = db.prepare("SELECT * FROM visits WHERE status='completed'").all();
  const avgTravelDb = completedRows.length ? Math.round(completedRows.reduce((n, v) => n + v.travel_minutes, 0) / completedRows.length) : 0;
  assert.match(html, new RegExp(`<strong>${avgTravelDb}분</strong><br>평균 이동시간`));

  const incidentsDb = db.prepare('SELECT count(*) n FROM incidents').get().n;
  assert.match(html, new RegExp(`<strong>${incidentsDb}</strong><br>사고·민원`));

  const satisfactions = db.prepare('SELECT s.* FROM satisfaction_responses s JOIN visit_reports r ON r.id=s.report_id').all();
  const avgScoreDb = (satisfactions.length ? satisfactions.reduce((n, s) => n + s.score, 0) / satisfactions.length : 0).toFixed(1);
  const reuseDb = satisfactions.filter((s) => s.intent === '있음').length;
  assert.match(html, new RegExp(`<strong>${avgScoreDb}</strong><br>만족도 · 재이용 ${reuseDb}/${satisfactions.length}`));

  const approvedRows = db.prepare("SELECT r.*,v.actual_end FROM visit_reports r JOIN visits v ON v.id=r.visit_id WHERE r.status='approved'").all();
  const sameDayDb = approvedRows.filter((r) => r.published_at?.slice(0, 10) === r.actual_end?.slice(0, 10)).length;
  const sameDayPercent = approvedRows.length ? Math.round((sameDayDb / approvedRows.length) * 100) : 0;
  assert.match(html, new RegExp(`<strong>${sameDayPercent}%</strong><br>당일 보고 완료율`));
});

test('operator exception queue and KPI links open the real underlying list under the identical filter (C12)', async () => {
  const operator = await login('operator@gyeotbom.demo');

  const home = await (await get('/ops', operator)).text();
  const homeLinks = queueLinks(home);
  const unassignedHome = homeLinks.find((l) => l.label === '미배정 방문');
  const pendingHome = homeLinks.find((l) => l.label === '보고 검수 대기');
  const totalHome = homeLinks.find((l) => l.label === '전체 방문');
  const incidentsHome = homeLinks.find((l) => l.label === '안전 확인 중');
  assert.ok(unassignedHome && pendingHome && totalHome && incidentsHome);

  const unassignedDb = db.prepare("SELECT count(*) n FROM visits v LEFT JOIN assignments a ON a.visit_id=v.id WHERE v.status IN ('confirmed','assigned') AND a.id IS NULL").get().n;
  assert.equal(Number(unassignedHome.value), unassignedDb);
  assert.equal(rowsOf(await (await get(unassignedHome.href, operator)).text()), unassignedDb);

  const pendingDb = db.prepare("SELECT count(*) n FROM visit_reports WHERE status IN ('submitted','changes_requested')").get().n;
  assert.equal(Number(pendingHome.value), pendingDb);
  assert.equal(articlesOf(await (await get(pendingHome.href, operator)).text(), 'product'), pendingDb);

  const totalDb = db.prepare('SELECT count(*) n FROM visits').get().n;
  assert.equal(Number(totalHome.value), totalDb);
  assert.equal(rowsOf(await (await get(totalHome.href, operator)).text()), totalDb);

  const openIncidentDb = db.prepare("SELECT count(*) n FROM incidents WHERE status='open'").get().n;
  assert.equal(Number(incidentsHome.value), openIncidentDb);
  assert.equal(articlesOf(await (await get(incidentsHome.href, operator)).text(), 'danger-box'), openIncidentDb);

  const metrics = await (await get('/ops/metrics', operator)).text();
  const metricLinks = queueLinks(metrics);

  for (const s of ['requested', 'confirmed', 'assigned', 'in_progress', 'report_submitted', 'completed', 'cancelled', 'incident_hold']) {
    const entry = metricLinks.find((l) => l.href.includes(`filter=${s}`) && l.href.startsWith('/ops/visits'));
    const dbCount = db.prepare('SELECT count(*) n FROM visits WHERE status=?').get(s).n;
    if (!entry) { assert.equal(dbCount, 0, `${s} should only be absent from KPI when there are zero visits`); continue; }
    assert.equal(Number(entry.value), dbCount, s);
    assert.equal(rowsOf(await (await get(entry.href, operator)).text()), dbCount, s);
  }

  const metricUnassigned = metricLinks.find((l) => l.href.includes('filter=unassigned'));
  assert.equal(Number(metricUnassigned.value), unassignedDb);

  const startedDb = db.prepare('SELECT count(*) n FROM visits WHERE actual_start IS NOT NULL').get().n;
  const metricStarted = metricLinks.find((l) => l.href.includes('filter=started'));
  assert.equal(rowsOf(await (await get(metricStarted.href, operator)).text()), startedDb);

  const approvedDb = db.prepare("SELECT count(*) n FROM visit_reports WHERE status='approved'").get().n;
  const metricApproved = metricLinks.find((l) => l.href.startsWith('/ops/reports'));
  assert.equal(articlesOf(await (await get(metricApproved.href, operator)).text(), 'product'), approvedDb);

  const allIncidentsDb = db.prepare('SELECT count(*) n FROM incidents').get().n;
  const metricIncidents = metricLinks.find((l) => l.label === '사고·민원');
  assert.equal(Number(metricIncidents.value), allIncidentsDb);
  assert.equal(articlesOf(await (await get(metricIncidents.href, operator)).text(), 'danger-box'), allIncidentsDb);

  for (const link of sectionLinks(metrics, '매니저별 활동시간')) {
    const managerId = new URL(base + link.href).searchParams.get('manager');
    const minutesDb = db.prepare("SELECT COALESCE(SUM(v.actual_minutes),0) n FROM visits v JOIN assignments a ON a.visit_id=v.id WHERE a.manager_id=? AND v.status='completed'").get(managerId).n;
    const countDb = db.prepare("SELECT count(*) n FROM visits v JOIN assignments a ON a.visit_id=v.id WHERE a.manager_id=? AND v.status='completed'").get(managerId).n;
    assert.equal(link.text.split('·')[1].trim(), `${minutesDb}분`);
    assert.equal(rowsOf(await (await get(link.href, operator)).text()), countDb);
  }

  for (const link of sectionLinks(metrics, '가구별 완료 서비스')) {
    const householdId = new URL(base + link.href).searchParams.get('household');
    const countDb = db.prepare("SELECT count(*) n FROM visits WHERE household_id=? AND status='completed'").get(householdId).n;
    assert.equal(link.text.split('·')[1].trim(), `${countDb}회`);
    assert.equal(rowsOf(await (await get(link.href, operator)).text()), countDb);
  }

  for (const link of sectionLinks(metrics, '서비스별 추정 완전원가')) {
    const service = new URL(base + link.href).searchParams.get('service');
    const rows = db.prepare("SELECT v.*,a.activity_rate,a.travel_rate FROM visits v JOIN assignments a ON a.visit_id=v.id WHERE v.service=? AND v.status='completed'").all(service);
    const expectedCost = rows.reduce((sum, v) => sum + costOf({ actualMinutes: v.actual_minutes, travelMinutes: v.travel_minutes, directCost: v.direct_cost }, { activityRate: v.activity_rate, travelRate: v.travel_rate }), 0);
    assert.equal(link.text.split('·')[1].trim(), `${expectedCost.toLocaleString()}원`);
    assert.equal(rowsOf(await (await get(link.href, operator)).text()), rows.length);
  }
});

test('operator creates and edits households, family members, care recipients and consents, then re-reads them (C13)', async () => {
  const operator = await login('operator@gyeotbom.demo');

  const created = await post('/api/ops/records/household', operator, { label: '테스트 가구', recipient: '테스트 어르신', address: '서울시 테스트구 1길 1', familyEmail: 'ops-test-family@example.test', familyPhone: '010-2222-3333', consentMethod: '서면' });
  assert.equal(created.status, 303);

  const household = db.prepare('SELECT * FROM households WHERE label=?').get('테스트 가구');
  assert.ok(household);
  assert.equal(decrypt(household.address_cipher), '서울시 테스트구 1길 1');
  const recipient = db.prepare('SELECT * FROM care_recipients WHERE household_id=?').get(household.id);
  assert.equal(recipient.name, '테스트 어르신');
  const family = db.prepare('SELECT * FROM family_members WHERE household_id=?').get(household.id);
  assert.equal(decrypt(family.phone_cipher), '010-2222-3333');
  const consent = db.prepare('SELECT * FROM consents WHERE household_id=?').get(household.id);
  assert.equal(consent.method, '서면');

  assert.equal((await post(`/api/ops/records/household/${household.id}`, operator, { expectedVersion: String(household.version), label: '테스트 가구 수정', address: '서울시 수정구 2길 2', coordinator: '박수정' })).status, 303);
  const rereadHousehold = db.prepare('SELECT * FROM households WHERE id=?').get(household.id);
  assert.equal(rereadHousehold.label, '테스트 가구 수정');
  assert.equal(decrypt(rereadHousehold.address_cipher), '서울시 수정구 2길 2');
  assert.equal(rereadHousehold.coordinator, '박수정');
  assert.equal(rereadHousehold.version, household.version + 1);

  assert.equal((await post(`/api/ops/records/recipient/${recipient.id}`, operator, { expectedVersion: String(recipient.version), name: '테스트 어르신 수정', preferences: '느린 설명을 선호합니다', emergency: '위험 시 119 우선 연락' })).status, 303);
  const rereadRecipient = db.prepare('SELECT * FROM care_recipients WHERE id=?').get(recipient.id);
  assert.equal(rereadRecipient.name, '테스트 어르신 수정');
  assert.equal(decrypt(rereadRecipient.preferences_cipher), '느린 설명을 선호합니다');
  assert.equal(decrypt(rereadRecipient.emergency_cipher), '위험 시 119 우선 연락');
  assert.equal(rereadRecipient.active, 0, '체크하지 않은 활동 상태는 비활성으로 저장되어야 한다');

  assert.equal((await post(`/api/ops/records/family/${family.id}`, operator, { expectedVersion: String(family.version), relation: '배우자', phone: '010-9999-8888' })).status, 303);
  const rereadFamily = db.prepare('SELECT * FROM family_members WHERE id=?').get(family.id);
  assert.equal(rereadFamily.relation, '배우자');
  assert.equal(decrypt(rereadFamily.phone_cipher), '010-9999-8888');

  assert.equal((await post(`/api/ops/records/consent/${consent.id}`, operator, { expectedVersion: String(consent.version), method: '대면 확인', withdrawn: 'on' })).status, 303);
  const rereadConsent = db.prepare('SELECT * FROM consents WHERE id=?').get(consent.id);
  assert.equal(rereadConsent.method, '대면 확인');
  assert.ok(rereadConsent.withdrawn_at);

  const recordsPage = await (await get('/ops/records', operator)).text();
  assert.match(recordsPage, /테스트 가구 수정/);
  assert.match(recordsPage, /느린 설명을 선호합니다/);
  assert.match(recordsPage, /위험 시 119 우선 연락/);

  const stale = await post(`/api/ops/records/household/${household.id}`, operator, { expectedVersion: String(household.version), label: '되돌리기 시도', address: '되돌리기', coordinator: '되돌리기' });
  assert.equal(stale.status, 409);
  const afterStale = db.prepare('SELECT label,coordinator,version FROM households WHERE id=?').get(household.id);
  assert.equal(afterStale.label, '테스트 가구 수정');
  assert.equal(afterStale.coordinator, '박수정');
  assert.equal(afterStale.version, household.version + 1);
});

test('operator edits manager region, hours, experience, training, active state and rates, and blocks pre-training activity (C14)', async () => {
  const operator = await login('operator@gyeotbom.demo');
  const before = db.prepare("SELECT m.*, u.display_name FROM managers m JOIN users u ON u.id=m.user_id WHERE m.id='manager-3'").get();

  const edited = await post('/api/ops/records/manager/manager-3', operator, { expectedVersion: String(before.version), displayName: '강영수 수정', region: '서울 노원', availability: '평일 저녁', experience: '지역 생활지원 6년', activityRate: '25000', travelRate: '12000', active: 'on' });
  assert.equal(edited.status, 303);
  const reread = db.prepare("SELECT m.*, u.display_name FROM managers m JOIN users u ON u.id=m.user_id WHERE m.id='manager-3'").get();
  assert.equal(reread.display_name, '강영수 수정');
  assert.equal(reread.region, '서울 노원');
  assert.equal(reread.availability, '평일 저녁');
  assert.equal(decrypt(reread.experience_cipher), '지역 생활지원 6년');
  assert.equal(reread.activity_rate, 25000);
  assert.equal(reread.travel_rate, 12000);
  assert.equal(reread.active, 1);

  const beforeTraining = db.prepare('SELECT count(*) n FROM manager_trainings WHERE manager_id=?').get('manager-3').n;
  assert.equal((await post('/api/ops/records/training/manager-3', operator, { training: '응급 대응 재교육' })).status, 303);
  const afterTraining = db.prepare('SELECT count(*) n FROM manager_trainings WHERE manager_id=?').get('manager-3').n;
  assert.equal(afterTraining, beforeTraining + 1);
  assert.match(await (await get('/ops/records', operator)).text(), new RegExp(`현재 교육 ${afterTraining}건`));

  const untrainedUser = 'untrained-mgr-user';
  const anyHash = db.prepare('SELECT password_hash FROM users LIMIT 1').get().password_hash;
  db.prepare('INSERT INTO users VALUES(?,?,?,?,?,?,?)').run(untrainedUser, 'manager', 'untrained@gyeotbom.demo', '교육전매니저', anyHash, new Date().toISOString(), 1);
  db.prepare('INSERT INTO managers VALUES(?,?,?,?,?,?,?,?,1)').run('manager-untrained', untrainedUser, '서울', '평일', encrypt('신규'), 1, 20000, 9000);

  const targetVisit = db.prepare("SELECT * FROM visits WHERE status='confirmed' LIMIT 1").get();
  const beforeState = db.prepare('SELECT status,version FROM visits WHERE id=?').get(targetVisit.id);
  const blocked = await post(`/api/ops/visits/${targetVisit.id}/assign`, operator, { managerId: 'manager-untrained', expectedVersion: String(targetVisit.version) });
  assert.equal(blocked.status, 409);
  assert.match(await blocked.text(), /교육을 마친 활동 가능 매니저만 배정할 수 있습니다/);
  assert.deepEqual(db.prepare('SELECT status,version FROM visits WHERE id=?').get(targetVisit.id), beforeState);
  assert.equal(db.prepare('SELECT count(*) n FROM assignments WHERE visit_id=?').get(targetVisit.id).n, 0);
});

test('a request converts to a visit, is manually assigned, rescheduled and cancelled, while overlapping schedules and post-start reassignment are blocked (C15)', async () => {
  const operator = await login('operator@gyeotbom.demo');
  const manager = await login('manager1@gyeotbom.demo');
  const marker = `ops-test-request-${Math.floor(Math.random() * 1e9)}`;

  const applied = await fetch(base + '/apply/complete', { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ target: '아버지', help: '병원동행', region: '서울', schedule: marker, notes: '특이사항 없음', contact: '010-0000-1111' }) });
  assert.equal(applied.status, 200);
  const request = db.prepare('SELECT * FROM service_requests WHERE schedule=?').get(marker);
  assert.ok(request);
  assert.equal(request.status, 'submitted');

  assert.equal((await post('/api/ops/records/visit', operator, { requestId: request.id, householdId: 'hh-1', service: '병원동행', start: '2027-02-01T09:00', minutes: '120' })).status, 303);
  const reloadedRequest = db.prepare('SELECT * FROM service_requests WHERE id=?').get(request.id);
  assert.equal(reloadedRequest.status, 'converted');
  const visit = db.prepare('SELECT * FROM visits WHERE id=?').get(reloadedRequest.converted_visit_id);
  assert.equal(visit.status, 'confirmed');

  assert.equal((await post(`/api/ops/visits/${visit.id}/assign`, operator, { managerId: 'manager-1', expectedVersion: String(visit.version) })).status, 303);
  const assigned = db.prepare('SELECT * FROM visits WHERE id=?').get(visit.id);
  assert.equal(assigned.status, 'assigned');
  assert.equal(db.prepare('SELECT manager_id FROM assignments WHERE visit_id=?').get(visit.id).manager_id, 'manager-1');

  assert.equal((await post(`/api/ops/visits/${visit.id}/reschedule`, operator, { expectedVersion: String(assigned.version), start: '2027-02-01T10:00', minutes: '90' })).status, 303);
  const afterReschedule = db.prepare('SELECT * FROM visits WHERE id=?').get(visit.id);
  assert.notEqual(afterReschedule.scheduled_start, assigned.scheduled_start);
  assert.equal(afterReschedule.version, assigned.version + 1);

  assert.equal((await post('/api/ops/records/visit', operator, { householdId: 'hh-1', service: '안심방문', start: '2027-02-01T10:30', minutes: '60' })).status, 303);
  const overlapVisit = db.prepare("SELECT * FROM visits WHERE household_id='hh-1' AND service='안심방문' ORDER BY rowid DESC LIMIT 1").get();
  const overlapBlocked = await post(`/api/ops/visits/${overlapVisit.id}/assign`, operator, { managerId: 'manager-1', expectedVersion: String(overlapVisit.version) });
  assert.equal(overlapBlocked.status, 409);
  assert.match(await overlapBlocked.text(), /겹치는 활성 일정/);
  assert.equal(db.prepare('SELECT count(*) n FROM assignments WHERE visit_id=?').get(overlapVisit.id).n, 0);
  assert.equal(db.prepare('SELECT status FROM visits WHERE id=?').get(overlapVisit.id).status, 'confirmed');

  assert.equal((await post(`/api/ops/visits/${visit.id}/cancel`, operator, { expectedVersion: String(afterReschedule.version) })).status, 303);
  assert.equal(db.prepare('SELECT status FROM visits WHERE id=?').get(visit.id).status, 'cancelled');

  assert.equal((await post(`/api/ops/visits/${overlapVisit.id}/assign`, operator, { managerId: 'manager-1', expectedVersion: String(overlapVisit.version) })).status, 303);
  assert.equal((await post(`/api/manager/visits/${overlapVisit.id}/start`, manager)).status, 303);
  const inProgress = db.prepare('SELECT * FROM visits WHERE id=?').get(overlapVisit.id);
  assert.equal(inProgress.status, 'in_progress');

  const reassignBlocked = await post(`/api/ops/visits/${overlapVisit.id}/assign`, operator, { managerId: 'manager-2', expectedVersion: String(inProgress.version) });
  assert.equal(reassignBlocked.status, 409);
  assert.equal(db.prepare('SELECT manager_id FROM assignments WHERE visit_id=?').get(overlapVisit.id).manager_id, 'manager-1');

  const cancelAfterStartBlocked = await post(`/api/ops/visits/${overlapVisit.id}/cancel`, operator, { expectedVersion: String(inProgress.version) });
  assert.equal(cancelAfterStartBlocked.status, 409);
  assert.equal(db.prepare('SELECT status FROM visits WHERE id=?').get(overlapVisit.id).status, 'in_progress', '시작 뒤 취소 시도도 상태를 바꾸지 않고 거부되어야 한다');
});

test('a change request keeps the visit status and reopens only the report, publishing to family only after approval (C16)', async () => {
  const operator = await login('operator@gyeotbom.demo');
  const manager = await login('manager2@gyeotbom.demo');
  const family = await login('family2@gyeotbom.demo');
  db.prepare('INSERT OR REPLACE INTO visit_attention VALUES(?,?)').run('v-10', new Date().toISOString());

  assert.equal(db.prepare('SELECT status FROM visit_reports WHERE id=?').get('r-10').status, 'submitted');
  assert.equal(db.prepare('SELECT status FROM visits WHERE id=?').get('v-10').status, 'report_submitted');

  assert.equal((await post('/api/ops/reports/r-10/review', operator, { decision: 'changes_requested' })).status, 303);
  assert.equal(db.prepare('SELECT status FROM visit_reports WHERE id=?').get('r-10').status, 'changes_requested');
  assert.equal(db.prepare('SELECT status FROM visits WHERE id=?').get('v-10').status, 'report_submitted', '수정 요청은 방문 상태를 바꾸지 않아야 한다');
  assert.equal((await fetch(base + '/family/reports/r-10', { headers: { cookie: family.cookie } })).status, 404);

  assert.equal((await post('/api/manager/visits/v-10/draft', manager, { notes: '병원 준비물을 함께 확인했습니다', message: '다음 방문에는 복지관도 함께 가겠습니다', follow: 'on' })).status, 303);
  assert.equal((await post('/api/manager/visits/v-10/submit', manager, { notes: '병원 준비물을 함께 확인했습니다', message: '다음 방문에는 복지관도 함께 가겠습니다', follow: 'on' })).status, 303);
  assert.equal(db.prepare('SELECT status FROM visit_reports WHERE id=?').get('r-10').status, 'submitted');
  assert.equal(db.prepare('SELECT status FROM visits WHERE id=?').get('v-10').status, 'report_submitted', '보고서 재작성만으로 방문 여정이 다시 시작되지 않아야 한다');

  assert.equal((await post('/api/ops/reports/r-10/review', operator, { decision: 'approved' })).status, 303);
  const approvedReport = db.prepare('SELECT * FROM visit_reports WHERE id=?').get('r-10');
  assert.equal(approvedReport.status, 'approved');
  assert.ok(approvedReport.published_at);
  assert.equal(db.prepare('SELECT status FROM visits WHERE id=?').get('v-10').status, 'completed');

  const familyPage = await fetch(base + '/family/reports/r-10', { headers: { cookie: family.cookie } });
  assert.equal(familyPage.status, 200);
  assert.match(await familyPage.text(), /병원 준비물을 함께 확인했습니다/);
});

test('completion is refused while an incident is open, internal memo and family-shared wording stay separated, and the visit returns only after resolution (C17)', async () => {
  const operator = await login('operator@gyeotbom.demo');
  const visitId = 'v-ops17', reportId = 'r-ops17', incidentId = 'i-ops17';

  db.prepare('INSERT INTO visits VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(visitId, 'hh-1', 'cr-1', '안심방문', '2027-03-01T09:00:00.000Z', '2027-03-01T10:00:00.000Z', 'report_submitted', 'report_submitted', null, '2027-03-01T09:00:00.000Z', '2027-03-01T09:50:00.000Z', 50, 10, 0, 1);
  db.prepare('INSERT INTO assignments VALUES(?,?,?,?,?,?)').run('as-ops17', visitId, 'manager-1', 22000, 10000, new Date().toISOString());
  db.prepare('INSERT INTO visit_reports VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(reportId, visitId, 'submitted', encrypt('산책과 안부를 확인했습니다.'), encrypt('다음 방문을 기대하고 계십니다.'), 0, new Date().toISOString(), null, null, null, null);
  db.prepare('INSERT INTO incidents VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(incidentId, visitId, 'high', 'open', '현장 확인 필요', encrypt('설명: 어르신 상태가 평소와 달라 확인이 필요합니다'), encrypt('내부 조사 메모: 특정 민감 세부사항, 가족에게는 공개하지 않음'), encrypt('안전을 확인하고 있으며 곧 다시 연락드리겠습니다'), 'op-1', null, null);

  const beforeVisit = db.prepare('SELECT status FROM visits WHERE id=?').get(visitId);
  const beforeReport = db.prepare('SELECT status FROM visit_reports WHERE id=?').get(reportId);

  const blocked = await post(`/api/ops/reports/${reportId}/review`, operator, { decision: 'approved' });
  assert.equal(blocked.status, 409);
  assert.match(await blocked.text(), /열린 안전 확인이 있거나/);
  assert.deepEqual(db.prepare('SELECT status FROM visits WHERE id=?').get(visitId), beforeVisit);
  assert.deepEqual(db.prepare('SELECT status FROM visit_reports WHERE id=?').get(reportId), beforeReport);

  const incidentsPage = await (await get('/ops/incidents?status=open', operator)).text();
  const familyIdx = incidentsPage.indexOf('안전을 확인하고 있으며 곧 다시 연락드리겠습니다');
  assert.ok(familyIdx > -1, '보호자 공유 문구가 노출되어야 한다');
  const summaryIdx = incidentsPage.indexOf('운영자 내부 메모', familyIdx);
  assert.ok(summaryIdx > familyIdx, '보호자 공유 문구 다음에 내부 메모 표시가 있어야 한다');
  const internalIdx = incidentsPage.indexOf('내부 조사 메모', summaryIdx);
  const articleEnd = incidentsPage.indexOf('</article>', summaryIdx);
  assert.ok(internalIdx > summaryIdx && internalIdx < articleEnd, '내부 메모 내용은 운영자 내부 메모 표시 뒤, 같은 사고 카드 안에서만 노출되어야 한다');

  assert.equal((await post(`/api/ops/incidents/${incidentId}/resolve`, operator, { resolution: '현장 확인 후 특별한 조치 없이 종료' })).status, 303);
  assert.equal(db.prepare('SELECT status FROM incidents WHERE id=?').get(incidentId).status, 'resolved');
  const afterResolve = db.prepare('SELECT status,held_from_status FROM visits WHERE id=?').get(visitId);
  assert.equal(afterResolve.status, 'report_submitted');
  assert.equal(afterResolve.held_from_status, null);

  assert.equal((await post(`/api/ops/reports/${reportId}/review`, operator, { decision: 'approved' })).status, 303);
  assert.equal(db.prepare('SELECT status FROM visits WHERE id=?').get(visitId).status, 'completed');
  assert.equal(db.prepare('SELECT status FROM visit_reports WHERE id=?').get(reportId).status, 'approved');
});
