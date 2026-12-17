// Finds the site's top-level pages (header/nav links + one-level sitemap entries + config)
// and every link on them. Prints JSON: { base, pages: [...paths], links: { url: [pages] } }.
import { chromium } from '@playwright/test';
import { readFileSync } from 'node:fs';

const cfg = JSON.parse(readFileSync(new URL('./site.config.json', import.meta.url), 'utf8'));
const base = new URL(process.env.BASE_URL || cfg.baseURL);
const norm = (u) => { const x = new URL(u, base); x.hash = ''; if (!cfg.keepQuery) x.search = ''; return x; };
const pages = new Set(['/', ...(cfg.pages || []), ...(cfg.formPages || []), ...(cfg.quizzes || []).map((q) => q.path)]);

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 } });
const page = await ctx.newPage();

if (cfg.discover !== false) {
  await page.goto(base.href, { waitUntil: 'domcontentloaded', timeout: 90_000 });
  await page.waitForTimeout(1500);
  const nav = await page.$$eval(cfg.navSelector || 'header a[href], nav a[href], [role="banner"] a[href]', (as) => as.map((a) => a.href));
  for (const h of nav) { const u = norm(h); if (u.origin === base.origin) pages.add(u.pathname); }
  try {
    const sm = await (await fetch(new URL('/sitemap.xml', base))).text();
    for (const m of sm.matchAll(/<loc>([^<]+)<\/loc>/g)) {
      const u = norm(m[1].trim());
      if (u.origin === base.origin && u.pathname.split('/').filter(Boolean).length <= 1) pages.add(u.pathname);
    }
  } catch {}
}
const ignore = (cfg.ignorePages || []).map((r) => new RegExp(r));
const list = [...pages].filter((p) => !ignore.some((r) => r.test(p))).sort();

const links = {};
for (const p of list) {
  try {
    await page.goto(new URL(p, base).href, { waitUntil: 'domcontentloaded', timeout: 90_000 });
    await page.waitForTimeout(1200);
    const hrefs = await page.$$eval('a[href]', (as) => as.map((a) => a.href));
    for (const h of hrefs) {
      if (!/^https?:/i.test(h)) continue;
      const u = norm(h).href;
      (links[u] ||= []).includes(p) || links[u].push(p);
    }
  } catch (e) { (links['__error__' + p] = [String(e.message).slice(0, 200)]); }
}
await browser.close();
process.stdout.write(JSON.stringify({ base: base.href, pages: list, links }));
