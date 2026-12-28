// Read-only runtime check. No traces, screenshots, assertions containing
// portfolio values, or relaying browser output to the public audit.
import { pathToFileURL } from 'node:url';
import { chromium } from '@playwright/test';

const money = value => '¥' + value.toLocaleString('en-US', {
  minimumFractionDigits: 2, maximumFractionDigits: 2,
});

export async function inspectPreview(page, origin) {
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) return 'failed';
  let stage = 'failed';
  try {
    page.setDefaultTimeout(8500);
    const endpoint = origin + '/api/v1/portfolio/local-baseline';
    let empty;
    for (const path of ['/investment#scenarios', '/portfolio']) {
      stage = 'failed';
      const [response] = await Promise.all([
        page.waitForResponse(r => r.url() === endpoint),
        // Rechecking a failed deep link must reload its data, even if the hash is unchanged.
        page.url() === origin + path ? page.reload({waitUntil:'domcontentloaded'}) :
          page.goto(origin + path, {waitUntil:'domcontentloaded'}),
      ]);
      const desk = path.startsWith('/investment');
      const root = desk ? '#scenarios[open] > summary' : 'a[href="/investment#scenarios"]';
      await page.locator(root).first().waitFor();
      stage = 'snapshotFailed';
      const missing = response.status() === 204;
      if (empty !== undefined && empty !== missing) return stage;
      empty = missing;
      if (empty) continue;
      if (response.status() !== 200 || !response.headers()['cache-control']?.includes('no-store')) return stage;
      const snapshot = await response.json();
      const card = page.getByRole('region', {name:/^(我的持仓快照|My holdings snapshot)$/});
      // The open scenario form mounts only after the snapshot request has resolved.
      if (desk && !(await card.isVisible())) return stage;
      await card.waitFor();
      const visible = await card.innerText();
      const total = snapshot.positions.reduce((sum, row) => sum + row.value, snapshot.cash);
      if (!visible.includes(money(total)) || !visible.includes(money(snapshot.cash)) ||
          snapshot.positions.some(row => !visible.includes(row.code) || !visible.includes(money(row.value)))) return stage;
      if (desk) {
        await page.locator('#risk-review').waitFor();
        const fields = page.locator('#scenarios form');
        const labels = [/^(基金一市值|Fund A value)$/, /^(基金二市值|Fund B value)$/, /^(沪深股票市值|A-share value)$/];
        for (const [i,label] of labels.entries()) {
          const value = await fields.getByLabel(label).inputValue();
          if (!value || Number(value) !== snapshot.positions[i].value) return stage;
        }
      }
    }
    return empty ? 'unconfigured' : 'passed';
  } catch {
    return stage;
  }
}

async function run(origin) {
  const channels = process.env.DSA_INVESTMENT_BROWSER ? [process.env.DSA_INVESTMENT_BROWSER] :
    [undefined, 'chrome', 'msedge'];
  for (const channel of channels) {
    const browser = await chromium.launch({channel, headless:true}).catch(() => null);
    if (!browser) continue;
    try {
      const page = await browser.newPage({serviceWorkers:'block', acceptDownloads:false});
      await page.route('**/*', route => {
        const req = route.request();
        return req.method() === 'GET' && new URL(req.url()).origin === origin
          ? route.continue() : route.abort();
      });
      return await inspectPreview(page, origin);
    } finally {
      await browser.close();
    }
  }
  return 'unavailable';
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  console.log(await run(process.argv[2]).catch(() => 'failed'));
}
