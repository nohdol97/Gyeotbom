// @ts-nocheck
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.CAREOS_DB_PATH = join(mkdtempSync(join(tmpdir(), 'careos-http-')), 'journey.sqlite');
const { server, db } = await import('../src/server.js');
const listening = new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
await listening; const port = server.address().port; const base = `http://127.0.0.1:${port}`;
async function login(email) { const response = await fetch(base + '/login', { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ email, password: 'demo-careos-2026' }) }); assert.equal(response.status, 303); const user=db.prepare('SELECT id FROM users WHERE email=?').get(email); const session=db.prepare('SELECT csrf_token FROM sessions WHERE user_id=? ORDER BY rowid DESC LIMIT 1').get(user.id); return { cookie: response.headers.get('set-cookie').split(';')[0], csrf: session.csrf_token }; }
async function post(path, auth, data = {}) { const response = await fetch(base + path, { method: 'POST', redirect: 'manual', headers: { cookie: auth.cookie, origin: base, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ ...data, csrf: auth.csrf }) }); assert.notEqual(response.status, 500, `${path} must not return 500`); return response; }
after(() => server.close());

test('landing shows managed-service differentiation, both CTAs, three price hypotheses and the household limit, with no marketplace or instant-match copy (C1)', async () => {
  const response = await fetch(base + '/');
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /5가구/);
  assert.match(html, /공개 매칭이 아닙니다/);
  assert.match(html, /5가구 실증 상담 신청/);
  assert.match(html, /곁봄 매니저 지원/);
  assert.match(html, /129,000원/);
  assert.match(html, /329,000원/);
  assert.match(html, /99,000원/);
  assert.doesNotMatch(html, /마켓플레이스/);
  assert.doesNotMatch(html, /즉시 매칭/);
  assert.doesNotMatch(html, /가격 비교/);
});

test('staged application preserves answers across steps and back navigation, and a validation error keeps input while reporting request-received with an unconfirmed service and contact window (C2)', async () => {
  const target = '아버지', help = '병원 동행';
  const step1 = await fetch(base + '/apply?step=1');
  assert.equal(step1.status, 200);
  assert.match(await step1.text(), /1 \/ 6/);

  const step3 = await fetch(`${base}/apply?step=3&target=${encodeURIComponent(target)}&help=${encodeURIComponent(help)}`);
  assert.equal(step3.status, 200);
  const step3Html = await step3.text();
  assert.match(step3Html, /3 \/ 6/);
  assert.match(step3Html, new RegExp(`<input type="hidden" name="target" value="${target}">`));
  assert.match(step3Html, new RegExp(`<input type="hidden" name="help" value="${help}">`));
  assert.ok(step3Html.includes(`href="/apply?step=2&target=${encodeURIComponent(target)}&help=${encodeURIComponent(help)}&region=&schedule=&notes=&contact="`), '이전 이동에도 앞선 응답이 쿼리에 보존되어야 한다');

  const incomplete = await fetch(base + '/apply/complete', { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ target: '어머니', region: '서울 강북구', schedule: '주 1회', notes: '천천히 설명해 주세요', contact: '010-1234-5678' }) });
  assert.equal(incomplete.status, 400);
  const incompleteHtml = await incomplete.text();
  assert.match(incompleteHtml, /입력을 확인해 주세요/);
  assert.match(incompleteHtml, /그대로 두었습니다/);
  const [, backQuery] = incompleteHtml.match(/href="\/apply\?step=1&([^"]+)"/);
  const preserved = new URLSearchParams(backQuery);
  assert.equal(preserved.get('target'), '어머니', '유효성 오류 뒤에도 이미 입력한 값이 보존되어야 한다');
  assert.equal(preserved.get('region'), '서울 강북구');

  const complete = await fetch(base + '/apply/complete', { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ target: '어머니', help: '병원 동행', region: '서울 강북구', schedule: '주 1회 화요일 오전', notes: '천천히 설명해 주세요', contact: '010-1234-5678' }) });
  assert.equal(complete.status, 200);
  const completeHtml = await complete.text();
  assert.match(completeHtml, /상담 요청을 받았습니다/);
  assert.match(completeHtml, /아직 서비스가 확정된 것은 아닙니다/);
  assert.match(completeHtml, /영업일 기준 1일 이내/);
});

