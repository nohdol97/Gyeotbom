// @ts-nocheck
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.CAREOS_DB_PATH = join(mkdtempSync(join(tmpdir(), 'careos-incident-type-')), 'incident-type.sqlite');
const { server, db } = await import('../src/server.js');
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
after(() => server.close());

async function login(email) {
  const response = await fetch(`${base}/login`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ email, password: 'demo-careos-2026' }) });
  assert.equal(response.status, 303);
  const user = db.prepare('SELECT id FROM users WHERE email=?').get(email);
  const session = db.prepare('SELECT csrf_token FROM sessions WHERE user_id=? ORDER BY rowid DESC LIMIT 1').get(user.id);
  return { cookie: response.headers.get('set-cookie').split(';')[0], csrf: session.csrf_token };
}
const post = (path, auth, data) => fetch(base + path, { method: 'POST', redirect: 'manual', headers: { cookie: auth.cookie, origin: base, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ ...data, csrf: auth.csrf }) });
// v-7 은 시드에서 manager2 에게 배정된 in_progress 방문이다. 사고 등록은 방문을 incident_hold 로 보내므로
// 케이스마다 다시 in_progress 로 되돌려 같은 조건에서 유형만 바꿔 본다.
const resetVisit = () => db.prepare("UPDATE visits SET status='in_progress',held_from_status=NULL WHERE id='v-7'").run();
const countIncidents = () => db.prepare("SELECT count(*) n FROM incidents WHERE visit_id='v-7'").get().n;

const allowed = ['현장 안전 확인', '일정 진행 어려움', '보호자 연락 필요'];

test('사고 유형 select 는 서버 허용 목록과 같은 값만 렌더한다', async () => {
  const manager = await login('manager2@gyeotbom.demo');
  const html = await (await fetch(`${base}/manager/help`, { headers: { cookie: manager.cookie } })).text();
  const options = [...html.matchAll(/<select name="type">(.*?)<\/select>/gs)].flatMap(match => [...match[1].matchAll(/<option>(.*?)<\/option>/g)].map(o => o[1]));
  assert.deepEqual(options, allowed, '폼 옵션이 허용 목록과 다르다');
});

test('허용 목록 밖의 사고 유형은 400 이고 행을 만들지 않는다', async () => {
  const manager = await login('manager2@gyeotbom.demo');
  // CSV 로 내보내지는 평문 열이므로, 수식 주입과 개인정보가 섞인 자유 텍스트가 대표 위험 입력이다.
  const rejected = ['=HYPER' + 'LINK("http://evil.example"),보호자 김지연 010-1234-5678', '현장 안전 확인 ', '<script>alert(1)</script>', 'x'.repeat(5000), '현장확인 필요'];
  for (const type of rejected) {
    resetVisit();
    const before = countIncidents();
    const response = await post('/api/manager/visits/v-7/incidents', manager, { type, description: '상황 설명' });
    assert.equal(response.status, 400, `허용 목록 밖 유형이 통과했다: ${type.slice(0, 24)}`);
    assert.equal(countIncidents(), before, `거부된 요청이 행을 만들었다: ${type.slice(0, 24)}`);
    assert.equal(db.prepare("SELECT status FROM visits WHERE id='v-7'").get().status, 'in_progress', '거부된 요청이 방문 상태를 바꿨다');
  }
});

test('허용된 세 유형과 기본값은 그대로 저장된다', async () => {
  const manager = await login('manager2@gyeotbom.demo');
  for (const type of allowed) {
    resetVisit();
    const response = await post('/api/manager/visits/v-7/incidents', manager, { type, description: '상황 설명' });
    assert.equal(response.status, 303, `허용된 유형이 막혔다: ${type}`);
    assert.equal(db.prepare("SELECT type FROM incidents WHERE visit_id='v-7' ORDER BY rowid DESC LIMIT 1").get().type, type);
  }
  resetVisit();
  const fallback = await post('/api/manager/visits/v-7/incidents', manager, { description: '유형 미지정' });
  assert.equal(fallback.status, 303);
  assert.equal(db.prepare("SELECT type FROM incidents WHERE visit_id='v-7' ORDER BY rowid DESC LIMIT 1").get().type, '현장 확인 필요');
});
