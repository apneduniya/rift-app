// node qa/layout-polish/make-review.mjs   (after layout-check.mjs shots; server on :4321)
// Builds a few small JPEG review sheets in qa/layout-polish/review/ from the raw captures in before/ and after/,
// which stay out of git.
import puppeteer from 'puppeteer-core';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const U = p => (process.env.BASE_URL || 'http://localhost:4321') + '/qa/layout-polish/' + p;
mkdirSync(path.join(here, 'review'), { recursive: true });
const browser = await puppeteer.launch({ ...(process.env.PUPPETEER_EXECUTABLE_PATH ? { executablePath: process.env.PUPPETEER_EXECUTABLE_PATH } : { channel: 'chrome' }), headless: 'new' });
const page = await browser.newPage();
// tiles: [label, image, crop height in source px or 0 for all]; cols: tiles per row; tw: tile width
async function sheet(name, title, tiles, cols, tw) {
  const html = `<style>body{margin:0;padding:18px;background:#E9E7E2;font:600 15px/1.3 Inter,system-ui,sans-serif;color:#1C1917;width:max-content}
    h1{font-size:18px;margin:0 0 12px}.g{display:grid;grid-template-columns:repeat(${cols},${tw}px);gap:16px;align-items:start}
    figure{margin:0}figcaption{margin:0 0 6px}.c{overflow:hidden;border-radius:8px;box-shadow:0 1px 3px rgba(0,0,0,.15);background:#fff}img{display:block;width:100%}</style>
    <h1>${title}</h1><div class="g">${tiles.map(([l, src, crop]) => `<figure><figcaption>${l}</figcaption><div class="c" ${crop ? `data-crop="${crop}"` : ''}><img src="${U(src)}"></div></figure>`).join('')}</div>`;
  await page.setViewport({ width: 400, height: 300, deviceScaleFactor: 1 });
  await page.setContent(html, { waitUntil: 'load' });
  await page.evaluate(() => Promise.all([...document.images].map(i => i.decode().catch(() => {}))));
  await page.evaluate(() => document.querySelectorAll('.c[data-crop]').forEach(c => { const img = c.querySelector('img'); c.style.height = (c.dataset.crop * img.clientWidth / img.naturalWidth) + 'px'; }));
  const el = await page.$('body');
  await el.screenshot({ path: path.join(here, 'review', name), type: 'jpeg', quality: 70 });
}
await sheet('school-1440-before-after.jpg', 'School · Aarav at 1440: before and after', [['Before', 'before/1440/school-aarav.png', 1400], ['After', 'after/1440/school-aarav.jpg', 1400]], 2, 720);
await sheet('message-all-widths.jpg', "Otie's message while visible (warm voice, longest lines)", [
  ['1920 · arrival', 'after/1920/warm-school-arrival.jpg', 330], ['1440 · arrival', 'after/1440/warm-school-arrival.jpg', 330],
  ['1440 · action: remove account', 'after/1440/warm-connections-remove.jpg', 330], ['1440 · made-up extreme line', 'after/1440/school-aarav-extreme-line.jpg', 420],
  ['820 · arrival', 'after/820/warm-school-arrival.jpg', 420], ['820 · action: Refresh', 'after/820/warm-school-refresh.jpg', 420],
  ['390 · arrival', 'after/390/warm-school-arrival.jpg', 420], ['390 · action: remove account', 'after/390/warm-connections-remove.jpg', 420]], 2, 700);
await sheet('pages-1440-after.jpg', 'Two-column pages at 1440 after (paired card rows)', [
  ['Home', 'after/1440/home.jpg', 1200], ['Connections', 'after/1440/connections.jpg', 1100], ['Vault', 'after/1440/vault.jpg', 1200],
  ['Trip', 'after/1440/trip.jpg', 1350], ['Settings', 'after/1440/settings.jpg', 1150], ['Family', 'after/1440/family.jpg', 1100]], 3, 520);
await sheet('narrow-after.jpg', 'Tablet 820 and phone 390 after (one column, message row in the head)', [
  ['820 Home', 'after/820/home.jpg', 1180], ['820 Connections', 'after/820/connections.jpg', 1180], ['390 Home', 'after/390/home.jpg', 844],
  ['390 Trip', 'after/390/trip.jpg', 844], ['390 Week', 'after/390/week.jpg', 844], ['390 Settings', 'after/390/settings.jpg', 844]], 6, 300);
await browser.close();
console.log('review sheets written');
