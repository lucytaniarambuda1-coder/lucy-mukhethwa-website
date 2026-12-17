// Definition-of-done suite. Runs against the LIVE site (BASE_URL) at 375px and 1366px.
// Fails on: console errors, broken links, images that fail to load, overlapping header
// elements, plus the site-specific content checks configured in site.config.json.
import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';

const cfg = JSON.parse(readFileSync(new URL('./site.config.json', import.meta.url), 'utf8'));
const { pages, links } = JSON.parse(process.env.E2E_DISCOVERY);
const rx = (a = []) => a.map((r) => new RegExp(r, 'i'));
const ignoreConsole = rx(cfg.ignoreConsole);
const ignoreLinks = rx(cfg.ignoreLinks);
// Sites that refuse automated requests: a 403/429/999 from them is reported, not failed.
const botWalls = rx(cfg.botWalledHosts || ['linkedin\\.com', 'instagram\\.com', 'facebook\\.com', 'tiktok\\.com', 'x\\.com', 'twitter\\.com', 'wa\\.me', 'whatsapp\\.com', 'threads\\.net', 'indeed\\.com']);
const headerSel = cfg.headerSelector || 'header, [role="banner"]';
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131 Safari/537.36';

async function loadFully(page) {
  // Scroll through the page so lazy images load, then go back to the top.
  await page.evaluate(async () => {
    for (let y = 0; y < document.body.scrollHeight; y += 500) { window.scrollTo(0, y); await new Promise((r) => setTimeout(r, 80)); }
    window.scrollTo(0, 0);
  });
  await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {});
  await page.waitForTimeout(500);
}

// ---------- every top-level page, both widths ----------
for (const path of pages) {
  test(`page ${path}`, async ({ page }, info) => {
    const errors = [];
    const failedImages = new Set();
    page.on('console', (m) => { if (m.type() === 'error' && !ignoreConsole.some((r) => r.test(m.text()))) errors.push(`console: ${m.text()}`); });
    page.on('pageerror', (e) => errors.push(`uncaught: ${e.message}`));
    page.on('response', (r) => { if (r.request().resourceType() === 'image' && r.status() >= 400) failedImages.add(`${r.status()} ${r.url()}`); });
    page.on('requestfailed', (r) => { if (r.resourceType() === 'image') failedImages.add(`${r.failure()?.errorText} ${r.url()}`); });

    const res = await page.goto(path, { waitUntil: 'load' });
    expect(res?.status(), `HTTP status of ${path}`).toBeLessThan(400);
    await loadFully(page);

    const broken = await page.$$eval('img', (imgs) => imgs
      .filter((i) => i.currentSrc || i.src)
      .filter((i) => i.complete && i.naturalWidth === 0)
      .map((i) => `broken <img> ${i.currentSrc || i.src}`));
    broken.forEach((b) => failedImages.add(b));

    // Header: no two visible items may overlap, and none may hang off the screen.
    const header = await page.evaluate((sel) => {
      const roots = [...document.querySelectorAll(sel)];
      if (!roots.length) return { missing: true };
      const ITEMS = 'a, button, img, svg, input, select, [class*="logo" i], [class*="brand" i]';
      const vis = (el) => { const s = getComputedStyle(el); const r = el.getBoundingClientRect();
        return r.width > 1 && r.height > 1 && s.visibility !== 'hidden' && s.display !== 'none' && +s.opacity > 0.05 && el.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) !== false; };
      let els = [...new Set(roots.flatMap((r) => r.matches(ITEMS) ? [r] : [...r.querySelectorAll(ITEMS)]))].filter(vis);
      els = els.filter((e) => !els.some((o) => o !== e && o.contains(e)));   // outermost only
      const name = (e) => (e.getAttribute('aria-label') || e.textContent || e.getAttribute('alt') || e.tagName).trim().replace(/\s+/g, ' ').slice(0, 40) || e.tagName;
      // Measure what is drawn (text and images), not padding or a full-width bar behind it.
      const drawn = (e) => {
        if (/^(IMG|SVG|INPUT|SELECT)$/i.test(e.tagName)) return e.getBoundingClientRect();
        const rg = document.createRange(); rg.selectNodeContents(e); const r = rg.getBoundingClientRect();
        return r.width > 1 && r.height > 1 ? r : e.getBoundingClientRect();
      };
      const boxes = els.map((e) => ({ n: `<${e.tagName.toLowerCase()}> "${name(e)}"`, r: drawn(e) }));
      const problems = [];
      for (let i = 0; i < boxes.length; i++) {
        const a = boxes[i].r;
        if (a.left < -1 || a.right > innerWidth + 1) problems.push(`${boxes[i].n} runs off the screen (x ${Math.round(a.left)}–${Math.round(a.right)}, width ${innerWidth})`);
        for (let j = i + 1; j < boxes.length; j++) {
          const b = boxes[j].r;
          const w = Math.min(a.right, b.right) - Math.max(a.left, b.left), h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
          if (w > 1 && h > 1) problems.push(`${boxes[i].n} overlaps ${boxes[j].n} by ${Math.round(w)}×${Math.round(h)}px`);
        }
      }
      return { problems, count: boxes.length };
    }, headerSel);

    const report = [];
    if (errors.length) report.push('Console errors:\n  ' + errors.join('\n  '));
    if (failedImages.size) report.push('Images that failed to load:\n  ' + [...failedImages].join('\n  '));
    if (header.missing) report.push(`No header found (selector: ${headerSel})`);
    else if (header.problems.length) report.push('Header layout:\n  ' + header.problems.join('\n  '));
    if (report.length) {
      await page.screenshot({ path: info.outputPath('page.png'), fullPage: false });
    }
    expect(report, `${path} at ${info.project.name}`).toEqual([]);
  });
}

