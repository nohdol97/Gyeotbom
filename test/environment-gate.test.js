// @ts-nocheck
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync, writeFileSync, copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

// tmpdir() 는 macOS 에서 /var/folders/... 를 주는데 reset-demo.js 는 `.data/` 또는 `/tmp/` 만 허용한다.
// 그 경로 제한 자체를 우회하지 않으려면 스크래치 DB 도 /tmp 아래에 만들어야 한다.
const scratch = mkdtempSync('/tmp/careos-envgate-');
const encryptionKey = Buffer.alloc(32, 5).toString('base64');
const operatorEmail = 'ops@gyeotbom.example';
const operatorPassword = 'production-operator-2026';
const dbModuleUrl = new URL('../src/db.js', import.meta.url).href;
const repo = new URL('..', import.meta.url).pathname;

process.env.CAREOS_DATA_DIR = scratch;
process.env.CAREOS_ENCRYPTION_KEY = encryptionKey;
const { declaredEnvironment, isProductionDb } = await import('../src/db.js');

const baseEnv = () => ({ PATH: process.env.PATH, HOME: process.env.HOME, CAREOS_DATA_DIR: scratch });
const runNode = (args, env) => spawnSync(process.execPath, args, { cwd: repo, encoding: 'utf8', env });
const openDbInline = (file) => `import {openDb} from ${JSON.stringify(dbModuleUrl)};openDb(${JSON.stringify(file)}).close()`;

// 새 빈 DB 를 운영 부트스트랩으로 만든다 — 표식이 없는 파일이므로 운영 판정은 NODE_ENV 로만 성립한다.
function bootstrapProduction(file) {
  const result = runNode(['--input-type=module', '-e', openDbInline(file)], {
    ...baseEnv(), NODE_ENV: 'production', CAREOS_ENCRYPTION_KEY: encryptionKey,
    CAREOS_BOOTSTRAP_PRODUCTION: '1', CAREOS_BOOTSTRAP_OPERATOR_EMAIL: operatorEmail, CAREOS_BOOTSTRAP_OPERATOR_PASSWORD: operatorPassword,
  });
  assert.equal(result.status, 0, `운영 부트스트랩이 실패했다: ${result.stderr}`);
  return result;
}
function seedDemo(file) {
  const result = runNode(['--input-type=module', '-e', openDbInline(file)], { ...baseEnv(), CAREOS_ENCRYPTION_KEY: encryptionKey });
  assert.equal(result.status, 0, `데모 시드가 실패했다: ${result.stderr}`);
  return result;
}
function readOnly(file, sql) {
  const db = new DatabaseSync(file, { readOnly: true });
  try { return db.prepare(sql).get(); } finally { db.close(); }
}

test('declaredEnvironment 는 파일을 만들지 않고, 손상된 파일을 운영 선언으로 읽지 않는다', () => {
  const missing = join(scratch, 'never-created.sqlite');
  assert.equal(declaredEnvironment(missing), '');
  assert.equal(existsSync(missing), false, 'declaredEnvironment 가 대상 파일을 생성했다');

  const corrupt = join(scratch, 'corrupt.sqlite');
  writeFileSync(corrupt, 'this is not a sqlite database');
  assert.equal(declaredEnvironment(corrupt), '', '손상된 파일이 environment 값을 냈다');

  const demo = join(scratch, 'declared-demo.sqlite');
  seedDemo(demo);
  assert.equal(declaredEnvironment(demo), 'development');
  assert.equal(isProductionDb(demo), false);

  const prod = join(scratch, 'declared-prod.sqlite');
  bootstrapProduction(prod);
  assert.equal(declaredEnvironment(prod), 'production', '운영 부트스트랩 표식을 읽지 못했다');
  assert.equal(isProductionDb(prod), true, 'NODE_ENV 없이도 운영 DB 로 판정되어야 한다');
});

