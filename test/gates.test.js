import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');

// lint.js 는 cwd 기준 고정 루트만 훑으므로, 그것이 읽는 것만 복사한 트리에서 돌린다.
function lintableCopy() {
  const dir = mkdtempSync(join(tmpdir(), 'careos-lint-'));
  for (const entry of ['src', 'test', 'e2e', 'scripts', 'docs']) cpSync(join(repo, entry), join(dir, entry), { recursive: true });
  for (const entry of ['README.md', '.env.example', 'playwright.config.js']) cpSync(join(repo, entry), join(dir, entry));
  return dir;
}
const runLint = dir => spawnSync(process.execPath, ['scripts/lint.js'], { cwd: dir, encoding: 'utf8' });

test('lint 게이트는 console.log 뿐 아니라 다른 console 출력도 막는다', () => {
  const clean = lintableCopy();
  assert.equal(runLint(clean).status, 0, '기준선이 red 면 이 테스트는 아무것도 증명하지 않는다');

  // 아래 패턴은 반드시 조각으로 합성한다 — 이 파일도 lint 대상이라 리터럴로 적으면 자기 자신을 red 로 만든다.
  const consoleCall = name => 'console.' + name + '("leak")';
  for (const call of ['error', 'warn', 'info', 'debug'].map(consoleCall)) {
    const dir = lintableCopy();
    appendFileSync(join(dir, 'src/domain.js'), `\n${call};\n`);
    const result = runLint(dir);
    assert.equal(result.status, 1, `${call} 이 게이트를 통과했다`);
    assert.match(result.stderr, /임시 표식 또는 console/);
  }
});

test('lint 게이트는 임시 표식·비밀값 패턴·깨진 로컬 링크를 계속 막는다', () => {
  const cases = [
    { file: 'src/domain.js', injected: '\n// ' + 'TO' + 'DO mutation\n', expected: /임시 표식/ },
    { file: 'src/domain.js', injected: '\n// ' + 'AKIA' + 'IOSFODNN7EXAMPLE\n', expected: /비밀값 패턴/ },
    { file: 'src/domain.js', injected: '\n// ' + '-----BEGIN ' + 'PRIVATE KEY-----\n', expected: /비밀값 패턴/ },
    { file: 'README.md', injected: '\n[깨진 링크](docs/no-such-file.md)\n', expected: /깨진 링크/ },
  ];
  for (const { file, injected, expected } of cases) {
    const dir = lintableCopy();
    appendFileSync(join(dir, file), injected);
    const result = runLint(dir);
    assert.equal(result.status, 1, `${file} 에 넣은 ${injected.trim()} 이 통과했다`);
    assert.match(result.stderr, expected);
  }
});

// 구조 검사인 이유: 이 순서는 브라우저를 띄워야 재현되는데, 순서가 뒤집히면 캡처는
// 초록으로 남고 앞 화면의 콘솔 오류만 조용히 사라진다. 실측으로 확인된 사각지대다.
test('시각 캡처는 의도된 403 앞에서 콘솔 오류를 먼저 판정한다', () => {
  const source = readFileSync(join(repo, 'scripts/capture-visuals.js'), 'utf8');
  // 호출부만 센다 — 정의 줄(`function …) {`)은 파일 앞에 고정이라, 그것까지 세면 이 검사가
  // 무엇을 지우든 통과한다(실측: 사전 판정 줄을 지운 변이가 초록으로 통과했다).
  const calls = [...source.matchAll(/assertNoBrowserErrors\(view, browserErrors\);/g)].map(m => m.index);
  const reset = source.indexOf('browserErrors.length = 0');
  assert.ok(reset !== -1, '403 예외 처리가 사라졌다 — 사라졌다면 이 테스트를 지워야 한다');
  assert.equal(calls.length, 2, `판정 호출이 2곳이어야 한다(403 앞·마지막). 지금 ${calls.length}곳`);
  assert.ok(calls[0] < reset, '초기화가 첫 판정보다 앞에 있으면 그 앞 8개 화면의 오류가 삼켜진다');
  assert.ok(calls[1] > reset, '초기화 이후 구간을 판정하는 호출이 없다');
});
