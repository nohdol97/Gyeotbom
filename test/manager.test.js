// @ts-nocheck
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.CAREOS_DB_PATH = join(mkdtempSync(join(tmpdir(), 'careos-manager-')), 'manager.sqlite');
const { server, db } = await import('../src/server.js');
const listening = new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
await listening; const port = server.address().port; const base = `http://127.0.0.1:${port}`;
async function login(email) { const response = await fetch(base + '/login', { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ email, password: 'demo-careos-2026' }) }); assert.equal(response.status, 303); const user = db.prepare('SELECT id FROM users WHERE email=?').get(email); const session = db.prepare('SELECT csrf_token FROM sessions WHERE user_id=? ORDER BY rowid DESC LIMIT 1').get(user.id); return { cookie: response.headers.get('set-cookie').split(';')[0], csrf: session.csrf_token }; }
async function post(path, auth, data = {}) { const response = await fetch(base + path, { method: 'POST', redirect: 'manual', headers: { cookie: auth.cookie, origin: base, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ ...data, csrf: auth.csrf }) }); assert.notEqual(response.status, 500, `${path} must not return 500`); return response; }
async function get(path, auth) { return fetch(base + path, { headers: { cookie: auth.cookie } }); }
after(() => server.close());

test('manager today exposes exactly four mobile menus and the next-visit → address → contact → attention → start order with no non-assigned information (C7)', async () => {
  const manager = await login('manager1@gyeotbom.demo');
  const response = await get('/manager/today', manager);
  assert.equal(response.status, 200);
  const html = await response.text();

  const nav = html.match(/<nav class="manager-nav"[^>]*>(.*?)<\/nav>/s)[1];
  const menuLabels = [...nav.matchAll(/<a href="([^"]+)">([^<]+)<\/a>/g)].map((m) => m[2]);
  assert.deepEqual(menuLabels, ['오늘', '일정', '완료한 방문', '도움 요청']);

  const timeIndex = html.indexOf('방문 시간');
  const addressIndex = html.indexOf('주소');
  const contactIndex = html.indexOf('운영자에게 전화하기');
  const attentionIndex = html.indexOf('방문 전 안내');
  const startIndex = html.indexOf('방문 시작');
  assert.ok(timeIndex > -1 && addressIndex > timeIndex && contactIndex > addressIndex && attentionIndex > contactIndex && startIndex > attentionIndex, '다음 방문·주소·연락·주의·시작 순서를 지켜야 한다');

  assert.match(html, /김정숙/);
  for (const otherRecipient of ['박선우', '이영호', '최명자', '정순자']) assert.doesNotMatch(html, new RegExp(otherRecipient), `배정되지 않은 ${otherRecipient} 정보는 보이면 안 된다`);
  assert.doesNotMatch(html, /단가/);
  assert.doesNotMatch(html, /22,000/);
});

