// node qa/portal-check.mjs [routes|journeys|all]   (server must be running on :4321)
// Visits every portal route at phone, tablet and desktop widths, saves screenshots to qa/portal/,
// checks for page errors, failed requests and sideways overflow, then runs the main journeys.
// Run npm ci in this prototype folder; use installed Chrome or PUPPETEER_EXECUTABLE_PATH.
import puppeteer from 'puppeteer-core';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const mode = process.argv[2] || 'all';
const BASE = (process.env.BASE_URL || 'http://localhost:4321') + '/portal.html';
const SIZES = [[1440, 900], [820, 1180], [390, 844]];
const ROUTES = [
  ['home', '#/home'], ['approvals', '#/approvals'], ['approvals-focus', '#/approvals/hotel'], ['family', '#/family'], ['family-member', '#/family/aarav'], ['family-invite', '#/family/invite'],
  ['connections', '#/connections'], ['connections-groups', '#/connections/groups'], ['vault', '#/vault'], ['vault-item', '#/vault/sls-aarav'], ['vault-add', '#/vault/add'],
  ['check', '#/vault/check/sls-aarav'], ['automations', '#/automations'], ['automations-add', '#/automations/add'], ['settings', '#/settings'],
  ['week', '#/p/week'], ['week-item', '#/p/week/tue-swim'], ['school-aarav', '#/p/school/aarav'], ['school-ethan', '#/p/school/ethan'], ['trip', '#/p/trip/penang'], ['missing', '#/nope'],
];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const browser = await puppeteer.launch({ ...(process.env.PUPPETEER_EXECUTABLE_PATH ? { executablePath: process.env.PUPPETEER_EXECUTABLE_PATH } : { channel: 'chrome' }), headless: 'new', args: ['--hide-scrollbars'] });
const page = await browser.newPage();
const errs = [];
page.on('pageerror', e => errs.push('pageerror: ' + e.message));
page.on('console', m => { if (m.type() === 'error') errs.push('console: ' + m.text()); });
page.on('requestfailed', r => { if (!r.url().includes('/__events')) errs.push('request failed: ' + r.url()); });
const out = (...p) => { const f = path.join(here, 'portal', ...p); mkdirSync(path.dirname(f), { recursive: true }); return f; };
async function fresh(w, h, viewer = 'maya') {
  await page.setViewport({ width: w, height: h, deviceScaleFactor: 1 });
  await page.goto(BASE + '#/home', { waitUntil: 'load' });
  await page.evaluate(v => { localStorage.clear(); localStorage.setItem('otie-portal-demo-v1', JSON.stringify({ viewer: v })); }, viewer);
  await page.goto(BASE + '#/home', { waitUntil: 'load' });
  await page.reload({ waitUntil: 'load' });
  await sleep(1400);
}
const nav = async (hash, wait = 1300) => { await page.evaluate(h => { location.hash = h; }, hash); await sleep(wait); };
const state = () => page.evaluate(() => JSON.parse(localStorage.getItem('otie-portal-demo-v1')));
const report = { overflow: [], checks: [] };
const ok = (name, cond, extra = '') => report.checks.push(`${cond ? 'PASS' : 'FAIL'} ${name}${extra ? ' · ' + extra : ''}`);

if (mode === 'all' || mode === 'routes') {
  for (const [w, h] of SIZES) {
    await fresh(w, h);
    for (const [name, hash] of ROUTES) {
      await nav(hash);
      const ov = await page.evaluate(() => { const d = document.documentElement; const wide = [...document.querySelectorAll('body *')].filter(e => { const r = e.getBoundingClientRect(); return r.right > innerWidth + 1 && getComputedStyle(e).position !== 'fixed' && !e.closest('.wk-scroll,.seg,.daytabs,[style*="overflow-x"],.drawer,.proto'); }).slice(0, 3).map(e => e.className || e.tagName); return { sw: d.scrollWidth, iw: innerWidth, wide }; });
      if (ov.sw > ov.iw + 1 || ov.wide.length) report.overflow.push(`${w}px ${name}: scrollWidth ${ov.sw} > ${ov.iw} ${ov.wide.join(', ')}`);
      await page.screenshot({ path: out(String(w), name + '.png') });
      await page.keyboard.press('Escape'); await sleep(250);
    }
  }
  // signed-out, child and outsider views
  for (const [viewer, hash, name] of [['out', '#/p/week', 'gate-signin'], ['stranger', '#/p/trip/penang', 'gate-private'], ['aarav', '#/vault', 'gate-parents'], ['aarav', '#/p/school/aarav', 'child-school'], ['aarav', '#/home', 'child-home']]) {
    await fresh(1440, 900, viewer); await nav(hash);
    await page.screenshot({ path: out('views', name + '.png') });
  }
}

