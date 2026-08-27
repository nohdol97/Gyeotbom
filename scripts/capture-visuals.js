import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';

const base = process.env.CAREOS_BASE_URL || 'http://127.0.0.1:3100';
const password = 'demo-careos-2026';
const views = [
  { name: 'mobile', width: 390, height: 844 },
  { name: 'mobile-large', width: 390, height: 844, largeText: true },
  { name: 'tablet', width: 820, height: 1180 },
  { name: 'desktop', width: 1440, height: 900 },
];

async function login(page, email) {
  await page.context().clearCookies();
  await page.goto(`${base}/login`);
  await page.getByLabel('이메일').fill(email);
  await page.getByLabel('비밀번호').fill(password);
  await page.getByRole('button', { name: '안전하게 로그인' }).click();
}

async function capture(page, view, label, path, expected) {
  await page.goto(`${base}${path}`);
  if (view.largeText) await page.evaluate(() => { document.documentElement.style.fontSize = '23.4px'; });
  if (view.largeText && await page.evaluate(() => getComputedStyle(document.documentElement).fontSize) !== '23.4px') throw new Error('large text must compute to 23.4px');
  await page.locator('body').waitFor();
  const body = await page.locator('body').innerText();
  if (!body.includes(expected)) throw new Error(`${label}: expected text not found: ${expected}; body=${body.slice(0, 240)}`);
  await page.screenshot({ path: `artifacts/visual/${label}-${view.name}.png`, fullPage: true });
}

async function completeApplication(page, view) {
  await page.goto(`${base}/apply`);
  const answers = [
    ['누구를 위한 서비스인가요?', '부모님'],
    ['어떤 도움이 필요하신가요?', '정기 안심방문'],
    ['부모님은 어느 지역에 계신가요?', '서울특별시 마포구 성산로 143, 성산시영아파트 101동 1203호'],
    ['희망 날짜나 이용 주기가 있나요?', '2026년 9월부터 매주 수요일 오후 2시'],
    ['특별히 알아야 할 내용이 있나요?', '보행은 독립적으로 가능하며 현관 벨을 길게 눌러 주세요.'],
  ];
  for (const [label, value] of answers) {
    await page.getByLabel(label).fill(value);
    await page.getByRole('button', { name: '다음' }).click();
  }
  await page.getByLabel('상담받을 연락처를 알려주세요.').fill('010-0000-2026');
  await page.getByRole('button', { name: '요청 보내기' }).click();
  if (view.largeText) await page.evaluate(() => { document.documentElement.style.fontSize = '23.4px'; });
  await page.getByText('상담 요청을 받았습니다.').waitFor();
  await page.screenshot({ path: `artifacts/visual/apply-complete-${view.name}.png`, fullPage: true });
}

async function captureRealLoadingAndError(page, view) {
  const params = new URLSearchParams({ step: '6', target: '부모님', help: '정기 안심방문', region: '서울 성북구', schedule: '매주 수요일', notes: '' });
  await page.goto(`${base}/apply?${params}`);
  await page.getByLabel('상담받을 연락처를 알려주세요.').fill('010-0000-4040');
  if (view.largeText) await page.evaluate(() => { document.documentElement.style.fontSize = '23.4px'; });
  let interceptedResolve = () => {}, releaseResolve = () => {};
  /** @type {Promise<void>} */ const intercepted = new Promise(resolve => { interceptedResolve = resolve; });
  /** @type {Promise<void>} */ const release = new Promise(resolve => { releaseResolve = resolve; });
  await page.route('**/apply/complete', async route => { interceptedResolve(); await release; await route.continue(); }, { times: 1 });
  await page.getByRole('button', { name: '요청 보내기' }).click();
  await intercepted;
  await page.getByRole('status').waitFor();
  await page.screenshot({ path: `artifacts/visual/form-loading-${view.name}.png`, fullPage: true });
  releaseResolve();
  await page.getByRole('alert').waitFor();
  await page.screenshot({ path: `artifacts/visual/form-error-${view.name}.png`, fullPage: true });
  await page.getByRole('link', { name: '입력 내용으로 돌아가기' }).click();
  if (view.largeText) await page.evaluate(() => { document.documentElement.style.fontSize = '23.4px'; });
  if (await page.getByLabel('누구를 위한 서비스인가요?').inputValue() !== '부모님') throw new Error('error recovery did not preserve form values');
  await page.screenshot({ path: `artifacts/visual/form-error-recovery-${view.name}.png`, fullPage: true });
}

function assertNoBrowserErrors(view, browserErrors) {
  if (browserErrors.length) throw new Error(`${view.name}: ${browserErrors.join('\n')}`);
}

mkdirSync('artifacts/visual', { recursive: true });
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' });
for (const view of views) {
  const page = await browser.newPage({ viewport: { width: view.width, height: view.height } });
  const browserErrors = [];
  page.on('console', message => { if (message.type() === 'error') browserErrors.push(`console: ${message.text()}`); });
  page.on('pageerror', error => browserErrors.push(`pageerror: ${error.message}`));

  await capture(page, view, 'landing', '/', '부모님의 일상에');
  await capture(page, view, 'apply', '/apply', '누구를 위한 서비스인가요?');
  await completeApplication(page, view);
  await captureRealLoadingAndError(page, view);

  await login(page, 'family1@gyeotbom.demo');
  await capture(page, view, 'family-home', '/family', '다음 방문');
  assertNoBrowserErrors(view, browserErrors); // 403 앞까지의 화면을 여기서 판정한다 — 아래 초기화가 삼키지 못하게
  await capture(page, view, 'denied', '/ops', '접근 권한이 없습니다');
  browserErrors.length = 0; // 의도된 403 항목만 버린다. 그 앞은 바로 위에서 이미 판정했다.
  await login(page, 'family3@gyeotbom.demo');
  await capture(page, view, 'family-report', '/family/reports/r-3', '활동 기록');

  await login(page, 'manager1@gyeotbom.demo');
  await capture(page, view, 'manager-today', '/manager/today', '배정된 일정');
  await login(page, 'manager2@gyeotbom.demo');
  await page.goto(`${base}/manager/visits/v-7/work`);
  if (await page.getByRole('heading', { name: '방문을 시작했습니다' }).count()) {
    await page.getByLabel(/주의사항과 허용·금지 업무를/).check();
    await page.getByRole('button', { name: '확인하고 활동 기록 시작' }).click();
  }
  await capture(page, view, 'manager-work', '/manager/visits/v-7/work', '수행한 활동');
  await login(page, 'manager3@gyeotbom.demo');
  await capture(page, view, 'manager-empty', '/manager/completed', '완료한 방문');

  await login(page, 'operator@gyeotbom.demo');
  for (const [label, path, expected] of [
    ['ops-home', '/ops', '오늘의 운영 우선순위'],
    ['ops-visits', '/ops/visits', '방문·배정 관리'],
    ['ops-records', '/ops/records', '가구·매니저·신청 관리'],
    ['ops-metrics', '/ops/metrics', '실증 운영 지표'],
    ['ops-reports', '/ops/reports', '활동 기록 검수'],
    ['ops-incidents', '/ops/incidents', '사고·이상 상황'],
  ]) await capture(page, view, label, path, expected);

  for (const [kind, expected] of [['empty', '표시할 일정이 없습니다'], ['denied', '접근 권한이 없습니다']]) {
    await capture(page, view, `state-${kind}`, `/states/${kind}`, expected);
  }
  assertNoBrowserErrors(view, browserErrors);
  await page.close();
}
await browser.close();
