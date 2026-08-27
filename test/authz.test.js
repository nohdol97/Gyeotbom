// @ts-nocheck
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.CAREOS_DB_PATH = join(mkdtempSync(join(tmpdir(), 'careos-authz-')), 'authz.sqlite');
const { server, db } = await import('../src/server.js');
const { decrypt } = await import('../src/db.js');
const listening = new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
await listening; const port = server.address().port; const base = `http://127.0.0.1:${port}`;
after(() => server.close());

async function login(email, password = 'demo-careos-2026') {
  const response = await fetch(base + '/login', { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ email, password }) });
  return response;
}
async function loggedIn(email) {
  const response = await login(email);
  assert.equal(response.status, 303, `login for ${email} must succeed`);
  const user = db.prepare('SELECT id FROM users WHERE email=?').get(email);
  const session = db.prepare('SELECT csrf_token FROM sessions WHERE user_id=? ORDER BY rowid DESC LIMIT 1').get(user.id);
  const cookie = response.headers.get('set-cookie').split(';')[0];
  return { cookie, csrf: session.csrf_token, token: cookie.split('=')[1], userId: user.id };
}
async function post(path, auth, data = {}, extraHeaders = {}) {
  return fetch(base + path, { method: 'POST', redirect: 'manual', headers: { cookie: auth.cookie, origin: base, 'content-type': 'application/x-www-form-urlencoded', ...extraHeaders }, body: new URLSearchParams({ ...data, csrf: auth.csrf }) });
}
async function get(path, auth) {
  return fetch(base + path, { redirect: 'manual', headers: { cookie: auth.cookie } });
}
function row(sql, ...args) { return db.prepare(sql).get(...args); }

test('login stores a scrypt password hash and a sha256-hashed session id, never plaintext (C23)', async () => {
  const auth = await loggedIn('family1@gyeotbom.demo');
  const user = row('SELECT password_hash FROM users WHERE email=?', 'family1@gyeotbom.demo');
  assert.match(user.password_hash, /^[A-Za-z0-9+/=]+\.[A-Za-z0-9+/=]{20,}$/, 'password must be stored as salt.hash, not plaintext');
  assert.notEqual(user.password_hash, 'demo-careos-2026');

  const session = row('SELECT id_hash FROM sessions WHERE user_id=?', auth.userId);
  assert.match(session.id_hash, /^[a-f0-9]{64}$/, 'session id must be stored as a sha256 hex digest');
  assert.notEqual(session.id_hash, auth.token, 'the raw session cookie value must never be stored');
});

test('wrong-password logins are rejected, and repeated failures are rate-limited then recover after the window (C23)', async () => {
  const email = 'family4@gyeotbom.demo';
  process.env.CAREOS_TEST_NOW = '5000000';
  try {
    let last;
    for (let n = 0; n < 4; n++) { last = await login(email, 'wrong-password'); assert.equal(last.status, 401, 'failures below the threshold return 401'); }

    const blocked = await login(email, 'wrong-password');
    assert.equal(blocked.status, 429, 'the 5th failure within the window trips the rate limit');

    const correctWhileBlocked = await login(email, 'demo-careos-2026');
    assert.equal(correctWhileBlocked.status, 429, 'a correct password does not bypass an active rate limit');

    process.env.CAREOS_TEST_NOW = String(5000000 + 60001);
    const afterWindow = await login(email, 'demo-careos-2026');
    assert.equal(afterWindow.status, 303, 'login succeeds again once the rate-limit window has elapsed');
  } finally {
    delete process.env.CAREOS_TEST_NOW;
  }
});

test('logout invalidates the session so the old cookie no longer authenticates, and expiry does the same (C23)', async () => {
  const manager = await loggedIn('manager2@gyeotbom.demo');
  assert.equal((await get('/manager/today', manager)).status, 200);
  assert.equal((await post('/logout', manager)).status, 303);
  assert.equal(row('SELECT count(*) n FROM sessions WHERE user_id=?', manager.userId).n, 0, 'logout deletes the session row');
  assert.equal((await get('/manager/today', manager)).status, 403, 'the old cookie is treated as anonymous after logout');

  const family = await loggedIn('family3@gyeotbom.demo');
  assert.equal((await get('/family', family)).status, 200);
  db.prepare('UPDATE sessions SET expires_at=? WHERE user_id=?').run('2000-01-01T00:00:00.000Z', family.userId);
  assert.equal((await get('/family', family)).status, 403, 'an expired session is treated as anonymous');
});