if (mode === 'all' || mode === 'journeys') {
  for (const [w, h] of [[1440, 900], [390, 844]]) {
    // 1 · Home -> approval -> trip booked
    await fresh(w, h);
    await page.click('[data-c="waiting"] [data-act="approve"][data-id="hotel"]');
    await sleep(2300);
    let s = await state();
    ok(`${w} home approve hotel`, s.approvals.find(a => a.id === 'hotel').status === 'done' && s.trips.penang.bookings.find(b => b.id === 'hotel').status === 'booked');
    await nav('#/p/trip/penang');
    ok(`${w} trip shows hotel booked`, await page.$eval('[data-c="trip"]', el => el.textContent.includes('PNG-55821')));
    await page.screenshot({ path: out('journeys', `${w}-1-trip-booked.png`) });
    // trip Book -> approvals -> yes -> booked
    await page.click('[data-act="trip-book"][data-id="hill"]'); await sleep(1500);
    ok(`${w} trip book opens approvals`, (await page.evaluate(() => location.hash)) === '#/approvals/hill');
    await sleep(1200); await page.$eval('#ap-hill [data-act="approve"]', el => el.click());
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('otie-portal-demo-v1')).trips.penang.days[1].items.find(i => i.id === 'hill').status === 'booked', { timeout: 15000 });
    s = await state();
    ok(`${w} funicular booked`, s.trips.penang.days[1].items.find(i => i.id === 'hill').status === 'booked');

    // 2 · Family Week handover -> owner colour update
    await fresh(w, h);
    await nav('#/p/week/tue-swim');
    await page.click('#drawer [type=submit][form="ho"]'); await sleep(900);
    s = await state();
    ok(`${w} handover ask sent to Arjun`, s.requests.some(r => r.item === 'tue-swim' && r.to === 'arjun' && r.state === 'waiting'));
    await page.click('#drawer [data-act="viewer-as"]'); await sleep(1500);
    await page.click('[data-c="requests"] [data-act="req-accept"]'); await sleep(900);
    s = await state();
    const swim = s.week.find(i => i.id === 'tue-swim');
    ok(`${w} Arjun took it, was Maya's`, swim.owner === 'arjun' && swim.was === 'maya');
    await nav('#/p/week');
    const [col, arjun] = await page.evaluate(() => { const el = [...document.querySelectorAll('.wk-it[data-id="tue-swim"]')].find(e => e.offsetParent); return [el ? getComputedStyle(el).getPropertyValue('--c').trim() : '', getComputedStyle(document.documentElement).getPropertyValue('--p-arjun').trim()]; });
    ok(`${w} week card uses Arjun's colour`, !!col && col.toLowerCase() === arjun.toLowerCase(), col);
    await page.screenshot({ path: out('journeys', `${w}-2-week-handover.png`) });

    // 3 · School login check -> refresh
    await fresh(w, h);
    await nav('#/p/school/aarav');
    ok(`${w} school shows stale banner`, await page.$eval('[data-c="school"]', el => el.textContent.includes('waiting for a Singpass check')));
    await page.click('[data-c="school"] a[href="#/vault/check/sls-aarav"]'); await sleep(1400);
    await page.screenshot({ path: out('journeys', `${w}-3a-check-waiting.png`) });
    await page.click('[data-act="check-open"]'); await sleep(5000);
    s = await state();
    ok(`${w} check done`, s.check['sls-aarav'] === 'done' && s.school.aarav.checked);
    await page.screenshot({ path: out('journeys', `${w}-3b-check-done.png`) });
    await page.click('[data-c="check"] a.b.dark'); await sleep(1400);
    ok(`${w} school refreshed with new items`, await page.$eval('[data-c="school"]', el => el.textContent.includes('History source work') && !el.textContent.includes('waiting for a Singpass check')));
    await page.screenshot({ path: out('journeys', `${w}-3c-school-fresh.png`) });

    // 4 · Personality and colour carry across the portal
    await fresh(w, h);
    await nav('#/settings');
    await page.click('[data-act="talk"][data-id="warm"]'); await sleep(900);
    ok(`${w} otter changes to warm`, (await page.$eval('#otie', el => el.src)).includes('otie-warm'));
    // bring the swatch into view first: on phones it can sit under the fixed tab bar, where a tap lands on the bar
    await page.$eval('[data-act="colour"][data-who="maya"][data-hex="#E58C75"]', el => el.scrollIntoView({ block: 'center' }));
    await page.click('[data-act="colour"][data-who="maya"][data-hex="#E58C75"]'); await sleep(500);
    await nav('#/home');
    ok(`${w} home otter keeps warm`, (await page.$eval('#otie', el => el.src)).includes('otie-warm'));
    const pm = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--p-maya').trim());
    ok(`${w} Maya is coral everywhere`, pm.toLowerCase() === '#e58c75', pm);
    await nav('#/p/week');
    await page.screenshot({ path: out('journeys', `${w}-4-colour-coral.png`) });

    // 5 · Keyboard: drawer focus, Escape closes and returns
    await fresh(w, h);
    await nav('#/vault');
    await page.focus('[data-act="vault-open"][data-id="sls-aarav"]');
    await page.keyboard.press('Enter'); await sleep(900);
    ok(`${w} drawer opens with focus inside`, await page.evaluate(() => !document.querySelector('#drawer').hidden && document.querySelector('#drawer').contains(document.activeElement)));
    for (let i = 0; i < 12; i++) await page.keyboard.press('Tab');
    ok(`${w} focus stays in the drawer`, await page.evaluate(() => document.querySelector('#drawer').contains(document.activeElement)));
    await page.keyboard.press('Escape'); await sleep(900);
    ok(`${w} Escape closes the drawer and returns focus`, await page.evaluate(() => document.querySelector('#drawer').hidden && location.hash === '#/vault' && document.activeElement?.dataset.id === 'sls-aarav'));
  }
  // 6 · Reduced motion: every route still renders without errors
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  await fresh(1440, 900);
  const before = errs.length;
  for (const [, hash] of ROUTES) await nav(hash, 500);
  ok('reduced motion: all routes render', errs.length === before, `${errs.length - before} errors`);
  await page.screenshot({ path: out('journeys', 'reduced-motion-trip.png') });
}