test('manager start → attention re-confirmation → checklist/notes/handover → submit → finish is distinct step by step (C8)', async () => {
  const operator = await login('operator@gyeotbom.demo');
  const manager = await login('manager1@gyeotbom.demo');

  const assign = await post('/api/ops/visits/v-2/assign', operator, { managerId: 'manager-1', expectedVersion: '1' });
  assert.equal(assign.status, 303);
  assert.equal(db.prepare('SELECT status FROM visits WHERE id=?').get('v-2').status, 'assigned');

  const preStart = await get('/manager/today', manager);
  assert.match(await preStart.text(), /방문 시작/);

  const blockedBeforeStart = await post('/api/manager/visits/v-2/draft', manager, { notes: '시작 전 저장 시도' });
  assert.equal(blockedBeforeStart.status, 409);
  assert.match(await blockedBeforeStart.text(), /배정된 곁봄 매니저만 방문을 시작할 수 있습니다|방문 진행 중이거나/);

  assert.equal((await post('/api/manager/visits/v-2/start', manager)).status, 303);
  assert.equal(db.prepare('SELECT status,actual_start FROM visits WHERE id=?').get('v-2').status, 'in_progress');

  const attentionPage = await get('/manager/visits/v-2/work', manager);
  const attentionHtml = await attentionPage.text();
  assert.match(attentionHtml, /방문을 시작했습니다/);
  assert.match(attentionHtml, /주의사항과 허용·금지 업무를 다시 확인했습니다/);
  assert.doesNotMatch(attentionHtml, /수행한 활동/, '주의사항을 재확인하기 전에는 체크리스트가 보이면 안 된다');

  const blockedDraft = await post('/api/manager/visits/v-2/draft', manager, { notes: '주의사항 확인 전 저장' });
  assert.equal(blockedDraft.status, 409);
  assert.match(await blockedDraft.text(), /주의사항을 먼저 다시 확인해 주세요/);

  assert.equal((await post('/api/manager/visits/v-2/attention', manager, { attention: 'on' })).status, 303);
  assert.ok(db.prepare('SELECT 1 v FROM visit_attention WHERE visit_id=?').get('v-2'), '주의사항 재확인이 기록되어야 한다');

  const draftPage = await get('/manager/visits/v-2/work', manager);
  const draftHtml = await draftPage.text();
  assert.match(draftHtml, /수행한 활동/);
  assert.doesNotMatch(draftHtml, /방문을 시작했습니다/, '재확인 뒤에는 주의사항 화면으로 되돌아가면 안 된다');

  await post('/api/manager/visits/v-2/draft', manager, { 'check_ct-4': 'on', notes: '이동 중 특이사항 없음', message: '병원 접수까지 함께했습니다', follow: 'on' });
  const savedReport = db.prepare('SELECT * FROM visit_reports WHERE visit_id=?').get('v-2');
  assert.equal(savedReport.status, 'draft');
  assert.equal(savedReport.follow_up, 1);
  assert.ok(db.prepare("SELECT 1 FROM checklist_responses WHERE visit_id='v-2' AND template_id='ct-4' AND checked=1").get());

  const confirmPage = await post('/api/manager/visits/v-2/draft?confirm=1', manager, { 'check_ct-4': 'on', notes: '이동 중 특이사항 없음', message: '병원 접수까지 함께했습니다', follow: 'on' });
  assert.equal(confirmPage.status, 303);
  const confirmView = await fetch(base + '/manager/visits/v-2/work?confirm=1', { headers: { cookie: manager.cookie } });
  const confirmHtml = await confirmView.text();
  assert.match(confirmHtml, /제출 전 내용 확인/);
  assert.match(confirmHtml, /이동 중 특이사항 없음/);
  assert.match(confirmHtml, /병원 접수까지 함께했습니다/);
  assert.doesNotMatch(confirmHtml, /name="check_ct-4"/, '확인 화면은 체크리스트 편집 폼과 구분되어야 한다');

  assert.equal((await post('/api/manager/visits/v-2/submit', manager, { 'check_ct-4': 'on', notes: '이동 중 특이사항 없음', message: '병원 접수까지 함께했습니다', follow: 'on' })).status, 303);
  assert.equal(db.prepare('SELECT status FROM visit_reports WHERE visit_id=?').get('v-2').status, 'submitted');

  const readOnly = await get('/manager/visits/v-2/work', manager);
  const readOnlyHtml = await readOnly.text();
  assert.match(readOnlyHtml, /활동 기록을 제출했습니다/);
  assert.match(readOnlyHtml, /읽기 전용/);
  assert.match(readOnlyHtml, /방문 마치기/);
  assert.doesNotMatch(readOnlyHtml, /name="check_ct-4"/, '제출 뒤에는 체크리스트를 다시 편집할 수 없어야 한다');

  const finishBlockedDraft = await post('/api/manager/visits/v-2/draft', manager, { notes: '제출 후 재작성 시도' });
  assert.equal(finishBlockedDraft.status, 409);

  assert.equal((await post('/api/manager/visits/v-2/finish', manager, { travel: '15' })).status, 303);
  const finished = db.prepare('SELECT status,travel_minutes FROM visits WHERE id=?').get('v-2');
  assert.equal(finished.status, 'report_submitted');
  assert.equal(finished.travel_minutes, 15);
});