// ---------- links on all those pages (checked once, laptop run only) ----------
test('no broken links', async ({ request, page }, info) => {
  test.skip(info.project.name !== 'laptop-1366', 'links are checked once');
  test.setTimeout(600_000);
  const bad = [], walled = [], blocked = [];
  const urls = Object.keys(links).filter((u) => !ignoreLinks.some((r) => r.test(u)));
  const crawlErrors = urls.filter((u) => u.startsWith('__error__'));
  crawlErrors.forEach((u) => bad.push(`could not load ${u.slice(9)}: ${links[u][0]}`));
  const check = async (u) => {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const r = await request.get(u, { headers: { 'user-agent': UA, accept: 'text/html,*/*' }, timeout: 25_000, maxRedirects: 10, failOnStatusCode: false });
        const s = r.status();
        if (s < 400) return;
        if (botWalls.some((x) => x.test(u))) { walled.push(u); return; }   // re-checked in a real browser below
        if (attempt) return bad.push(`${s} ${u}  (on ${links[u].join(', ')})`);
      } catch (e) { if (attempt) return bad.push(`${String(e.message).split('\n')[0]} ${u}  (on ${links[u].join(', ')})`); }
    }
  };
  const queue = urls.filter((u) => !u.startsWith('__error__'));
  await Promise.all(Array.from({ length: 6 }, async () => { while (queue.length) await check(queue.shift()); }));
  // Social sites refuse plain requests, so open those in the browser like a visitor would.
  for (const u of walled) {
    const r = await page.goto(u, { waitUntil: 'domcontentloaded', timeout: 30_000 }).catch((e) => ({ status: () => String(e.message).split('\n')[0] }));
    const st = r?.status();
    if (typeof st === 'number' && st < 400) continue;
    if ([403, 429, 999].includes(st)) blocked.push(`${st} ${u}`);   // the site refuses automated browsers too
    else bad.push(`${st} ${u}  (on ${links[u].join(', ')}, opened in browser)`);
  }
  if (blocked.length) { info.annotations.push({ type: 'warning', description: `Could not check (site blocks automated browsers): ${blocked.join(', ')}` }); console.log(`  could not check (blocks automated browsers): ${blocked.join(', ')}`); }
  console.log(`  checked ${urls.length} unique links on ${pages.length} pages (${walled.length} social links opened in a real browser)`);
  expect(bad, 'broken links').toEqual([]);
});