test('manager application preserves input on error, warns activity is unconfirmed before review, and surfaces in the ops list with a pre-training notice (C3)', async () => {
  const incomplete = await fetch(base + '/managers/apply', { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ region: '서울 강북구', availability: '평일 오전', experience: '요양보호사 3년' }) });
  assert.equal(incomplete.status, 400);
  const incompleteHtml = await incomplete.text();
  assert.match(incompleteHtml, /모든 항목을 작성해 주세요/);
  assert.match(incompleteHtml, /value="서울 강북구"/);
  assert.match(incompleteHtml, /요양보호사 3년/);

  const applied = await fetch(base + '/managers/apply', { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ region: '서울 강북구', availability: '평일 오전', experience: '요양보호사 3년', motivation: '지역에 도움이 되고 싶습니다', contact: '010-9999-8888' }) });
  assert.equal(applied.status, 200);
  const appliedHtml = await applied.text();
  assert.match(appliedHtml, /지원서를 받았습니다/);
  assert.match(appliedHtml, /확인·면담·교육 후 활동 여부를 안내합니다/);

  const operator = await login('operator@gyeotbom.demo');
  const records = await fetch(base + '/ops/records', { headers: { cookie: operator.cookie } });
  assert.equal(records.status, 200);
  const recordsHtml = await records.text();
  assert.match(recordsHtml, /매니저 지원 처리/);
  assert.match(recordsHtml, /서울 강북구 · 평일 오전 · 요양보호사 3년/);
  assert.match(recordsHtml, /면담 진행/);
});

test('no marketplace, auto-matching, payment, live-location, chat, medical-judgement, robot or institutional-SaaS surface exists anywhere in the app (C41)', async () => {
  const forbiddenRoutes = ['/marketplace', '/match', '/matching', '/payment', '/payments', '/checkout', '/billing', '/chat', '/messages', '/video-call', '/videocall', '/location/live', '/live-location', '/gps', '/robot', '/wearable', '/saas', '/institutions'];
  for (const path of forbiddenRoutes) {
    const response = await fetch(base + path);
    assert.equal(response.status, 404, `${path} must not resolve to a real route`);
  }

  const forbiddenTerms = [/마켓플레이스/, /즉시\s*매칭/, /가격\s*비교/, /결제하기/, /정산\s*내역/, /실시간\s*위치/, /위치\s*추적/, /채팅/, /영상통화/, /\bchat\b/i, /\brobot\b/i, /\bmarketplace\b/i, /\bpayment\b/i, /로봇/, /웨어러블/, /기관용\s*SaaS/i];
  const operator = await login('operator@gyeotbom.demo');
  const family = await login('family1@gyeotbom.demo');
  const manager = await login('manager1@gyeotbom.demo');
  const surfaces = {
    landing: await (await fetch(base + '/')).text(),
    apply: await (await fetch(base + '/apply?step=1')).text(),
    managerApply: await (await fetch(base + '/managers/apply')).text(),
    opsHome: await (await fetch(base + '/ops', { headers: { cookie: operator.cookie } })).text(),
    opsRecords: await (await fetch(base + '/ops/records', { headers: { cookie: operator.cookie } })).text(),
    opsMetrics: await (await fetch(base + '/ops/metrics', { headers: { cookie: operator.cookie } })).text(),
    familyHome: await (await fetch(base + '/family', { headers: { cookie: family.cookie } })).text(),
    managerToday: await (await fetch(base + '/manager/today', { headers: { cookie: manager.cookie } })).text(),
  };
  for (const [name, html] of Object.entries(surfaces)) {
    for (const term of forbiddenTerms) {
      assert.doesNotMatch(html, term, `${name} must not contain forbidden surface marker ${term}`);
    }
  }
});

test('family home shows the next visit, assigned manager, recent activity with follow-up, and separates the coordinator from the emergency contact (C4)', async () => {
  const family = await login('family1@gyeotbom.demo');
  const home = await fetch(base + '/family', { headers: { cookie: family.cookie } });
  assert.equal(home.status, 200);
  const html = await home.text();
  assert.match(html, /다음 방문/);
  assert.match(html, /윤정희/);
  assert.match(html, /담당 코디네이터 최은지/);
  assert.match(html, /119에 먼저 연락하세요/);
  assert.match(html, /최근 활동/);
  assert.match(html, /동네 산책과 다음 주 생활 일정을 확인했습니다/);
  assert.match(html, /다음 방문에도 산책을 이어가기로 했습니다/);
  assert.doesNotMatch(html, /단가/);
});