test('a missing/mismatched CSRF token or a foreign Origin is refused with 403 and leaves data unchanged (C23)', async () => {
  const family = await loggedIn('family2@gyeotbom.demo');
  const before = row('SELECT family_request_cipher, version FROM visits WHERE id=?', 'v-2');

  const noCsrf = await fetch(base + '/api/family/visits/v-2/request', { method: 'POST', redirect: 'manual', headers: { cookie: family.cookie, origin: base, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ request: '변경 시도', expectedVersion: String(before.version) }) });
  assert.equal(noCsrf.status, 403);

  const wrongCsrf = await fetch(base + '/api/family/visits/v-2/request', { method: 'POST', redirect: 'manual', headers: { cookie: family.cookie, origin: base, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ request: '변경 시도', expectedVersion: String(before.version), csrf: 'not-the-real-token' }) });
  assert.equal(wrongCsrf.status, 403);

  const foreignOrigin = await fetch(base + '/api/family/visits/v-2/request', { method: 'POST', redirect: 'manual', headers: { cookie: family.cookie, origin: 'https://evil.invalid', 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ request: '변경 시도', expectedVersion: String(before.version), csrf: family.csrf }) });
  assert.equal(foreignOrigin.status, 403);

  const after = row('SELECT family_request_cipher, version FROM visits WHERE id=?', 'v-2');
  assert.deepEqual(after, before, 'none of the refused requests may change the visit row');
});

test('family cross-household visit access is refused, and a cross-household mutation attempt leaves the row unchanged (C24)', async () => {
  const family2 = await loggedIn('family2@gyeotbom.demo');
  assert.equal((await get('/family/visits/v-1', family2)).status, 404, 'v-1 belongs to household hh-1, not hh-2');

  const before = row('SELECT family_request_cipher, version FROM visits WHERE id=?', 'v-1');
  const attempt = await post('/api/family/visits/v-1/request', family2, { request: '남의 가구 요청', expectedVersion: String(before.version) });
  assert.equal(attempt.status, 403);
  const after = row('SELECT family_request_cipher, version FROM visits WHERE id=?', 'v-1');
  assert.deepEqual(after, before, 'a cross-household request attempt must not change the visit row');
});

test('family cannot see a report before operator approval, and cannot see another household\'s published report (C24)', async () => {
  const family5 = await loggedIn('family5@gyeotbom.demo');
  const submitted = row("SELECT id FROM visit_reports WHERE status='submitted' LIMIT 1");
  assert.equal((await get(`/family/reports/${submitted.id}`, family5)).status, 404, 'a submitted-but-not-approved report must not be exposed');

  const family2 = await loggedIn('family2@gyeotbom.demo');
  const approvedElsewhere = row("SELECT r.id FROM visit_reports r JOIN visits v ON v.id=r.visit_id WHERE r.status='approved' AND v.household_id<>'hh-2' LIMIT 1");
  assert.equal((await get(`/family/reports/${approvedElsewhere.id}`, family2)).status, 404, 'a published report from another household must not be exposed');

  const before = row('SELECT count(*) n FROM satisfaction_responses WHERE report_id=?', approvedElsewhere.id);
  const attempt = await post(`/api/family/reports/${approvedElsewhere.id}/satisfaction`, family2, { score: '5', intent: '있음', comment: '무단 제출' });
  assert.equal(attempt.status, 404);
  const after = row('SELECT count(*) n FROM satisfaction_responses WHERE report_id=?', approvedElsewhere.id);
  assert.deepEqual(after, before, 'a cross-household satisfaction submission must not be recorded');
});

test('manager cross-schedule access to another manager\'s visit is refused with no state change (C25)', async () => {
  const manager2 = await loggedIn('manager2@gyeotbom.demo');
  assert.equal((await get('/manager/visits/v-1/work', manager2)).status, 404, 'v-1 is assigned to manager-1, not manager-2');

  const before = row('SELECT status, version, actual_start FROM visits WHERE id=?', 'v-1');
  const attempt = await post('/api/manager/visits/v-1/start', manager2);
  assert.equal(attempt.status, 403);
  const after = row('SELECT status, version, actual_start FROM visits WHERE id=?', 'v-1');
  assert.deepEqual(after, before, 'a cross-schedule start attempt must not change the visit row');
});

test('manager help/incident visibility is scoped to the manager\'s own in-progress visits (C25)', async () => {
  db.prepare('INSERT INTO visits VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,1)').run(
    'authz-v-inprogress', 'hh-3', 'cr-3', '안심방문', '2027-02-01T09:00:00.000Z', '2027-02-01T10:00:00.000Z', 'in_progress',
    null, null, '2027-02-01T09:00:00.000Z', null, 0, 0, 0,
  );
  db.prepare('INSERT INTO assignments VALUES(?,?,?,?,?,?)').run('authz-as-1', 'authz-v-inprogress', 'manager-3', 21000, 10000, new Date().toISOString());

  const manager2 = await loggedIn('manager2@gyeotbom.demo');
  const help = await (await get('/manager/help', manager2)).text();
  assert.ok(!help.includes('/api/manager/visits/authz-v-inprogress/incidents'), 'manager2 must not see manager3\'s in-progress visit in the help queue');
});

