import { defineConfig } from 'playwright/test';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
const e2eDb = process.env.CAREOS_DB_PATH || join(tmpdir(), `careos-e2e-${Date.now()}.sqlite`);
process.env.CAREOS_DB_PATH = e2eDb;
const port = Number(process.env.PW_PORT || 3100);
export default defineConfig({ testDir: './e2e', timeout: 30_000, workers: 1, use: { baseURL: `http://127.0.0.1:${port}`, screenshot: 'only-on-failure', trace: 'retain-on-failure', launchOptions: { executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' } }, webServer: { command: `PORT=${port} node src/server.js`, env: { CAREOS_DB_PATH: e2eDb }, url: `http://127.0.0.1:${port}/`, reuseExistingServer: false, timeout: 20_000 } });
