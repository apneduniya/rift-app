// node qa/check.mjs [w] [h]   (server must be running on :4321)
// Plays each screen's demo clicks in headless Chrome, saves a screenshot per screen, and reports page errors.
// Run npm ci in this prototype folder; use installed Chrome or PUPPETEER_EXECUTABLE_PATH.
import puppeteer from 'puppeteer-core';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const [w, h] = [Number(process.argv[2]) || 1440, Number(process.argv[3]) || 900];
const base = (process.env.BASE_URL || 'http://localhost:4321') + '/';
const browser = await puppeteer.launch({ ...(process.env.PUPPETEER_EXECUTABLE_PATH ? { executablePath: process.env.PUPPETEER_EXECUTABLE_PATH } : { channel: 'chrome' }), headless: 'new', args: ['--hide-scrollbars'] });
const page = await browser.newPage();
await page.setViewport({ width: w, height: h, deviceScaleFactor: 1 });
const errs = [];
page.on('pageerror', e => errs.push('pageerror: ' + e.message));
page.on('console', m => { if (m.type() === 'error') errs.push('console: ' + m.text()); });
page.on('requestfailed', r => errs.push('request failed: ' + r.url()));

const shots = [['0-start', '?step=1', 1800]];
for (let i = 1; i <= 5; i++) shots.push([`${i}-played`, `?step=${i}&play=step`, 900]);
for (const [name, q, settle] of shots) {
  await page.goto(base + q, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__done === true, { timeout: 20000 });
  await new Promise(r => setTimeout(r, settle));
  await page.screenshot({ path: path.join(here, `${name}-${w}x${h}.png`) });
}
const edit = await page.evaluate(async () => (await fetch('/__edit', { method: 'POST', body: JSON.stringify({ key: 's1.title', text: 'Start your family space' }) })).text());
await browser.close();
console.log(`shots saved to ${here} | edit endpoint: ${edit} | ${errs.length ? errs.join(' ; ') : 'no page errors'}`);
