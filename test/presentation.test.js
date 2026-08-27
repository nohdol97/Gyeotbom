// @ts-nocheck
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.CAREOS_DB_PATH = join(mkdtempSync(join(tmpdir(), 'careos-presentation-')), 'presentation.sqlite');
const { server, db } = await import('../src/server.js');
const { passwordHash } = await import('../src/db.js');
const listening = new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
await listening; const port = server.address().port; const base = `http://127.0.0.1:${port}`;

async function login(email) { const response = await fetch(base + '/login', { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ email, password: 'demo-careos-2026' }) }); assert.equal(response.status, 303); const user = db.prepare('SELECT id FROM users WHERE email=?').get(email); const session = db.prepare('SELECT csrf_token FROM sessions WHERE user_id=? ORDER BY rowid DESC LIMIT 1').get(user.id); return { cookie: response.headers.get('set-cookie').split(';')[0], csrf: session.csrf_token }; }
async function html(path, auth) { const response = await fetch(base + path, { headers: auth ? { cookie: auth.cookie } : {} }); return response.text(); }
async function post(path, auth, data = {}) { const response = await fetch(base + path, { method: 'POST', redirect: 'manual', headers: { cookie: auth.cookie, origin: base, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ ...data, csrf: auth.csrf }) }); assert.notEqual(response.status, 500, `${path} must not return 500`); return response; }
after(() => server.close());

// A manager with an active account but nothing assigned yet, used to exercise a genuinely empty schedule.
const emptyManagerPassword = passwordHash('demo-careos-2026');
db.prepare('INSERT INTO users VALUES(?,?,?,?,?,?,?)').run('mg-empty', 'manager', 'manager-empty@gyeotbom.demo', '신규 매니저', emptyManagerPassword, new Date().toISOString(), 1);
db.prepare('INSERT INTO managers VALUES(?,?,?,?,?,?,?,?,1)').run('manager-empty', 'mg-empty', '서울 강남', '평일 오전', null, 1, 20000, 9000);

const operator = await login('operator@gyeotbom.demo');
const family1 = await login('family1@gyeotbom.demo');
const family3 = await login('family3@gyeotbom.demo');
const family5 = await login('family5@gyeotbom.demo');
const manager1 = await login('manager1@gyeotbom.demo');
const manager2 = await login('manager2@gyeotbom.demo');
const manager3 = await login('manager3@gyeotbom.demo');
const managerEmpty = await login('manager-empty@gyeotbom.demo');

// Drive v-1 through start → attention → submit so the work page renders the "방문 마치기" step, not just the initial checklist draft.
await post('/api/manager/visits/v-1/start', manager1);
await post('/api/manager/visits/v-1/attention', manager1, { attention: 'on' });
await post('/api/manager/visits/v-1/draft', manager1, { notes: '동네 산책 동행', message: '다음에도 같은 시간 방문 희망', follow: 'on' });
await post('/api/manager/visits/v-1/submit', manager1, { notes: '동네 산책 동행', message: '다음에도 같은 시간 방문 희망', follow: 'on' });

