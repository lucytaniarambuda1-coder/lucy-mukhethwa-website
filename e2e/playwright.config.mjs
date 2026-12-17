// Runs the definition-of-done suite against the live site in site.config.json
// (override with BASE_URL=...). Pages are discovered once here and passed to workers.
import { defineConfig } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const dir = fileURLToPath(new URL('.', import.meta.url));
const cfg = JSON.parse(readFileSync(dir + 'site.config.json', 'utf8'));
process.env.BASE_URL ||= cfg.baseURL;
if (!process.env.E2E_DISCOVERY) {
  process.env.E2E_DISCOVERY = execFileSync('node', [dir + 'discover.mjs'], { env: process.env, maxBuffer: 64 << 20 }).toString();
}

export default defineConfig({
  testDir: '.',
  testMatch: /.*\.spec\.mjs/,
  timeout: 120_000,
  expect: { timeout: 10_000 },
  retries: 1,
  workers: 4,
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'report' }]],
  outputDir: 'test-results',
  use: { baseURL: process.env.BASE_URL, trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  projects: [
    { name: 'mobile-375', use: { viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true } },
    { name: 'laptop-1366', use: { viewport: { width: 1366, height: 768 } } },
  ],
});