test('checklist and report drafts restore after simulated back/reload/re-login, and no free text is written to browser storage (C9)', async () => {
  const operator = await login('operator@gyeotbom.demo');
  const create = await post('/api/ops/records/visit', operator, { householdId: 'hh-1', service: '안심방문', start: '2026-09-05T09:00', minutes: '90' });
  assert.equal(create.status, 303);
  const visit = db.prepare("SELECT id,version FROM visits WHERE household_id='hh-1' AND status='confirmed' ORDER BY rowid DESC LIMIT 1").get();

  const assign = await post(`/api/ops/visits/${visit.id}/assign`, operator, { managerId: 'manager-1', expectedVersion: String(visit.version) });
  assert.equal(assign.status, 303);

  let manager = await login('manager1@gyeotbom.demo');
  assert.equal((await post(`/api/manager/visits/${visit.id}/start`, manager)).status, 303);
  assert.equal((await post(`/api/manager/visits/${visit.id}/attention`, manager, { attention: 'on' })).status, 303);
  await post(`/api/manager/visits/${visit.id}/draft`, manager, { 'check_ct-1': 'on', notes: '생활상 특이사항 원본', message: '가족 전달 원본', follow: 'on' });

  const backNavigation = await get(`/manager/visits/${visit.id}/work`, manager);
  const backHtml = await backNavigation.text();
  assert.match(backHtml, /생활상 특이사항 원본/);
  assert.match(backHtml, /가족 전달 원본/);
  assert.match(backHtml, /checked/);

  const reload = await get(`/manager/visits/${visit.id}/work`, manager);
  const reloadHtml = await reload.text();
  assert.match(reloadHtml, /생활상 특이사항 원본/);
  assert.match(reloadHtml, /가족 전달 원본/);

  assert.equal((await post('/logout', manager)).status, 303);
  manager = await login('manager1@gyeotbom.demo');
  const afterRelogin = await get(`/manager/visits/${visit.id}/work`, manager);
  const reloginHtml = await afterRelogin.text();
  assert.match(reloginHtml, /생활상 특이사항 원본/);
  assert.match(reloginHtml, /가족 전달 원본/);
  assert.ok(db.prepare("SELECT 1 FROM checklist_responses WHERE visit_id=? AND template_id='ct-1' AND checked=1").get(visit.id), '재로그인 후에도 체크리스트 응답이 서버에 남아 있어야 한다');

  for (const html of [reloginHtml, await (await get('/manager/today', manager)).text()]) {
    assert.doesNotMatch(html, /localStorage/);
    assert.doesNotMatch(html, /sessionStorage/);
    assert.doesNotMatch(html, /indexedDB/);
  }
});

test('an in-progress help request routes 119-first guidance into incident_hold and the operator high-priority list (C10)', async () => {
  const manager = await login('manager2@gyeotbom.demo');
  const helpPage = await get('/manager/help', manager);
  const helpHtml = await helpPage.text();
  assert.equal(helpPage.status, 200);
  const dangerNoticeIndex = helpHtml.indexOf('생명·신체의 급박한 위험이면 앱보다 119와 현장 안전조치를 먼저 하세요');
  const formIndex = helpHtml.indexOf('<form method="post" action="/api/manager/visits/v-7/incidents">');
  assert.ok(dangerNoticeIndex > -1 && formIndex > dangerNoticeIndex, '119 우선 안내가 신고 폼보다 먼저 나와야 한다');

  const beforeCount = db.prepare("SELECT count(*) n FROM incidents WHERE status='open'").get().n;
  const report = await post('/api/manager/visits/v-7/incidents', manager, { type: '현장 안전 확인', description: '어르신 상태가 평소와 달라 확인이 필요합니다' });
  assert.equal(report.status, 303);

  const visit = db.prepare('SELECT status,held_from_status FROM visits WHERE id=?').get('v-7');
  assert.equal(visit.status, 'incident_hold');
  assert.equal(visit.held_from_status, 'in_progress');

  const incident = db.prepare("SELECT * FROM incidents WHERE visit_id='v-7' ORDER BY rowid DESC LIMIT 1").get();
  assert.equal(incident.priority, 'high');
  assert.equal(incident.status, 'open');
  assert.equal(db.prepare("SELECT count(*) n FROM incidents WHERE status='open'").get().n, beforeCount + 1);

  const operator = await login('operator@gyeotbom.demo');
  const opsHome = await get('/ops', operator);
  const opsHomeHtml = await opsHome.text();
  assert.match(opsHomeHtml, /박선우/);

  const opsIncidents = await get('/ops/incidents', operator);
  const opsIncidentsHtml = await opsIncidents.text();
  assert.match(opsIncidentsHtml, /긴급 확인/);
  assert.match(opsIncidentsHtml, /어르신 상태가 평소와 달라 확인이 필요합니다|담당 코디네이터가 상황을 확인하고 있습니다/);
});

