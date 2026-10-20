// node qa/layout-polish/layout-check.mjs [shots]   (server must be running on :4321)
// Geometry checks for the two layout fixes, measured on the rendered page (not on CSS rules):
//  1. Otie's message, while it is visible: never overlaps the title, subtitle, buttons or Otie, stays inside the
//     head above its line, never sticks out sideways, and showing or hiding it leaves the head height and the
//     page position unchanged. Covers route-arrival lines, real action feedback and the longest lines.
//  2. Cards: on two columns, cards that sit side by side share their top and bottom edges (a card that spans two
//     rows lines up with the first and last card beside it), gutters are 24px, and one column keeps reading order.
// Writes qa/layout-polish/after/results.json and, with "shots", review captures to qa/layout-polish/after/.
import puppeteer from 'puppeteer-core';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const SHOTS = process.argv.includes('shots');
const BASE = (process.env.BASE_URL || 'http://localhost:4321') + '/portal.html';
// sizes=1200x800,1280x800 checks only those widths (routes and actions), e.g. the 1100-1279 band between layouts
const SIZE_ARG = process.argv.find(a => a.startsWith('sizes='));
const SIZES = SIZE_ARG ? SIZE_ARG.slice(6).split(',').map(s => s.split('x').map(Number)) : [[1440, 900], [1920, 1080], [820, 1180], [390, 844]];
const ROUTES = [['home', '#/home'], ['approvals', '#/approvals'], ['family', '#/family'], ['connections', '#/connections'], ['vault', '#/vault'],
  ['check', '#/vault/check/sls-aarav'], ['automations', '#/automations'], ['settings', '#/settings'], ['week', '#/p/week'],
  ['school-aarav', '#/p/school/aarav'], ['school-ethan', '#/p/school/ethan'], ['trip', '#/p/trip/penang']];
// longest real line in the portal (warm voice, Connections remove) and a made-up line far longer than any real one
const LONGEST = "Done. I've stopped reading maya.work@example.com and I'm deleting what I read from it.";
const EXTREME = 'This is a much longer test message than Otie ever sends, written to prove that a long line wraps inside its own space and never covers the title, the buttons or the page below.';
const ORDER_1COL = { home: ['requests', 'waiting', 'today', 'pages', 'did'], connections: ['accounts', 'plan', 'wa', 'plans'] };

const sleep = ms => new Promise(r => setTimeout(r, ms));
const browser = await puppeteer.launch({ ...(process.env.PUPPETEER_EXECUTABLE_PATH ? { executablePath: process.env.PUPPETEER_EXECUTABLE_PATH } : { channel: 'chrome' }), headless: 'new', args: ['--hide-scrollbars'] });
const page = await browser.newPage();
const errs = [];
page.on('pageerror', e => errs.push('pageerror: ' + e.message));
page.on('console', m => { if (m.type() === 'error') errs.push('console: ' + m.text()); });
const out = (...p) => { const f = path.join(here, 'after', ...p); mkdirSync(path.dirname(f), { recursive: true }); return f; };
const results = [];
const fail = [];
const rec = (where, issues, data = {}) => { results.push({ where, ok: !issues.length, issues, ...data }); issues.forEach(i => fail.push(`${where}: ${i}`)); };

async function fresh(w, h, extra = {}) {
  await page.setViewport({ width: w, height: h, deviceScaleFactor: 1 });
  await page.goto(BASE + '#/home', { waitUntil: 'load' });
  await page.evaluate(x => { localStorage.clear(); localStorage.setItem('otie-portal-demo-v1', JSON.stringify(x)); }, { viewer: 'maya', ...extra });
  await page.reload({ waitUntil: 'load' });
  await sleep(1200);
}
const nav = h => page.evaluate(x => { location.hash = x; }, h);

