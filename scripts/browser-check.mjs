#!/usr/bin/env node
/**
 * Real-browser verification: pipeline drag-and-drop with actual pointer input,
 * plus responsive overflow checks at tablet and phone widths.
 *
 * Playwright is not a project dependency (it downloads its own browser build),
 * so install it once before running:
 *
 *   npm i -D playwright && npx playwright install chromium
 *   node scripts/browser-check.mjs [webBaseUrl] [email] [password]
 *
 * The dev/staging web server and API must both be running.
 */
import { chromium } from 'playwright';

const BASE = process.argv[2] ?? process.env.WEB_URL ?? 'http://127.0.0.1:5173';
const EMAIL = process.argv[3] ?? process.env.CHECK_EMAIL ?? 'staging@gridtest.dev';
const PASSWORD = process.argv[4] ?? process.env.CHECK_PASSWORD ?? 'Staging12345';

const results = [];
const check = (label, pass, detail) => {
  results.push({ label, pass: !!pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`);
};

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await context.newPage();
const consoleErrors = [];
page.on('console', (message) => {
  if (message.type() === 'error') consoleErrors.push(message.text().slice(0, 200));
});
page.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message.slice(0, 200)}`));

// ------------------------------------------------------------------- sign in
await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
await page.fill('#email', EMAIL);
await page.fill('#password', PASSWORD);
await page.click('button[type="submit"]');
await page.waitForURL(/dashboard|onboarding/, { timeout: 30_000 });
check('browser sign-in reaches the app', true, page.url().replace(BASE, ''));

// ------------------------------------------------------------------ pipeline
await page.goto(`${BASE}/pipeline`, { waitUntil: 'networkidle' });
await page.waitForSelector('div[draggable="true"]', { timeout: 20_000 });

const columns = page.locator('div.w-\\[292px\\]');
const columnCount = await columns.count();
check('pipeline renders its stage columns', columnCount >= 3, `${columnCount} columns`);

const readPipeline = () =>
  page.evaluate(async () => {
    const response = await fetch('/api/pipeline', { credentials: 'include' });
    const body = await response.json();
    return body.stages.map((stage) => ({ key: stage.key, name: stage.name, ids: stage.leads.map((lead) => lead.id) }));
  });

const before = await readPipeline();
const sourceStage = before.find((stage) => stage.ids.length > 0);
const targetStage = before.find((stage) => stage.key !== sourceStage?.key && stage.ids.length === 0) ?? before.find((stage) => stage.key !== sourceStage?.key);
check('a saved lead is present to drag', !!sourceStage && !!targetStage, `${sourceStage?.name} → ${targetStage?.name}`);

const card = page.locator(`div[draggable="true"]:has(a[href="/leads/${sourceStage.ids[0]}"])`).first();
const targetColumn = columns.nth(before.findIndex((stage) => stage.key === targetStage.key));
await card.scrollIntoViewIfNeeded();
const cardBox = await card.boundingBox();
const targetBox = await targetColumn.boundingBox();

// Real pointer drag: press on the card, move in steps across the board, release.
await page.mouse.move(cardBox.x + cardBox.width / 2, cardBox.y + cardBox.height / 2);
await page.mouse.down();
await page.mouse.move(cardBox.x + cardBox.width / 2 + 20, cardBox.y + cardBox.height / 2 + 10, { steps: 5 });
await page.mouse.move(targetBox.x + targetBox.width / 2, targetBox.y + 120, { steps: 25 });
await page.mouse.move(targetBox.x + targetBox.width / 2, targetBox.y + 130, { steps: 5 });
await page.mouse.up();

await page.waitForTimeout(2500);
const after = await readPipeline();
const movedInto = after.find((stage) => stage.key === targetStage.key);
const stillInSource = after.find((stage) => stage.key === sourceStage.key);
check(
  'pointer drag persists the stage change on the server',
  movedInto?.ids.includes(sourceStage.ids[0]) && !stillInSource?.ids.includes(sourceStage.ids[0]),
  `now in ${movedInto?.name}`,
);

const cardNowInTarget = await targetColumn.locator(`a[href="/leads/${sourceStage.ids[0]}"]`).count();
check('dragged card is rendered in the new column', cardNowInTarget === 1);

const activity = await page.evaluate(async (leadId) => {
  const response = await fetch(`/api/leads/${leadId}`, { credentials: 'include' });
  const body = await response.json();
  return (body.activities ?? []).map((row) => row.type ?? row.action);
}, sourceStage.ids[0]);
check('stage change leaves an activity record', activity.includes('STAGE_CHANGED') || activity.some((type) => String(type).includes('STAGE')), activity.slice(0, 4).join(','));

// Put the lead back so repeated runs stay deterministic.
await page.evaluate(
  async ([leadId, stageKey]) => {
    await fetch(`/api/leads/${leadId}`, {
      method: 'PATCH',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ stageKey }),
    });
  },
  [sourceStage.ids[0], sourceStage.key],
);

// -------------------------------------------------------------- responsiveness
const routes = ['/dashboard', '/leads', '/pipeline', '/contacts', '/campaigns', '/credits', '/settings'];
for (const [label, width, height] of [
  ['tablet', 820, 1180],
  ['phone', 390, 844],
]) {
  await page.setViewportSize({ width, height });
  for (const route of routes) {
    await page.goto(`${BASE}${route}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(400);
    const metrics = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }));
    check(`${label} ${route} has no page-level horizontal overflow`, metrics.scrollWidth <= metrics.innerWidth + 1, `${metrics.scrollWidth}px / ${metrics.innerWidth}px`);
  }
}

check('no console errors during the walkthrough', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | '));

await browser.close();
const failed = results.filter((row) => !row.pass);
console.log(`\n${results.length - failed.length}/${results.length} browser checks passed`);
process.exit(failed.length === 0 ? 0 : 1);