test('openDb 는 NODE_ENV 없이도 운영 표식 DB 에서 키를 요구하고 데모 시드를 심지 않는다', () => {
  const prod = join(scratch, 'openDb-prod.sqlite');
  bootstrapProduction(prod);
  const before = readOnly(prod, 'SELECT count(*) n FROM users').n;

  const result = runNode(['--input-type=module', '-e', openDbInline(prod)], baseEnv());
  assert.notEqual(result.status, 0, 'NODE_ENV 미설정 + 키 없음인데 운영 DB 가 열렸다');
  assert.match(result.stderr, /CAREOS_ENCRYPTION_KEY is required for a production database/);

  assert.equal(readOnly(prod, 'SELECT count(*) n FROM users').n, before, '실패한 openDb 가 사용자 수를 바꿨다');
  assert.equal(readOnly(prod, "SELECT count(*) n FROM users WHERE email LIKE '%@gyeotbom.demo'").n, 0, '데모 계정이 심어졌다');
  assert.equal(declaredEnvironment(prod), 'production', '운영 표식이 덮어써졌다');

  // 키가 있어도 표식 DB 는 데모 시드로 덮이지 않고 그대로 열려야 한다(부트스트랩 게이트가 production 값을 그대로 쓴다).
  const withKey = runNode(['--input-type=module', '-e', openDbInline(prod)], { ...baseEnv(), CAREOS_ENCRYPTION_KEY: encryptionKey });
  assert.equal(withKey.status, 0, withKey.stderr);
  assert.equal(readOnly(prod, "SELECT count(*) n FROM users WHERE email LIKE '%@gyeotbom.demo'").n, 0);
  assert.equal(readOnly(prod, 'SELECT count(*) n FROM users').n, before);
});

test('사용자가 비어도 운영 표식 DB 는 데모 시드 경로에 들어가지 않는다', () => {
  // 계정이 지워진 운영 DB 는 표식만 남는다. NODE_ENV 만 보던 게이트는 이 파일을 데모로 채운다.
  const emptied = join(scratch, 'emptied-prod.sqlite');
  bootstrapProduction(emptied);
  const write = new DatabaseSync(emptied);
  write.exec('DELETE FROM users');
  write.close();
  assert.equal(declaredEnvironment(emptied), 'production');

  const opened = runNode(['--input-type=module', '-e', openDbInline(emptied)], { ...baseEnv(), CAREOS_ENCRYPTION_KEY: encryptionKey });
  assert.equal(opened.status, 0, `운영 표식 DB 를 여는 것 자체는 성공해야 한다: ${opened.stderr}`);
  assert.equal(readOnly(emptied, 'SELECT count(*) n FROM users').n, 0, '운영 표식 DB 에 데모 계정이 심어졌다');
  assert.equal(readOnly(emptied, 'SELECT count(*) n FROM households').n, 0, '운영 표식 DB 에 데모 가구가 심어졌다');

  // 명시적 데모 시드 허용 플래그도 운영 표식 DB 에서는 거부되어야 한다.
  const forced = runNode(['--input-type=module', '-e', openDbInline(emptied)], { ...baseEnv(), CAREOS_ENCRYPTION_KEY: encryptionKey, CAREOS_ALLOW_DEMO_SEED: '1' });
  assert.notEqual(forced.status, 0);
  assert.match(forced.stderr, /Demo seed is forbidden in production/);
});

test('reset-demo 는 NODE_ENV 없이도 운영 표식 DB 를 지우지 않고, 데모 DB 는 그대로 초기화한다', () => {
  const prod = join(scratch, 'reset-prod.sqlite');
  bootstrapProduction(prod);
  const operatorBefore = readOnly(prod, 'SELECT id,email FROM users LIMIT 1');
  assert.equal(operatorBefore.email, operatorEmail);

  const refused = runNode(['scripts/reset-demo.js'], { ...baseEnv(), CAREOS_ENCRYPTION_KEY: encryptionKey, CAREOS_DB_PATH: prod });
  assert.notEqual(refused.status, 0, '운영 표식 DB 초기화가 통과했다');
  assert.match(refused.stderr, /운영으로 표시된 데이터베이스입니다/);
  assert.match(refused.stderr, new RegExp(prod.replaceAll('.', '\\.')), '거부 메시지에 대상 경로가 없다');
  assert.equal(existsSync(prod), true, '운영 DB 파일이 삭제되었다');
  assert.deepEqual(readOnly(prod, 'SELECT id,email FROM users LIMIT 1'), operatorBefore, '실제 운영자 계정이 바뀌었다');
  assert.equal(readOnly(prod, "SELECT count(*) n FROM users WHERE email LIKE '%@gyeotbom.demo'").n, 0);
  assert.equal(declaredEnvironment(prod), 'production');

  const demo = join(scratch, 'reset-demo-target.sqlite');
  seedDemo(demo);
  const allowed = runNode(['scripts/reset-demo.js'], { ...baseEnv(), CAREOS_ENCRYPTION_KEY: encryptionKey, CAREOS_DB_PATH: demo });
  assert.equal(allowed.status, 0, `데모 DB 초기화가 막혔다: ${allowed.stderr}`);
  assert.match(allowed.stdout, /합성 데모 시드 완료/);
  assert.equal(declaredEnvironment(demo), 'development');
});

