#!/usr/bin/env node
/*
 * Capture the Velxio Local UI screenshots used by README.md.
 *
 * Usage:
 *   node scripts/capture-screenshots.cjs [baseUrl] [outDir]
 *
 * Defaults: http://127.0.0.1:3080  and  docs/screenshots
 * Needs Playwright with Chromium:  npm i playwright && npx playwright install chromium
 */
const path = require('path');
const fs = require('fs');
const { chromium } = require('playwright');

const BASE = (process.argv[2] || 'http://127.0.0.1:3080').replace(/\/+$/, '');
const OUT = path.resolve(process.argv[3] || path.join(__dirname, '..', 'docs', 'screenshots'));

async function dismissDialogs(page) {
  // News dialog, then the "Start a new project" dialog can open after it.
  let empty = 0;
  for (let round = 0; round < 15 && empty < 4; round++) {
    let clicked = false;
    for (const label of ['Got it', 'Cancel', 'Close']) {
      const btn = page.getByRole('button', { name: label, exact: true });
      if ((await btn.count()) && (await btn.first().isVisible().catch(() => false))) {
        await btn.first().click({ timeout: 3000 }).catch(() => {});
        clicked = true;
        await page.waitForTimeout(700);
        break;
      }
    }
    if (!clicked) {
      empty += 1;
      await page.waitForTimeout(500);
    } else {
      empty = 0;
    }
  }
}

async function shot(page, name) {
  const file = path.join(OUT, `${name}.png`);
  await page.screenshot({ path: file });
  console.log(`[screenshots] wrote ${file}`);
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  page.setDefaultTimeout(45000);

  // 1. Editor with a running example (blink-led).
  await page.goto(`${BASE}/example/blink-led`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.add-component-btn', { timeout: 30000 });
  await dismissDialogs(page);
  await page.waitForTimeout(2000);
  await shot(page, 'editor');

  // 2. Local panel (Status tab).
  const localBtn = page.getByRole('button', { name: /Local/ }).first();
  await localBtn.click();
  await page.waitForTimeout(1500);
  await shot(page, 'local-panel');
  const closePanel = page.locator('button', { hasText: '×' }).first();
  if (await closePanel.count()) await closePanel.click().catch(() => {});
  await page.waitForTimeout(300);

  // 3. Component picker.
  await page.locator('.add-component-btn').first().click();
  await page.waitForSelector('.component-picker-modal', { timeout: 15000 });
  await page.waitForTimeout(800);
  await shot(page, 'component-picker');
  const pclose = page.locator('.component-picker-close').first();
  if (await pclose.count()) await pclose.click().catch(() => {});

  // 4. Examples gallery.
  await page.goto(`${BASE}/examples`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2500);
  await dismissDialogs(page);
  await shot(page, 'examples');

  // 5. New project picker (boards + starter templates).
  await page.goto(`${BASE}/editor`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.add-component-btn', { timeout: 30000 });
  await dismissDialogs(page);
  const newWs = page.getByRole('button', { name: /New workspace/i }).first();
  if (await newWs.count()) {
    await newWs.click().catch(() => {});
    await page.waitForTimeout(1200);
  }
  await shot(page, 'new-project');

  await browser.close();
  console.log('[screenshots] done');
})().catch((err) => {
  console.error('[screenshots] failed:', err);
  process.exit(1);
});