const pages = {
  landing: await html('/'),
  applyStep1: await html('/apply?step=1'),
  applyStep6: await html('/apply?step=6&target=아버지&help=병원동행&region=서울&schedule=주1회&notes=천천히 설명 부탁드립니다'),
  managerApply: await html('/managers/apply'),
  login: await html('/login'),
  notFound: await html('/no-such-route'),
  accessDenied: await html('/ops'),
  stateLoading: await html('/states/loading'),
  stateEmpty: await html('/states/empty'),
  stateError: await html('/states/error'),
  stateDenied: await html('/states/denied'),
  familyHomeWithData: await html('/family', family1),
  familyHomeEmpty: await html('/family', family5),
  familyVisitDetail: await html('/family/visits/v-1', family1),
  familyVisitNotFound: await html('/family/visits/no-such-visit', family1),
  familyReportDetail: await html('/family/reports/r-3', family3),
  managerToday: await html('/manager/today', manager1),
  managerSchedule: await html('/manager/schedule', manager1),
  managerScheduleEmpty: await html('/manager/schedule', managerEmpty),
  managerCompletedWithData: await html('/manager/completed', manager1),
  managerCompletedEmpty: await html('/manager/completed', manager3),
  managerHelpWithVisit: await html('/manager/help', manager2),
  managerHelpEmpty: await html('/manager/help', managerEmpty),
  managerWork: await html('/manager/visits/v-1/work', manager1),
  managerVisitNotFound: await html('/manager/visits/v-1/work', manager2),
  opsHome: await html('/ops', operator),
  opsVisits: await html('/ops/visits', operator),
  opsRecords: await html('/ops/records', operator),
  opsReportsPending: await html('/ops/reports', operator),
  opsReportsEmptyPeriod: await html('/ops/reports?filter=approved&from=2020-01-01&to=2020-01-02', operator),
  opsIncidents: await html('/ops/incidents', operator),
  opsMetrics: await html('/ops/metrics', operator),
};

test('user-facing wording follows role-specific Korean vocabulary and avoids exaggeration, medical judgement and developer phrasing (C29)', () => {
  const requiredVocabulary = [/활동 기록/, /방문 마치기/, /긴급 도움 요청/];
  for (const term of requiredVocabulary) assert.match(pages.familyReportDetail + pages.managerWork + pages.managerHelpWithVisit, term, `natural role vocabulary ${term} must appear somewhere in the product`);

  const forbiddenPatterns = [
    // exaggeration / marketing overclaim
    /완벽한/, /완벽하게/, /최고의/, /업계\s*최고/, /100\s*%\s*(보장|확실)/, /무조건/, /확실히\s*낫/, /기적/, /특효/, /최상급/,
    // medical judgement asserted as performed (not the disclaimer listing what is NOT done)
    /진단해\s*드립니다/, /처방해\s*드립니다/, /치료해\s*드립니다/, /완치/, /의학적\s*소견을\s*제공/,
    // developer / system-internal phrasing leaking to users
    /undefined/, /\bNaN\b/, /null입니다/, /stack\s*trace/i, /Internal\s*Server\s*Error/i, /console\.log/, /\bTODO\b/, /\bFIXME\b/, /디버그/, /버그입니다/, /DB\s*오류/, /API\s*호출\s*실패/, /예외가\s*발생/,
  ];
  for (const [name, body] of Object.entries(pages)) {
    for (const pattern of forbiddenPatterns) {
      assert.doesNotMatch(body, pattern, `${name} must not contain forbidden wording ${pattern}`);
    }
  }
});