test('deactivating a manager immediately refuses their existing assignment: no listing, no detail view, no mutation (C25)', async () => {
  const operator = await loggedIn('operator@gyeotbom.demo');
  const manager1 = await loggedIn('manager1@gyeotbom.demo');

  const beforeToday = await (await get('/manager/today', manager1)).text();
  assert.ok(beforeToday.includes('/api/manager/visits/v-1/start'), 'sanity check: manager1 sees v-1 while active');

  const managerRow = row("SELECT m.*, u.display_name FROM managers m JOIN users u ON u.id=m.user_id WHERE m.id='manager-1'");
  const deactivate = await post('/api/ops/records/manager/manager-1', operator, {
    expectedVersion: String(managerRow.version), displayName: managerRow.display_name, region: managerRow.region,
    availability: managerRow.availability, experience: decrypt(managerRow.experience_cipher),
    activityRate: String(managerRow.activity_rate), travelRate: String(managerRow.travel_rate),
  });
  assert.equal(deactivate.status, 303);
  assert.equal(row("SELECT active FROM managers WHERE id='manager-1'").active, 0);

  const afterToday = await (await get('/manager/today', manager1)).text();
  assert.ok(!afterToday.includes('/api/manager/visits/v-1/start'), 'a deactivated manager\'s today list must no longer show the assignment');
  assert.equal((await get('/manager/visits/v-1/work', manager1)).status, 404, 'a deactivated manager loses detail access to the assignment');

  const before = row('SELECT status, version FROM visits WHERE id=?', 'v-1');
  const attempt = await post('/api/manager/visits/v-1/start', manager1);
  assert.equal(attempt.status, 403);
  const after = row('SELECT status, version FROM visits WHERE id=?', 'v-1');
  assert.deepEqual(after, before, 'a deactivated manager\'s action must not change the visit row');
});

test('family and manager calls to operator create/assign/publish/incident/audit/CSV endpoints return 403 with data unchanged (C26)', async () => {
  const family = await loggedIn('family1@gyeotbom.demo');
  const manager = await loggedIn('manager2@gyeotbom.demo');

  const beforeHouseholds = row('SELECT count(*) n FROM households').n;
  for (const auth of [family, manager]) {
    const create = await post('/api/ops/records/household', auth, { label: '무단 등록', recipient: '무단', address: '무단 주소', familyEmail: `intruder-${auth.userId}@gyeotbom.demo`, familyPhone: '010-0000-0000', consentMethod: '서면' });
    assert.equal(create.status, 403);
  }
  assert.equal(row('SELECT count(*) n FROM households').n, beforeHouseholds, 'no household may be created by a non-operator');

  const beforeVisit = row('SELECT status, version FROM visits WHERE id=?', 'v-2');
  for (const auth of [family, manager]) {
    const assign = await post('/api/ops/visits/v-2/assign', auth, { managerId: 'manager-2', expectedVersion: String(beforeVisit.version) });
    assert.equal(assign.status, 403);
  }
  assert.deepEqual(row('SELECT status, version FROM visits WHERE id=?', 'v-2'), beforeVisit, 'no non-operator may assign a visit');
  assert.equal(row('SELECT count(*) n FROM assignments WHERE visit_id=?', 'v-2').n, 0);

  const beforeReport = row('SELECT status, published_at FROM visit_reports WHERE id=?', 'r-10');
  for (const auth of [family, manager]) {
    const review = await post('/api/ops/reports/r-10/review', auth, { decision: 'approved' });
    assert.equal(review.status, 403);
  }
  assert.deepEqual(row('SELECT status, published_at FROM visit_reports WHERE id=?', 'r-10'), beforeReport, 'no non-operator may publish a report');

  const beforeIncident = row('SELECT status, resolved_at FROM incidents WHERE id=?', 'i-demo');
  for (const auth of [family, manager]) {
    const resolve = await post('/api/ops/incidents/i-demo/resolve', auth, { resolution: '무단 해결' });
    assert.equal(resolve.status, 403);
  }
  assert.deepEqual(row('SELECT status, resolved_at FROM incidents WHERE id=?', 'i-demo'), beforeIncident, 'no non-operator may resolve an incident');

  for (const auth of [family, manager]) {
    assert.equal((await get('/ops/records', auth)).status, 403, 'the audit trail is operator-only');
    assert.equal((await get('/api/ops/exports/visits.csv', auth)).status, 403, 'CSV export is operator-only');
  }
});