test('the completed list shows only the manager\'s own service, activity minutes, travel minutes and report status (C11)', async () => {
  const manager = await login('manager1@gyeotbom.demo');
  assert.equal((await post('/api/manager/visits/v-1/start', manager)).status, 303);
  assert.equal((await post('/api/manager/visits/v-1/attention', manager, { attention: 'on' })).status, 303);
  await post('/api/manager/visits/v-1/draft', manager, { 'check_ct-1': 'on', notes: '산책 동행', message: '다음에도 같은 시간', follow: 'on' });
  assert.equal((await post('/api/manager/visits/v-1/submit', manager, { 'check_ct-1': 'on', notes: '산책 동행', message: '다음에도 같은 시간', follow: 'on' })).status, 303);
  assert.equal((await post('/api/manager/visits/v-1/finish', manager, { travel: '10' })).status, 303);

  const operator = await login('operator@gyeotbom.demo');
  const report = db.prepare('SELECT id FROM visit_reports WHERE visit_id=?').get('v-1');
  assert.equal((await post(`/api/ops/reports/${report.id}/review`, operator, { decision: 'approved' })).status, 303);
  assert.equal(db.prepare('SELECT status FROM visits WHERE id=?').get('v-1').status, 'completed');

  const completed = await get('/manager/completed', manager);
  assert.equal(completed.status, 200);
  const completedHtml = await completed.text();
  assert.match(completedHtml, /안심방문/);
  assert.match(completedHtml, /실제 활동 \d+분/);
  assert.match(completedHtml, /이동 \d+분/);
  assert.match(completedHtml, /공개 완료/);
  assert.doesNotMatch(completedHtml, /\bapproved\b/, '보고 상태는 개발자용 원문 그대로가 아닌 한국어 문구로 보여야 한다');

  assert.doesNotMatch(completedHtml, /김정숙/, '완료 목록은 어르신 이름 같은 다른 정보를 보이면 안 된다');
  assert.doesNotMatch(completedHtml, /햇살빌라/, '완료 목록은 주소를 보이면 안 된다');
  assert.doesNotMatch(completedHtml, /이영호/, '다른 매니저의 완료 방문 정보가 섞이면 안 된다');
  assert.doesNotMatch(completedHtml, /산책 동행/, '완료 목록에는 자유서술 특이사항이 노출되면 안 된다');
});

test('every manager function works with no install and the service worker caches only the public static shell (C33)', async () => {
  const swResponse = await fetch(base + '/sw.js');
  assert.equal(swResponse.status, 200);
  const swText = await swResponse.text();
  assert.match(swText, /caches\.open\('careos-shell-v1'\)\.then\(c=>c\.addAll\(\['\/'\]\)\)/);
  assert.doesNotMatch(swText, /\/manager/);
  assert.doesNotMatch(swText, /\/api\//);
  assert.doesNotMatch(swText, /\/ops/);
  assert.doesNotMatch(swText, /respondWith/, '서비스워커가 응답을 가로채 캐시를 제공하면 공개 셸 밖의 응답도 캐시될 위험이 있다');

  const manifestResponse = await fetch(base + '/manifest.webmanifest');
  const manifest = await manifestResponse.json();
  assert.equal(manifest.start_url, '/manager/today');

  const manager = await login('manager3@gyeotbom.demo');
  for (const path of ['/manager/today', '/manager/schedule', '/manager/completed', '/manager/help']) {
    const response = await get(path, manager);
    assert.equal(response.status, 200, `${path} must work over plain HTTP with no install`);
  }
});