test('family can only edit a pre-start request and sees only a limited manager profile (C5)', async () => {
  const family = await login('family1@gyeotbom.demo');
  const preStart = await fetch(base + '/family/visits/v-1', { headers: { cookie: family.cookie } });
  assert.equal(preStart.status, 200);
  const preStartHtml = await preStart.text();
  assert.doesNotMatch(preStartHtml, /<button disabled/);
  const [, preStartVersion] = preStartHtml.match(/name="expectedVersion" value="(\d+)"/);
  const saved = await post('/api/family/visits/v-1/request', family, { expectedVersion: preStartVersion, request: '현관 초인종을 조용히 눌러 주세요' });
  assert.equal(saved.status, 303);
  const updated = await fetch(base + '/family/visits/v-1', { headers: { cookie: family.cookie } });
  assert.match(await updated.text(), /현관 초인종을 조용히 눌러 주세요/);

  const afterStart = await fetch(base + '/family/visits/v-9', { headers: { cookie: family.cookie } });
  assert.equal(afterStart.status, 200);
  const afterStartHtml = await afterStart.text();
  assert.match(afterStartHtml, /<button disabled/);
  const [, afterStartVersion] = afterStartHtml.match(/name="expectedVersion" value="(\d+)"/);
  const blocked = await post('/api/family/visits/v-9/request', family, { expectedVersion: afterStartVersion, request: '완료 후 수정 시도' });
  assert.equal(blocked.status, 403);
  assert.match(await blocked.text(), /시작 전 일정에서만/);

  assert.doesNotMatch(afterStartHtml, /22,000/);
  assert.doesNotMatch(afterStartHtml, /단가/);
});

test('published report shows performed activities, actual times, handover, follow-up and operator confirmation, and rejects a second satisfaction submission (C6)', async () => {
  const family = await login('family3@gyeotbom.demo');
  const report = await fetch(base + '/family/reports/r-3', { headers: { cookie: family.cookie } });
  assert.equal(report.status, 200);
  const html = await report.text();
  assert.match(html, /확인 완료/);
  assert.match(html, /예정:/);
  assert.match(html, /실제:/);
  assert.match(html, /안부와 생활 일정 확인/);
  assert.match(html, /산책 또는 생활동행/);
  assert.match(html, /시장에 함께 들러 필요한 생활용품을 확인했습니다/);
  assert.match(html, /다음 주에도 같은 시간 방문을 희망하셨습니다/);
  assert.match(html, /후속 확인<\/strong> 필요/);

  const beforeDuplicate = db.prepare('SELECT score, intent FROM satisfaction_responses WHERE report_id=?').get('r-3');
  const duplicate = await post('/api/family/reports/r-3/satisfaction', family, { score: '4', intent: '있음', comment: '중복 제출' });
  assert.equal(duplicate.status, 409);
  assert.match(await duplicate.text(), /이미 만족도를 보냈습니다/);
  assert.equal(db.prepare('SELECT count(*) n FROM satisfaction_responses WHERE report_id=?').get('r-3').n, 1, '중복 제출은 응답 건수를 늘리지 않는다');
  assert.deepEqual(db.prepare('SELECT score, intent FROM satisfaction_responses WHERE report_id=?').get('r-3'), beforeDuplicate, '중복 제출 거부 뒤에도 기존 점수는 바뀌지 않는다');
});

