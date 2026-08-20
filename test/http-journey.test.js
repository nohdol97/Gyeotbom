// @ts-nocheck
import test from 'node:test';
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

test('manager today is 200 and completion to publication and satisfaction has no 500', async (t) => {
  t.after(() => server.close()); const manager = await login('manager1@gyeotbom.demo'); const today = await fetch(base + '/manager/today', { headers: { cookie: manager.cookie } }); assert.equal(today.status, 200); assert.match(await today.text(), /방문 시작/);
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