// 여기서부터는 서버 모듈을 운영 표식 DB 로 한 번 띄운다. 모듈 최상단에서 운영 여부를 결정하므로
// 이 파일의 나머지 검사보다 뒤에서 import 해도 같은 판정을 쓴다.
const prodServerDb = join(scratch, 'server-prod.sqlite');
bootstrapProduction(prodServerDb);
delete process.env.NODE_ENV;
process.env.CAREOS_DB_PATH = prodServerDb;
const { server } = await import('../src/server.js');
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
after(() => server.close());

test('운영 표식 DB 로 뜬 서버는 NODE_ENV 없이도 데모 계정을 노출하지 않고 Secure 쿠키를 발급한다', async () => {
  const page = await fetch(`${base}/login`);
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.doesNotMatch(html, /demo-careos-2026/, '로그인 화면에 데모 비밀번호가 남아 있다');
  assert.doesNotMatch(html, /operator@gyeotbom\.demo/, '로그인 화면에 데모 계정이 남아 있다');
  assert.doesNotMatch(html, /실증 데모 계정/);

  const login = await fetch(`${base}/login`, {
    method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ email: operatorEmail, password: operatorPassword }),
  });
  assert.equal(login.status, 303, '운영자 로그인이 실패했다');
  const cookie = login.headers.get('set-cookie');
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /;\s*Secure/, `운영 DB 인데 Secure 플래그가 없다: ${cookie}`);
});

test('운영 표식 DB 로 뜬 서버는 로그아웃 쿠키에도 Secure 를 붙인다', async () => {
  const login = await fetch(`${base}/login`, {
    method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ email: operatorEmail, password: operatorPassword }),
  });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const db = new DatabaseSync(prodServerDb, { readOnly: true });
  const csrf = db.prepare('SELECT csrf_token FROM sessions ORDER BY rowid DESC LIMIT 1').get().csrf_token;
  db.close();
  const logout = await fetch(`${base}/logout`, {
    method: 'POST', redirect: 'manual', headers: { cookie, origin: base, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ csrf }),
  });
  assert.equal(logout.status, 303);
  assert.match(logout.headers.get('set-cookie'), /;\s*Secure/);
});

test('운영 부트스트랩 경로는 표식 없는 새 빈 DB 에서 계속 동작한다', () => {
  const fresh = join(scratch, 'bootstrap-fresh.sqlite');
  assert.equal(existsSync(fresh), false);
  bootstrapProduction(fresh);
  assert.equal(declaredEnvironment(fresh), 'production');
  assert.equal(readOnly(fresh, 'SELECT email FROM users LIMIT 1').email, operatorEmail);

  // 같은 파일에 두 번째 부트스트랩은 여전히 거부되어야 한다(빈 DB 요구).
  const again = runNode(['--input-type=module', '-e', openDbInline(fresh)], {
    ...baseEnv(), NODE_ENV: 'production', CAREOS_ENCRYPTION_KEY: encryptionKey,
    CAREOS_BOOTSTRAP_PRODUCTION: '1', CAREOS_BOOTSTRAP_OPERATOR_EMAIL: operatorEmail, CAREOS_BOOTSTRAP_OPERATOR_PASSWORD: operatorPassword,
  });
  assert.notEqual(again.status, 0);
  assert.match(again.stderr, /new empty database/);

  // 데모 DB 를 복사해도 표식이 따라오므로 운영 판정은 유지된다.
  const copied = join(scratch, 'copied-prod.sqlite');
  copyFileSync(fresh, copied);
  assert.equal(isProductionDb(copied), true);
});