// ---- measurements in the page ----
const headNow = () => page.evaluate(() => {
  const R = e => { if (!e) return null; const r = e.getBoundingClientRect(); return { l: r.left, t: r.top + scrollY, r: r.right, b: r.bottom + scrollY, w: r.width, h: r.height }; };
  const b = document.querySelector('#bubble'), cs = getComputedStyle(b);
  return { on: b.classList.contains('on'), op: +cs.opacity, tf: cs.transform, text: b.textContent, bubble: R(b), head: R(document.querySelector('#head')),
    otie: R(document.querySelector('.otie-box')), pageTop: R(document.querySelector('#page')).t, sw: document.documentElement.scrollWidth, iw: innerWidth,
    lines: Math.round((b.getBoundingClientRect().height - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom)) / parseFloat(cs.lineHeight)),
    parts: [...document.querySelectorAll('#ht .eyebrow, #ht .ttl, #ht .sub, #ht .hact > *')].map(e => ({ k: (e.className || e.tagName).toString().split(' ')[0], ...R(e) })) };
});
async function settled(timeout = 3000) { // wait until the message is fully shown: visible, opaque, spring finished
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const m = await headNow();
    if (m.on && m.op > 0.99 && (m.tf === 'none' || m.tf === 'matrix(1, 0, 0, 1, 0, 0)')) return m;
    await sleep(60);
  }
  return null;
}
function headIssues(m) {
  if (!m) return ['message never became fully visible'];
  const out = [], B = m.bubble, Bt = { ...B, r: B.r + 9 }; // the tail sticks out about 9px on the right
  const hit = (a, b) => Math.min(a.r, b.r) - Math.max(a.l, b.l) > 0.5 && Math.min(a.b, b.b) - Math.max(a.t, b.t) > 0.5;
  for (const p of m.parts) if (hit(Bt, p)) out.push(`message overlaps ${p.k}`);
  if (Bt.r > m.otie.l + 14) out.push(`message reaches ${Math.round(Bt.r - m.otie.l)}px into Otie's box`);
  if (B.t < m.head.t - 0.5) out.push('message rises above the head');
  if (B.b > m.head.b - 1) out.push('message crosses the head line into the page');
  if (B.l < -0.5 || B.r > m.iw + 0.5) out.push('message sticks out sideways');
  if (m.sw > m.iw + 1) out.push(`page scrolls sideways (${m.sw} > ${m.iw})`);
  return out;
}
const still = (a, b, what) => (Math.abs(a.head.h - b.head.h) > 0.5 || Math.abs(a.pageTop - b.pageTop) > 0.5) ? [`head moved ${what} (${a.head.h.toFixed(1)} -> ${b.head.h.toFixed(1)})`] : [];

