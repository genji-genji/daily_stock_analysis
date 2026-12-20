import { expect, test } from '@playwright/test';

// Opt in only against a local preview with an existing quality_value run.
const origin = process.env.DSA_INVESTMENT_PREVIEW;
test.skip(!origin, 'Requires a local investment preview with screening history.');
test.use({
  viewport: { width: 390, height: 844 },
  channel: process.env.DSA_INVESTMENT_BROWSER || undefined,
  video: 'off', screenshot: 'off', trace: 'off',
});

test('mobile candidate to disclosures, local note and due review', async ({ page }) => {
  test.setTimeout(120000);
  const url = new URL('/investment', origin);
  expect(url.hostname).toBe('127.0.0.1');
  await page.goto(url.href);
  const candidate = page.getByRole('button', { name: /· (?:sh|sz)?[036][0-9]{5}/i }).first();
  await expect(candidate).toBeVisible({timeout: 15000});
  await candidate.click();
  const chart = page.getByRole('img', {name:'收盘价走势'});
  await expect(chart).toBeVisible({timeout: 35000});
  await expect(chart).toBeInViewport();
  await page.getByRole('button', {name:'查询财报与估值'}).click();
  await expect(page.getByText(/年报公告/).first()).toBeVisible({timeout: 50000});
  await expect(page.getByText(/历史分位/)).toBeVisible();
  await page.getByLabel('关注理由').fill('本地自动测试记录');
  await page.getByLabel('失效条件').fill('测试条件');
  await page.getByLabel('复核日期').fill('2020-01-01');
  await page.getByRole('button', {name:'保存记录'}).click();
  await expect(page.getByText('已保存')).toBeVisible();
  for (const width of [390, 320, 768]) {
    await page.setViewportSize({width, height: 844});
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  await page.setViewportSize({width:390, height:844});
  await page.reload();
  await expect(page.getByText(/到期复核/)).toBeVisible();
  await page.getByText('本地自动测试记录').click();
  await expect(page.getByLabel('失效条件')).toHaveValue('测试条件');
  await expect(page.getByLabel('关注理由')).toBeInViewport();
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', {name:'删除记录'}).click();
  await expect(page.getByText('已删除')).toBeVisible();
});