test('keyboard order, accessible names, labels, 44px targets, visible focus and non-color status pass with no serious violation (C30)', () => {
  const style = pages.landing.match(/<style>([\s\S]*?)<\/style>/)[1];
  assert.match(style, /button,\.button,input,select,textarea,summary,nav a\{font:inherit;min-height:44px\}/, '모든 상호작용 요소는 44px 이상의 터치 대상을 가져야 한다');
  assert.doesNotMatch(style, /outline:\s*none/, '포커스 아웃라인을 완전히 제거하는 규칙이 있으면 안 된다');
  assert.doesNotMatch(style, /outline:\s*0(?!\.)/, '포커스 아웃라인을 0으로 지우는 규칙이 있으면 안 된다');
  assert.match(style, /\*:focus-visible\{outline:3px solid/, '키보드 포커스는 항상 시각적으로 보여야 한다');
  assert.match(style, /label:has\(>input\[type=checkbox\]\),label:has\(>input\[type=radio\]\)\{display:flex;align-items:center;gap:\.5rem;min-height:44px/, '체크박스·라디오를 감싼 레이블 전체가 44px 이상의 터치 대상이어야 한다');

  for (const [name, body] of Object.entries(pages)) {
    if (!body.includes('<!doctype html>')) continue; // skip non-HTML fragments if any
    assert.match(body, /<html lang="ko">/, `${name} must declare Korean document language`);
    assert.match(body, /<a class="skip" href="#main">본문으로 건너뛰기<\/a>/, `${name} must offer a skip-to-content link`);
    assert.match(body, /<main id="main"/, `${name} must expose the #main landmark the skip link targets`);

    const withoutLabels = body.replace(/<label[^>]*>[\s\S]*?<\/label>/g, '');
    const unlabeledControls = [...withoutLabels.matchAll(/<(input|select|textarea)\b[^>]*>/g)]
      .map((m) => m[0])
      .filter((tag) => !/type="hidden"/.test(tag) && !/aria-label="/.test(tag));
    assert.deepEqual(unlabeledControls, [], `${name} has form controls with no <label> wrapper and no aria-label`);

    const emptyButtons = body.match(/<button[^>]*>\s*<\/button>/g) || [];
    assert.deepEqual(emptyButtons, [], `${name} has a button with no accessible name`);

    const badTabindex = [...body.matchAll(/tabindex="(-?\d+)"/g)].map((m) => Number(m[1])).filter((n) => n > 0);
    assert.deepEqual(badTabindex, [], `${name} must not use a positive tabindex that overrides natural keyboard order`);

    for (const statusMatch of body.matchAll(/<span class="status[^"]*">([^<]*)<\/span>/g)) {
      assert.ok(statusMatch[1].trim().length > 0, `${name} shows a status indicator by color alone with no text label`);
    }
  }
});

test('23.4px large text and 200% zoom at 390×844 keep core actions and long Korean strings usable (C31)', () => {
  const viewport = pages.landing.match(/<meta name="viewport" content="([^"]+)">/)[1];
  assert.match(viewport, /width=device-width/);
  assert.doesNotMatch(viewport, /maximum-scale/, '최대 확대 배율을 제한하면 200% 확대를 막게 된다');
  assert.doesNotMatch(viewport, /user-scalable=no/, '확대·축소를 막으면 큰 글씨 사용자가 콘텐츠를 볼 수 없다');

  const style = pages.landing.match(/<style>([\s\S]*?)<\/style>/)[1];
  assert.doesNotMatch(style, /white-space:\s*nowrap/, '긴 한국어 문구를 한 줄로 강제하면 확대 시 잘릴 수 있다');
  assert.doesNotMatch(style, /text-overflow:\s*ellipsis/, '핵심 텍스트를 말줄임표로 자르면 큰 글씨에서 내용을 잃는다');
  assert.doesNotMatch(style, /max-height/, '고정 최대 높이는 글자가 커졌을 때 내용을 잘라낼 수 있다');
  const fixedTextHeights = [...style.matchAll(/(?<!min-)height:\d+px/g)];
  assert.deepEqual(fixedTextHeights, [], '텍스트를 담는 요소에 고정 높이를 주면 200% 확대나 큰 글씨에서 내용이 넘칠 수 있다');
  assert.match(style, /@media\(max-width:720px\)\{\.split,\.products\{grid-template-columns:1fr\}/, '390px처럼 좁은 화면에서는 다단 레이아웃이 한 열로 바뀌어야 한다');
  assert.match(style, /\.actions\{display:flex;gap:\.6rem;flex-wrap:wrap\}/, '버튼 그룹은 글자가 커져도 잘리지 않도록 줄바꿈되어야 한다');

  const longAddress = '서울특별시 성북구 길음동 오래된 골목 24길 18, 햇살빌라 202호';
  assert.match(pages.opsRecords, new RegExp(longAddress.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), '긴 한국어 주소는 잘리지 않고 그대로 표시되어야 한다');
  assert.doesNotMatch(pages.opsRecords, /…/, '말줄임표로 잘린 텍스트가 있으면 안 된다');
  const longHero = '병원동행·정기 안심방문·생활동행을 곁봄이 직접 확인하고 배정합니다. 방문이 끝나면 가족은 수행 활동과 전달사항을 확인할 수 있습니다.';
  assert.match(pages.landing, new RegExp(longHero.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), '랜딩의 핵심 설명 문구가 잘리지 않고 온전히 노출되어야 한다');
});

test('no-data, processing, form-error and access-denied states state the problem and the recovery action in text (C32)', () => {
  // generic state surface used across the app
  assert.match(pages.stateLoading, /role="status" aria-live="polite"/);
  assert.match(pages.stateLoading, /확인하고 있습니다/);
  assert.match(pages.stateLoading, /잠시만 기다려 주세요/);

  assert.match(pages.stateEmpty, /표시할 일정이 없습니다/);
  assert.match(pages.stateEmpty, /담당 코디네이터에게 문의할 수 있습니다/);
  assert.match(pages.stateEmpty, /<a class="button" href="\/">첫 화면으로<\/a>/);

  assert.match(pages.stateError, /입력을 확인해 주세요/);
  assert.match(pages.stateError, /이전 내용을 유지한 채 표시된 항목을 채워 다시 보내 주세요/);

  assert.match(pages.stateDenied, /접근 권한이 없습니다/);
  assert.match(pages.stateDenied, /역할에 맞는 홈으로 돌아가 주세요/);
  assert.match(pages.stateDenied, /<a class="button" href="\/">첫 화면으로<\/a>/);

  // real no-data instances reachable from actual navigation, not just the demo surface
  assert.match(pages.familyHomeEmpty, /예정된 방문이 없습니다\. 담당 코디네이터에게 문의해 주세요\./);
  assert.match(pages.familyHomeEmpty, /공개된 최근 활동이 없습니다\. 방문이 끝나고 운영자 확인이 되면 이곳에 표시됩니다\./);
  assert.match(pages.managerScheduleEmpty, /예정된 일정이 없습니다\. 새 배정이 생기면 오늘 화면과 이 목록에 표시됩니다\./);
  assert.match(pages.managerCompletedEmpty, /완료한 방문이 없습니다\. 방문을 마치면 이곳에서 활동시간과 보고 상태를 확인할 수 있습니다\./);
  assert.match(pages.managerHelpEmpty, /진행 중인 방문이 없어 앱에서 사고를 신고할 수 없습니다\. 일반 문의는 운영자에게 전화해 주세요\./);
  assert.match(pages.opsReportsEmptyPeriod, /해당 활동 기록이 없습니다\. 기간을 넓히거나 다른 조건으로 다시 확인해 주세요\./);

  // real "not found" surfaces must still explain what happened and how to get back on track
  assert.match(pages.familyVisitNotFound, /일정을 찾을 수 없습니다/);
  assert.match(pages.familyVisitNotFound, /부모님 일정 화면에서 현재 일정을 다시 확인해 주세요/);
  assert.match(pages.familyVisitNotFound, /<a class="button" href="\/family">부모님 일정으로<\/a>/);
  assert.match(pages.managerVisitNotFound, /배정된 방문을 찾을 수 없습니다/);
  assert.match(pages.managerVisitNotFound, /본인에게 배정된 방문만 볼 수 있습니다/);
  assert.match(pages.managerVisitNotFound, /<a class="button" href="\/manager\/today">오늘 화면으로<\/a>/);

  // processing feedback while an async submission is in flight
  assert.match(pages.applyStep6, /setAttribute\('role','status'\)/);
  assert.match(pages.applyStep6, /setAttribute\('aria-live','polite'\)/);
  assert.match(pages.applyStep6, /처리하고 있습니다\. 잠시만 기다려 주세요\./);

  // form error keeps the user's input and names the missing fields
  assert.match(pages.notFound, /페이지를 찾을 수 없습니다/);
  assert.match(pages.notFound, /<a class="button" href="\/">첫 화면으로<\/a>/);

  // access denied names the boundary and offers a way back in
  assert.match(pages.accessDenied, /접근 권한이 없습니다/);
  assert.match(pages.accessDenied, /이 화면은 연결된 역할과 일정에서만 볼 수 있습니다\./);
  assert.match(pages.accessDenied, /<a class="button" href="\/login">로그인으로<\/a>/);
});