test('manager today is 200 and completion to publication and satisfaction has no 500', async (t) => {
  const manager = await login('manager1@gyeotbom.demo'); const today = await fetch(base + '/manager/today', { headers: { cookie: manager.cookie } }); assert.equal(today.status, 200); assert.match(await today.text(), /방문 시작/);
  assert.equal((await post('/api/manager/visits/v-1/start', manager)).status, 303);
  const blockedDraft=await post('/api/manager/visits/v-1/draft',manager,{notes:'먼저 쓰면 안 됨'});assert.equal(blockedDraft.status,409);assert.match(await blockedDraft.text(),/주의사항을 먼저/);
  assert.equal((await post('/api/manager/visits/v-1/attention',manager,{attention:'on'})).status,303);
  await post('/api/manager/visits/v-1/draft', manager, { notes: '산책 동행', message: '다음에도 같은 시간', follow: 'on' });
  await post('/api/manager/visits/v-1/submit', manager, { notes: '산책 동행', message: '다음에도 같은 시간', follow: 'on' });
  assert.equal((await post('/api/manager/visits/v-1/finish', manager, { travel: '12' })).status, 303);
  const operator = await login('operator@gyeotbom.demo'); const report = db.prepare('SELECT id FROM visit_reports WHERE visit_id=?').get('v-1'); assert.equal((await post(`/api/ops/reports/${report.id}/review`, operator, { decision: 'approved' })).status, 303);
  const family = await login('family1@gyeotbom.demo'); const page = await fetch(base + `/family/reports/${report.id}`, { headers: { cookie: family.cookie } }); assert.equal(page.status, 200); assert.match(await page.text(), /산책 동행/);
  assert.equal((await post(`/api/family/reports/${report.id}/satisfaction`, family, { score: '5', intent: '있음', comment: '감사합니다' })).status, 303);
  assert.equal(db.prepare('SELECT status FROM visits WHERE id=?').get('v-1').status, 'completed'); assert.ok(db.prepare('SELECT published_at FROM visit_reports WHERE id=?').get(report.id).published_at); assert.equal(db.prepare('SELECT count(*) n FROM satisfaction_responses WHERE report_id=?').get(report.id).n, 1);
  for(const action of ['visit_started','attention_acknowledged','report_draft_saved','report_resubmitted','visit_finished','report_published'])assert.equal(db.prepare('SELECT count(*) n FROM audit_events WHERE action=?').get(action).n,1,action);
  const family2=await login('family2@gyeotbom.demo'); const noCsrf=await fetch(base+'/api/family/visits/v-2/request',{method:'POST',redirect:'manual',headers:{cookie:family2.cookie,origin:base,'content-type':'application/x-www-form-urlencoded'},body:'request=변경'});assert.equal(noCsrf.status,403);
  const evil=await fetch(base+'/api/family/visits/v-2/request',{method:'POST',redirect:'manual',headers:{cookie:family2.cookie,origin:'https://evil.invalid','content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({request:'변경',csrf:family2.csrf})});assert.equal(evil.status,403);
  assert.equal((await post('/logout',manager)).status,303);assert.equal((await fetch(base+'/manager/today',{headers:{cookie:manager.cookie}})).status,403);
  process.env.CAREOS_TEST_NOW='1000000';let limited;for(let n=0;n<5;n++)limited=await fetch(base+'/login',{method:'POST',redirect:'manual',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({email:'operator@gyeotbom.demo',password:'wrong'})});assert.equal(limited.status,429);const correctWhileBlocked=await fetch(base+'/login',{method:'POST',redirect:'manual',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({email:'operator@gyeotbom.demo',password:'demo-careos-2026'})});assert.equal(correctWhileBlocked.status,429);process.env.CAREOS_TEST_NOW='1060001';const afterWindow=await fetch(base+'/login',{method:'POST',redirect:'manual',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({email:'operator@gyeotbom.demo',password:'demo-careos-2026'})});assert.equal(afterWindow.status,303);delete process.env.CAREOS_TEST_NOW;
  const oversized=await fetch(base+'/managers/apply',{method:'POST',redirect:'manual',headers:{'content-type':'application/x-www-form-urlencoded'},body:'motivation='+encodeURIComponent('가'.repeat(70000))});assert.equal(oversized.status,413);

  db.prepare('INSERT INTO visits VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run('v-overlap-target','hh-1','cr-1','안심방문','2026-09-01T00:00:00.000Z','2026-09-01T01:00:00.000Z','assigned',null,null,null,null,0,0,0,1);
  db.prepare('INSERT INTO visits VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run('v-overlap-other','hh-1','cr-1','안심방문','2026-09-01T02:00:00.000Z','2026-09-01T03:00:00.000Z','assigned',null,null,null,null,0,0,0,1);
  db.prepare('INSERT INTO assignments VALUES(?,?,?,?,?,?)').run('as-overlap-target','v-overlap-target','manager-1',22000,10000,'2026-08-20T00:00:00.000Z');
  db.prepare('INSERT INTO assignments VALUES(?,?,?,?,?,?)').run('as-overlap-other','v-overlap-other','manager-1',22000,10000,'2026-08-20T00:00:00.000Z');
  const beforeReschedule=db.prepare('SELECT scheduled_start,scheduled_end,version FROM visits WHERE id=?').get('v-overlap-target');
  const overlap=await post('/api/ops/visits/v-overlap-target/reschedule',operator,{expectedVersion:String(beforeReschedule.version),start:'2026-09-01T11:30',minutes:'60'});
  assert.equal(overlap.status,409);
  assert.deepEqual(db.prepare('SELECT scheduled_start,scheduled_end,version FROM visits WHERE id=?').get('v-overlap-target'),beforeReschedule,'충돌한 일정 변경은 어떤 값도 바꾸지 않는다');

  const managerBefore=db.prepare("SELECT m.version,u.display_name FROM managers m JOIN users u ON u.id=m.user_id WHERE m.id='manager-1'").get();
  const staleManager=await post('/api/ops/records/manager/manager-1',operator,{expectedVersion:String(managerBefore.version-1),displayName:'부분 변경 금지',region:'서울',availability:'오전',experience:'민감 경력',active:'on',activityRate:'22000',travelRate:'10000'});
  assert.equal(staleManager.status,409);
  assert.deepEqual(db.prepare("SELECT m.version,u.display_name FROM managers m JOIN users u ON u.id=m.user_id WHERE m.id='manager-1'").get(),managerBefore,'오래된 수정은 사용자 이름도 부분 갱신하지 않는다');

  const approvedPeriod=await fetch(base+'/ops/reports?filter=approved&from=2026-08-19&to=2026-08-19',{headers:{cookie:operator.cookie}});const approvedHtml=await approvedPeriod.text();assert.match(approvedHtml,/이영호/);assert.doesNotMatch(approvedHtml,/김정숙/);assert.match(approvedHtml,/만족도 5점/);
  const incidentPeriod=await fetch(base+'/ops/incidents?from=2026-08-19&to=2026-08-19',{headers:{cookie:operator.cookie}});assert.doesNotMatch(await incidentPeriod.text(),/최명자/);
  const metricPeriod=await fetch(base+'/ops/metrics?from=2026-08-19&to=2026-08-19',{headers:{cookie:operator.cookie}});const metricHtml=await metricPeriod.text();assert.match(metricHtml,/\/ops\/reports\?filter=approved&amp;from=2026-08-19&amp;to=2026-08-19/);assert.match(metricHtml,/\/api\/ops\/exports\/satisfaction.csv\?from=2026-08-19&amp;to=2026-08-19/);
  const visitsCsv=await fetch(base+'/api/ops/exports/visits.csv?from=2026-08-19&to=2026-08-19',{headers:{cookie:operator.cookie}});const visitsCsvText=await visitsCsv.text();assert.match(visitsCsvText,/v-3/);assert.doesNotMatch(visitsCsvText,/v-9/);
  const satisfactionCsv=await fetch(base+'/api/ops/exports/satisfaction.csv?from=2026-08-19&to=2026-08-19',{headers:{cookie:operator.cookie}});assert.match(await satisfactionCsv.text(),/r-3/);

  const familyEmail='new-family@example.test',managerEmail='new-manager@example.test';
  assert.equal((await post('/api/ops/records/household',operator,{label:'새 가구',recipient:'새 어르신',address:'서울시 테스트구',familyEmail,familyPhone:'010-1111-2222',consentMethod:'서면'})).status,303);
  assert.equal((await post('/api/ops/records/manager',operator,{displayName:'새 매니저',email:managerEmail,region:'서울',availability:'오전',experience:'돌봄 경력 비공개 문구',activityRate:'22000',travelRate:'10000',trained:'on'})).status,303);
  for(const email of [familyEmail,managerEmail]){const disabled=await fetch(base+'/login',{method:'POST',redirect:'manual',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({email,password:'temporary-change-me'})});assert.equal(disabled.status,401,'초대 전 계정은 예측 가능한 암호로 로그인할 수 없다');}
  const newAccounts=db.prepare('SELECT email,login_enabled,password_hash FROM users WHERE email IN (?,?) ORDER BY email').all(familyEmail,managerEmail);assert.equal(newAccounts.length,2);assert.ok(newAccounts.every(u=>u.login_enabled===0));assert.notEqual(newAccounts[0].password_hash,newAccounts[1].password_hash);
  const rawManagers=db.prepare("SELECT experience_cipher FROM managers WHERE id=(SELECT id FROM managers WHERE user_id=(SELECT id FROM users WHERE email=?))").get(managerEmail);assert.ok(rawManagers.experience_cipher);assert.doesNotMatch(rawManagers.experience_cipher,/돌봄 경력 비공개 문구/);
  const records=await fetch(base+'/ops/records',{headers:{cookie:operator.cookie}});assert.match(await records.text(),/돌봄 경력 비공개 문구/);
});