if (mode === 'all' || mode === 'forms') {
  await fresh(1440, 900);
  // Vault add: empty submit shows errors, demo password + fields saves
  await nav('#/vault/add');
  await page.click('#drawer [type=submit]'); await sleep(300);
  ok('vault add: empty form is stopped', await page.evaluate(() => document.querySelectorAll('#vf .fld.bad').length >= 2 && document.activeElement?.id === 'vf-site'));
  await page.select('#vf-site', 'Toddle'); await page.type('#vf-login', 'ethan.t');
  await page.click('[data-act="demo-secret"]'); await sleep(800);
  await page.click('#drawer [type=submit]'); await sleep(1000);
  let s = await state();
  ok('vault add: saved with demo secret only', s.vault.items.some(i => i.site === 'Toddle' && i.login === 'ethan.t') && !JSON.stringify(s).includes('Rainbow'));
  // Family invite: validation then link
  await nav('#/family/invite');
  await page.click('#drawer [type=submit]'); await sleep(300);
  ok('invite: empty name and age are stopped', await page.evaluate(() => document.querySelectorAll('#ivf .fld.bad').length === 2));
  await page.type('#iv-name', 'Anya'); await page.type('#iv-age', '11');
  await page.click('#drawer [type=submit]'); await sleep(800);
  ok('invite: link made', await page.evaluate(() => document.querySelector('#drawer .linkbox')?.textContent.startsWith('heyotie.com/join/')));
  await page.keyboard.press('Escape'); await sleep(700);
  // Automations: add from a suggestion, toggle, remove with undo
  await nav('#/automations');
  await page.click('[data-act="auto-add-s"][data-id="s1"]'); await sleep(600);
  s = await state();
  ok('automation added from suggestion', s.automations.some(a => a.name === 'Pickup gaps, the night before'));
  await page.click('[data-act="auto-tg"][data-id="a4"]'); await sleep(700);
  s = await state();
  ok('automation toggled off', s.automations.find(a => a.id === 'a4').on === false);
  // Settings: delete needs DELETE typed
  await nav('#/settings');
  await page.click('[data-act="delete"]'); await sleep(400);
  ok('delete: confirm stays disabled until DELETE', await page.evaluate(() => document.querySelector('#dlg [data-r="1"]').disabled && document.activeElement?.id === 'dlgIn'));
  await page.type('#dlgIn', 'delete'); await sleep(100);
  ok('delete: enabled after typing', await page.evaluate(() => !document.querySelector('#dlg [data-r="1"]').disabled));
  await page.keyboard.press('Escape'); await sleep(300);
  ok('delete: Escape cancels', await page.evaluate(() => document.querySelector('#dlg').hidden && !JSON.parse(localStorage.getItem('otie-portal-demo-v1')).gone.maya));
  // Connections: remove account through the confirm dialog
  await nav('#/connections'); await sleep(900);
  await page.click('[data-act="remove-acct"][data-id="m1"]'); await sleep(400);
  await page.click('#dlg [data-r="1"]'); await sleep(500);
  s = await state();
  ok('connections: account removed after confirm', !s.connections.maya.accounts.some(a => a.id === 'm1'));
}

await browser.close();
console.log(JSON.stringify({ ...report, errors: [...new Set(errs)] }, null, 1));

if (report.checks.some(c => c.startsWith('FAIL')) || report.overflow.length || errs.length) process.exitCode = 1;