// ---------- Substack: every published post is on the site ----------
if (cfg.substack) {
  test('Substack feed shows every post', async ({ page, request }, info) => {
    test.skip(info.project.name !== 'laptop-1366', 'checked once');
    const pub = cfg.substack.publication.replace(/\/$/, '');
    const slug = (u) => (u.match(/\/p\/([^/?#]+)/) || [])[1];
    const rss = await (await request.get(pub + '/feed', { headers: { 'user-agent': UA } })).text();
    const rssSlugs = [...rss.matchAll(/<item>[\s\S]*?<link>([^<]+)<\/link>/g)].map((m) => slug(m[1])).filter(Boolean);
    expect(rssSlugs.length, 'RSS items').toBeGreaterThan(0);
    const all = new Set(rssSlugs);
    // Full archive, past the RSS feed's 20-post cap. Substack pages it with nextCursor.
    let cursor = '', pagesRead = 0;
    do {
      const r = await request.get(`${pub}/api/v1/archive?sort=new&limit=12${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, { headers: { 'user-agent': UA } });
      expect(r.ok(), `Substack archive API (HTTP ${r.status()})`).toBeTruthy();
      const body = await r.json();
      (body.posts || []).forEach((p) => all.add(p.slug));
      cursor = body.posts?.length ? body.nextCursor : '';
      pagesRead++;
    } while (cursor && pagesRead < 100);
    await page.goto(cfg.substack.page, { waitUntil: 'load' });
    const onSite = new Set((await page.$$eval('a[href]', (as) => as.map((a) => a.href))).map(slug).filter(Boolean));
    const missing = [...all].filter((s) => !onSite.has(s));
    console.log(`  Substack: ${rssSlugs.length} in RSS, ${all.size} in full archive, ${onSite.size} linked on ${cfg.substack.page}`);
    expect(missing, `posts missing from ${cfg.substack.page}`).toEqual([]);
  });
}

// ---------- quizzes start at question 1, scrolled to the top ----------
for (const q of cfg.quizzes || []) {
  for (const start of q.startButtons) {
    test(`quiz ${q.path} ${start} starts at question 1 at the top`, async ({ page }) => {
      await page.goto(q.path, { waitUntil: 'load' });
      if (q.beforeStart) await page.locator(q.beforeStart).first().click();
      const btn = page.locator(start).first();
      await btn.scrollIntoViewIfNeeded();
      await page.evaluate(() => window.scrollBy(0, 200));   // start from part-way down the page
      await btn.click();
      const counter = page.locator(q.counterSelector).first();
      await expect(counter).toHaveText(new RegExp(q.firstQuestionPattern));
      await expect.poll(() => page.evaluate(() => Math.round(window.scrollY)), { message: 'page scrolled to top' }).toBeLessThanOrEqual(2);
      if (q.answerSelector && q.nextSelector) {        // the next question also opens at the top
        await page.locator(q.answerSelector).first().click();
        await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
        await page.locator(q.nextSelector).first().click();
        await expect(counter).toHaveText(new RegExp(q.secondQuestionPattern || '\\b2 of'));
        await expect.poll(() => page.evaluate(() => Math.round(window.scrollY))).toBeLessThanOrEqual(2);
      }
    });
  }
}

// ---------- forms submit (to a fake test endpoint; nothing real is sent) ----------
const formPages = [...new Set([...(cfg.formPages || []), ...(cfg.scanAllPagesForForms === false ? [] : pages)])];
for (const path of formPages) {
  test(`forms on ${path} submit`, async ({ page }, info) => {
    test.skip(info.project.name !== 'laptop-1366' && !cfg.formsAtBothWidths, 'forms checked at laptop width');
    const sent = [];
    // Every non-GET request (Netlify Forms, functions, Supabase, anything) goes to this fake endpoint.
    await page.route('**/*', async (route) => {
      const r = route.request();
      if (r.method() === 'GET' || r.method() === 'HEAD' || r.method() === 'OPTIONS') return route.fallback();
      sent.push({ method: r.method(), url: r.url(), body: (r.postData() || '').slice(0, 500) });
      const html = r.resourceType() === 'document';
      return route.fulfill({ status: 200, contentType: html ? 'text/html' : 'application/json',
        headers: { 'access-control-allow-origin': '*' }, body: html ? '<!doctype html><title>Test endpoint</title><h1>Thanks (test endpoint)</h1>' : '{"ok":true,"success":true,"id":"e2e-test"}' });
    });
    await page.goto(path, { waitUntil: 'load' });
    await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => {});
    const skip = cfg.skipForms?.length ? `:not(${cfg.skipForms.join(',')})` : '';
    const count = await page.locator(`form${skip}`).count();
    let tested = 0; const problems = [];
    for (let i = 0; i < count; i++) {
      if (page.url() !== new URL(path, info.project.use.baseURL || process.env.BASE_URL).href && i > 0) await page.goto(path, { waitUntil: 'load' });
      const form = page.locator(`form${skip}`).nth(i);
      if (!(await form.isVisible().catch(() => false))) continue;
      const kind = await form.evaluate((f) => f.querySelector('input[type=password]') ? 'login' : (f.getAttribute('role') === 'search' || f.querySelector('input[type=search]')) ? 'search' : 'form');
      if (kind !== 'form') continue;   // never submit sign-in or search boxes
      const label = await form.evaluate((f) => f.getAttribute('name') || f.id || f.getAttribute('aria-label') || `form #${[...document.forms].indexOf(f) + 1}`);
      await form.evaluate((f) => {
        const set = (el, v) => { const proto = Object.getPrototypeOf(el); const d = Object.getOwnPropertyDescriptor(proto, 'value'); d?.set?.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); };
        const radios = new Set();
        for (const el of f.querySelectorAll('input, textarea, select')) {
          const n = (el.name || el.id || '').toLowerCase();
          if (el.disabled || el.type === 'hidden' || /bot-field|honeypot/.test(n) || el.closest('[hidden], .hidden, [style*="display:none"], [style*="display: none"]')) continue;
          if (el.tagName === 'SELECT') { const o = [...el.options].find((o) => o.value && !o.disabled); if (o) set(el, o.value); continue; }
          if (el.tagName === 'TEXTAREA') { set(el, 'Automated website test, please ignore.'); continue; }
          switch (el.type) {
            case 'checkbox': if (el.required || /consent|agree|terms|popia/.test(n)) { el.checked = true; el.dispatchEvent(new Event('change', { bubbles: true })); } break;
            case 'radio': if (!radios.has(el.name)) { radios.add(el.name); el.click(); } break;
            case 'email': set(el, 'e2e-test@example.com'); break;
            case 'tel': set(el, '0710000000'); break;
            case 'number': set(el, el.min || '1'); break;
            case 'date': set(el, '2027-01-15'); break;
            case 'time': set(el, '10:00'); break;
            case 'url': set(el, 'https://example.com'); break;
            case 'file': case 'submit': case 'button': case 'reset': case 'image': break;
            default: set(el, /mail/.test(n) ? 'e2e-test@example.com' : /phone|cell|tel|mobile/.test(n) ? '0710000000' : /surname|last/.test(n) ? 'Test' : 'E2E Test');
          }
        }
      });
      const invalid = await form.evaluate((f) => [...f.elements].filter((e) => e.willValidate && !e.checkValidity()).map((e) => `${e.name || e.id || e.type}: ${e.validationMessage}`));
      if (invalid.length) { problems.push(`${label}: test data rejected by browser validation (${invalid.join('; ')})`); continue; }
      const before = sent.length;
      const submit = form.locator('button[type=submit], input[type=submit], button:not([type])').last();
      await Promise.all([
        page.waitForLoadState('load').catch(() => {}),
        (await submit.count()) ? submit.click() : form.evaluate((f) => f.requestSubmit()),
      ]);
      await expect.poll(() => sent.length, { timeout: 8_000 }).toBeGreaterThan(before).catch(() => {});
      await page.waitForTimeout(1000);
      const local = (cfg.clientForms || []).find((c) => c.form === label || c.form === `#${label}`);
      if (local) {
        const ok = await page.locator(local.success).first().isVisible({ timeout: 8_000 }).catch(() => false)
          || await page.locator(local.success).first().waitFor({ state: 'visible', timeout: 8_000 }).then(() => true, () => false);
        if (ok) { tested++; info.annotations.push({ type: 'form', description: `${label} → result shown (${local.success})` }); }
        else problems.push(`${label}: no result shown after submit (expected ${local.success})`);
        continue;
      }
      if (sent.length === before) { problems.push(`${label}: pressing submit sent nothing`); continue; }
      const err = await page.locator('[role="alert"], .error, .form-error, [class*="error" i]:not(html):not(body)').filter({ hasText: /\S/ }).evaluateAll((els) => els.filter((e) => e.offsetParent).map((e) => e.textContent.trim().slice(0, 120)));
      if (err.length) problems.push(`${label}: error shown after submit: ${err.join(' | ')}`);
      else tested++;
      info.annotations.push({ type: 'form', description: `${label} → ${sent.slice(before).map((s) => `${s.method} ${s.url}`).join(', ')}` });
    }
    console.log(`  ${path}: ${tested} form(s) submitted to the test endpoint`);
    expect(problems, `forms on ${path}`).toEqual([]);
  });
}