const cardsNow = () => page.evaluate(() => {
  const vis = e => getComputedStyle(e).display !== 'none' && e.getBoundingClientRect().height > 0;
  const R = e => { const r = e.getBoundingClientRect(); return { l: Math.round(r.left), t: r.top + scrollY, r: Math.round(r.right), b: r.bottom + scrollY }; };
  const grids = [...document.querySelectorAll('#page .cols, #page .home')].map(g => {
    const items = [...g.children].flatMap(c => getComputedStyle(c).display === 'contents' ? [...c.children] : [c]).filter(vis)
      .map(e => ({ c: e.dataset.c || (e.querySelector('.panel-h h2')?.textContent || '').trim() || e.className.split(' ')[0], ...R(e) }));
    return { items };
  });
  const stacks = [...document.querySelectorAll('#page .stack')].filter(s => getComputedStyle(s).display === 'flex').map(s =>
    [...s.children].filter(vis).map(e => ({ c: e.dataset.c || e.className.split(' ')[0], ...R(e) })));
  return { grids, stacks };
});
function cardIssues(cards, w, name) {
  const out = [], near = (a, b) => Math.abs(a - b) <= 1;
  for (const g of cards.grids) {
    const lefts = [...new Set(g.items.map(i => i.l))].sort((a, b) => a - b);
    if (w >= 1100) {
      if (lefts.length > 2) out.push(`cards start at ${lefts.length} different x positions`);
      const col = i => i.l === lefts[0] ? 0 : 1, A = g.items.filter(i => col(i) === 0), B = g.items.filter(i => col(i) === 1);
      if (A.length && B.length) {
        const gx = Math.min(...B.map(i => i.l)) - Math.max(...A.map(i => i.r));
        if (!near(gx, 24)) out.push(`column gutter ${gx}px, expected 24`);
      }
      const ov = (a, b) => Math.min(a.b, b.b) - Math.max(a.t, b.t) > 1;
      // an edge is fine if a card beside it has the same edge, if nothing is beside it, or if it sits inside a card
      // that spans exactly the cards next to it (that card's top and bottom match the first and last of them)
      const spans = (host, mine) => { const o = mine.filter(x => ov(x, host)).sort((a, b) => a.t - b.t); return o.length >= 2 && near(host.t, o[0].t) && near(host.b, o[o.length - 1].b); };
      const check = (mine, other) => { for (const x of mine) for (const [k, y] of [['top', x.t], ['bottom', x.b]]) {
        if (!other.length) continue;
        const lo = Math.min(...other.map(o => o.t)), hi = Math.max(...other.map(o => o.b));
        if (y < lo - 1 || y > hi + 1) continue;
        if (other.some(o => near(o.t, y) || near(o.b, y))) continue;
        const host = other.find(o => o.t < y - 1 && o.b > y + 1);
        if (host && spans(host, mine)) continue;
        out.push(`${x.c} ${k} edge (${Math.round(y)}) does not line up with the card beside it`);
      } };
      check(A, B); check(B, A);
      for (const c of [A, B]) { const s = [...c].sort((a, b) => a.t - b.t); for (let i = 1; i < s.length; i++) { const gy = Math.round(s[i].t - s[i - 1].b); if (!near(gy, 24)) out.push(`gap ${gy}px between ${s[i - 1].c} and ${s[i].c}`); } }
    } else {
      if (lefts.length > 1) out.push('one-column layout has cards at different x positions');
      const s = [...g.items].sort((a, b) => a.t - b.t);
      for (let i = 1; i < s.length; i++) { const gy = Math.round(s[i].t - s[i - 1].b); if (!near(gy, 24)) out.push(`gap ${gy}px between ${s[i - 1].c} and ${s[i].c}`); }
      const want = ORDER_1COL[name];
      if (want) { const got = s.map(i => i.c).filter(c => want.includes(c)), exp = want.filter(c => got.includes(c)); if (got.join() !== exp.join()) out.push(`reading order ${got.join(' > ')}, expected ${exp.join(' > ')}`); }
    }
  }
  for (const s of cards.stacks) for (let i = 1; i < s.length; i++) { const gy = Math.round(s[i].t - s[i - 1].b); if (!near(gy, 24)) out.push(`stack gap ${gy}px between ${s[i - 1].c} and ${s[i].c}`); }
  return out;
}

// ---- 1. every route: arrival message, longest lines, cards ----
async function routePass(w, h, tag) {
  await fresh(w, h);
  for (const [name, hash] of ROUTES) {
    const where = `${tag} ${name}`;
    await nav(hash); await sleep(420);
    const before = await headNow();                     // new page drawn, message not shown yet
    const shown = await settled();
    await sleep(1000);                                  // let the cards finish rising
    const m = await headNow();
    const issues = [...headIssues(shown), ...(before.on ? [] : still(before, m, 'when the message appeared'))];
    if (!m.on) issues.push('message hid before it could be checked');
    const cards = await cardsNow();
    const ci = cardIssues(cards, w, name);
    if (SHOTS) await page.screenshot({ path: out(String(w) + (tag.includes('reduced') ? '-rm' : ''), name + '.jpg'), type: 'jpeg', quality: 72, fullPage: true });
    await page.evaluate(() => window.OP.bubbleOff()); await sleep(450);
    const after = await headNow();
    issues.push(...still(m, after, 'when the message hid'));
    rec(where + ' · arrival', issues, { text: shown?.text, lines: shown?.lines, headH: m.head.h });
    rec(where + ' · cards', ci, { cards: cards.grids.map(g => g.items.map(i => `${i.c}@${i.l}:${Math.round(i.t)}-${Math.round(i.b)}`)) });
    // longest real line: must also keep the head still; the extreme one may grow its row but must not cover anything
    for (const [label, text, mustStay] of [['longest real line', LONGEST, true], ['extreme line', EXTREME, false]]) {
      const pre = await headNow();
      await page.evaluate(t => window.OP.bubble(t, 0), text);
      const s = await settled();
      const li = headIssues(s);
      if (mustStay && s) li.push(...still(pre, s, 'for the longest line'));
      if (SHOTS && name === 'school-aarav' && !tag.includes('reduced')) await page.screenshot({ path: out(String(w), `${name}-${label.replace(/ /g, '-')}.jpg`), type: 'jpeg', quality: 72 });
      rec(`${where} · ${label}`, li, { lines: s?.lines, grew: s ? +(s.head.h - pre.head.h).toFixed(1) : null });
      await page.evaluate(() => window.OP.bubbleOff()); await sleep(300);
    }
  }
}

// ---- 2. real action feedback, in the warm voice (the longest lines) ----
async function actionPass(w, h, tag) {
  await fresh(w, h);
  const act = async (label, doIt, shot) => {
    await doIt();
    const s = await settled(4000);
    const issues = headIssues(s);
    if (s && SHOTS && shot) await page.screenshot({ path: out(String(w), shot + '.jpg'), type: 'jpeg', quality: 72 });
    if (s) { await page.evaluate(() => window.OP.bubbleOff()); await sleep(450); issues.push(...still(s, await headNow(), 'when the message hid')); }
    rec(`${tag} action · ${label}`, issues, { text: s?.text, lines: s?.lines });
  };
  await nav('#/settings'); await sleep(2400);
  await act('settings: pick Warm', () => page.click('[data-act="talk"][data-id="warm"]'), 'warm-settings');
  await nav('#/p/school/aarav'); await sleep(450);
  const arrive = await settled(); rec(`${tag} action · school arrival (warm)`, headIssues(arrive), { text: arrive?.text, lines: arrive?.lines });
  if (SHOTS && arrive) await page.screenshot({ path: out(String(w), 'warm-school-arrival.jpg'), type: 'jpeg', quality: 72 });
  await page.evaluate(() => window.OP.bubbleOff()); await sleep(450);
  await act('school: Refresh', () => page.click('[data-act="sc-refresh"]'), 'warm-school-refresh');
  await nav('#/connections'); await sleep(2400);
  await act('connections: remove an account', async () => { await page.click('[data-act="remove-acct"][data-id="m1"]'); await sleep(400); await page.click('#dlg [data-r="1"]'); }, 'warm-connections-remove');
  await nav('#/vault'); await sleep(2400);
  await act('vault: pause all', () => page.click('[data-act="vault-pause"]'));
  await nav('#/approvals'); await sleep(2400);
  await act('approvals: say no', () => page.click('[data-act="decline"][data-id="coach"]'));
}

// ---- 3. Home for other viewers: a child (no approvals card) and Arjun with a handover ask waiting ----
async function homeFor(label, extra, w, h) {
  await fresh(w, h, extra);
  const shown = await settled();
  await sleep(1200);
  const cards = await cardsNow();
  rec(`${w} home as ${label} · arrival`, headIssues(shown), { text: shown?.text });
  rec(`${w} home as ${label} · cards`, cardIssues(cards, w, 'home'), { cards: cards.grids.map(g => g.items.map(i => `${i.c}@${i.l}:${Math.round(i.t)}-${Math.round(i.b)}`)) });
  if (SHOTS) await page.screenshot({ path: out(String(w), `home-${label.split(' ')[0].toLowerCase()}.jpg`), type: 'jpeg', quality: 72, fullPage: true });
}

for (const [w, h] of SIZES) { await routePass(w, h, String(w)); await actionPass(w, h, String(w)); }
if (!SIZE_ARG) {
  for (const [w, h] of [[1440, 900], [390, 844]]) {
    await homeFor('Aarav (child)', { viewer: 'aarav' }, w, h);
    await homeFor('Arjun with an ask', { viewer: 'arjun', requests: [{ id: 'rq1', item: 'tue-swim', from: 'maya', to: 'arjun', state: 'waiting' }] }, w, h);
  }
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  for (const [w, h] of [[1440, 900], [390, 844]]) await routePass(w, h, `${w} reduced-motion`);
}
await browser.close();

const summary = { checks: results.length, passed: results.filter(r => r.ok).length, failed: fail, errors: [...new Set(errs)] };
writeFileSync(out(SIZE_ARG ? 'results-' + SIZES.map(s => s[0]).join('-') + '.json' : 'results.json'), JSON.stringify({ summary, results }, null, 1));
console.log(JSON.stringify(summary, null, 1));
