/* Otie portal prototype: shell, routes, demo state, motion, Otie, drawers and dialogs.
   Pages are in portal-pages.js, demo data in portal-data.js. Routes and states: screen-map.md. */
(() => {
const D = window.OTIE;
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const F = n => Math.round(n * 1000 / 30); // film frames at 30 fps -> ms
const clone = o => JSON.parse(JSON.stringify(o));

/* ---------- motion: the onboarding's curves ---------- */
const EASE = { enter: 'cubic-bezier(.16,1,.3,1)', quint: 'cubic-bezier(.22,1,.36,1)', exit: 'cubic-bezier(.7,0,.84,0)' };
const mq = matchMedia('(prefers-reduced-motion: reduce)');
const reduced = () => mq.matches || document.documentElement.classList.contains('rm');
function spring(t, zeta, hz) {
  if (t <= 0) return 0;
  const w = 2 * Math.PI * hz;
  if (zeta >= 1) return 1 - Math.exp(-w * t) * (1 + w * t);
  const wd = w * Math.sqrt(1 - zeta * zeta);
  return 1 - Math.exp(-zeta * w * t) * (Math.cos(wd * t) + (zeta * w / wd) * Math.sin(wd * t));
}
const springs = {};
function springTiming(zeta, hz) {
  const k = zeta + '/' + hz;
  if (!springs[k]) {
    let end = .2;
    for (let t = 0; t < 4; t += .005) if (Math.abs(1 - spring(t, zeta, hz)) > .002) end = t + .005;
    const pts = [];
    for (let i = 0; i <= 50; i++) pts.push(i === 50 ? 1 : +spring(end * i / 50, zeta, hz).toFixed(4));
    springs[k] = { easing: `linear(${pts.join(', ')})`, duration: Math.round(end * 1000) };
  }
  return springs[k];
}
// animate one CSS property from where it is now; a newer call on the same property takes over
function anim(el, prop, to, { from, dur = F(14), ease = EASE.quint, delay = 0, spring: sp } = {}) {
  if (!el) return Promise.resolve();
  el._a = el._a || {};
  const start = from ?? getComputedStyle(el)[prop];
  if (el._a[prop]) { el._a[prop].cancel(); el._a[prop] = null; }
  if (reduced()) { el.style[prop] = to; return Promise.resolve(); }
  const timing = sp ? springTiming(...sp) : { duration: dur, easing: ease };
  const a = el.animate([{ [prop]: start }, { [prop]: to }], { ...timing, delay, fill: 'both' });
  el._a[prop] = a;
  return a.finished.then(() => { if (el._a[prop] === a) { el.style[prop] = to; a.cancel(); el._a[prop] = null; } }, () => {});
}
function rise(el, delay = 0, dist = 14, dur = F(14), ease = EASE.quint) {
  if (!el) return Promise.resolve();
  anim(el, 'opacity', '1', { from: '0', dur, ease, delay });
  return anim(el, 'transform', 'translateY(0px)', { from: `translateY(${dist}px)`, dur, ease, delay });
}
function words(el, start = 1) {
  if (!el) return;
  const txt = el.textContent.trim();
  el.setAttribute('aria-label', txt);
  el.innerHTML = txt.split(/\s+/).map(w => `<span class="w" aria-hidden="true"><span>${esc(w)}</span></span>`).join(' ');
  $$('.w>span', el).forEach((s, k) => anim(s, 'transform', 'translateY(0%)', { from: 'translateY(112%)', ease: EASE.enter, delay: F(start + k * 2) }));
}

/* ---------- icons ---------- */
const P = d => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
const I = {
  home: P('<path d="M3.5 10.5 12 3.5l8.5 7V20a1 1 0 0 1-1 1h-5v-6h-5v6h-5a1 1 0 0 1-1-1z"/>'),
  approvals: P('<circle cx="12" cy="12" r="8.5"/><path d="m8.2 12.4 2.6 2.6 5-5.4"/>'),
  week: P('<rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/>'),
  school: P('<path d="M12 6.5C10 5 7 4.6 3.5 5v13c3.5-.4 6.5.1 8.5 1.5 2-1.4 5-1.9 8.5-1.5V5C17 4.6 14 5 12 6.5zM12 6.5v13"/>'),
  trip: P('<rect x="3.5" y="7.5" width="17" height="12" rx="2.5"/><path d="M9 7.5v-2A1.5 1.5 0 0 1 10.5 4h3A1.5 1.5 0 0 1 15 5.5v2M3.5 12.5h17"/>'),
  family: P('<circle cx="9" cy="8.5" r="3.2"/><path d="M3.5 19.5c.7-3.2 2.8-5 5.5-5s4.8 1.8 5.5 5"/><circle cx="17" cy="9.5" r="2.5"/><path d="M15.6 14.6c2.5-.3 4.3 1.3 4.9 4.4"/>'),
  link: P('<path d="M10 14a4 4 0 0 0 5.7 0l3-3A4 4 0 0 0 13 5.3l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>'),
  lock: P('<rect x="4.5" y="10.5" width="15" height="10" rx="2.5"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5"/>'),
  auto: P('<path d="M4.5 12a7.5 7.5 0 0 1 12.8-5.3L19.5 9"/><path d="M19.5 4.5V9H15"/><path d="M19.5 12a7.5 7.5 0 0 1-12.8 5.3L4.5 15"/><path d="M4.5 19.5V15H9"/>'),
  settings: P('<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>'),
  bell: P('<path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2h-15z"/><path d="M10 20.5a2 2 0 0 0 4 0"/>'),
  menu: P('<path d="M4 7h16M4 12h16M4 17h16"/>'),
  more: P('<circle cx="5.5" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="18.5" cy="12" r="1.3"/>'),
  x: P('<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>'),
  chev: P('<path d="m9.5 6 6 6-6 6"/>'),
  plus: P('<path d="M12 5v14M5 12h14"/>'),
  undo: P('<path d="M9 7.5 4.5 12 9 16.5"/><path d="M5 12h9.5a5 5 0 0 1 0 10H12"/>'),
  mail: P('<rect x="3.5" y="5.5" width="17" height="13" rx="2.5"/><path d="m4 7.5 8 6 8-6"/>'),
  chat: P('<path d="M4 19V7a2.5 2.5 0 0 1 2.5-2.5h11A2.5 2.5 0 0 1 20 7v7a2.5 2.5 0 0 1-2.5 2.5H8.5z"/>'),
  mic: P('<rect x="9" y="3.5" width="6" height="11" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v2.5"/>'),
  building: P('<path d="M3.5 9 12 4.5 20.5 9M5.5 9.5v9M18.5 9.5v9M9.5 18.5V13h5v5.5M3.5 20.5h17"/>'),
  alert: P('<path d="M12 4.5 21 19.5H3z"/><path d="M12 10v4.5M12 17.2v.3"/>'),
  refresh: P('<path d="M19.5 11A7.5 7.5 0 0 0 6 6.5L4.5 8"/><path d="M4.5 4v4h4"/><path d="M4.5 13A7.5 7.5 0 0 0 18 17.5l1.5-1.5"/><path d="M19.5 20v-4h-4"/>'),
  external: P('<path d="M14 4.5h5.5V10M19.5 4.5 11 13M18 14v4.5a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 4 18.5v-11A1.5 1.5 0 0 1 5.5 6H10"/>'),
  copy: P('<rect x="8.5" y="8.5" width="11" height="11" rx="2"/><path d="M15.5 8.5V6A1.5 1.5 0 0 0 14 4.5H6A1.5 1.5 0 0 0 4.5 6v8A1.5 1.5 0 0 0 6 15.5h2.5"/>'),
  trash: P('<path d="M5 7h14M10 7V5h4v2M7 7l1 12.5h8L17 7"/>'),
  clock: P('<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>'),
  send: P('<path d="M20.5 3.5 10.5 13.5M20.5 3.5 14 20.5l-3.5-7-7-3.5z"/>'),
  card: P('<rect x="3" y="5.5" width="18" height="13" rx="2.5"/><path d="M3 10h18M7 15h3"/>'),
  bed: P('<path d="M3.5 18.5V6M3.5 14h17v4.5M20.5 14v-2a3 3 0 0 0-3-3H11V14"/><circle cx="7.3" cy="10.8" r="1.8"/>'),
  plane: P('<path d="m3.5 13.5 6.2 1 3.8 6 1.8-.6-1.6-6.4 4.6-4.6a2 2 0 1 0-2.8-2.8l-4.6 4.6-6.4-1.6-.6 1.8 6 3.8"/>'),
  pin: P('<path d="M12 21s6.5-5.6 6.5-11A6.5 6.5 0 0 0 5.5 10c0 5.4 6.5 11 6.5 11z"/><circle cx="12" cy="10" r="2.3"/>'),
  sparkle: P('<path d="M12 4v4M12 16v4M4 12h4M16 12h4"/>'),
  google: P('<path d="M20 12.2c0-.6-.1-1.2-.2-1.7H12v3.3h4.5a3.9 3.9 0 0 1-1.7 2.5v2.1h2.7c1.6-1.5 2.5-3.6 2.5-6.2z"/><path d="M12 20.5c2.3 0 4.2-.8 5.5-2.1l-2.7-2.1c-.7.5-1.7.8-2.8.8-2.2 0-4-1.5-4.7-3.4H4.5v2.2a8.5 8.5 0 0 0 7.5 4.6z"/>'),
};
const CHECK = '<svg viewBox="0 0 14 14" aria-hidden="true"><path d="M3 7.5l2.6 2.5L11 4.5" stroke="#fff" stroke-width="2.2" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>';

/* ---------- demo state (kept in this browser only; Reset demo clears it) ---------- */
const KEY = 'otie-portal-demo-v1';
function fresh() {
  return {
    viewer: 'maya', gone: {}, rm: false, forced: {}, visited: {},
    people: clone(D.people), week: clone(D.week), changes: clone(D.changes), seen: false,
    approvals: clone(D.approvals).map(a => ({ ...a, status: 'waiting' })), history: clone(D.history),
    done: clone(D.done).map(d => ({ ...d, state: 'done' })), requests: [],
    school: { aarav: { checked: false, refreshed: '' }, ethan: { refreshed: '' } }, check: { 'sls-aarav': 'waiting' },
    vault: clone(D.vault), automations: clone(D.automations), suggestions: clone(D.suggestions),
    trips: clone(D.trips), connections: clone(D.connections), settings: clone(D.settings),
    pages: clone(D.pages), invites: clone(D.invites),
  };
}
let S;
try { S = Object.assign(fresh(), JSON.parse(localStorage.getItem(KEY) || '{}')); } catch { S = fresh(); }
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch { /* private window: state lasts until reload */ } };
function resetDemo() { try { localStorage.removeItem(KEY); } catch {} location.replace(location.pathname + '#/home'); location.reload(); }

const isParent = id => ['admin', 'coadmin'].includes(S.people[id]?.role);
const me = () => S.people[S.viewer];
const nm = id => S.people[id]?.name || '';
const talk = () => (S.settings[S.viewer] || S.settings.maya).talk;
const say = (direct, warm, playful) => ({ direct, warm, playful })[talk()] || direct;
const colourName = hex => (D.colours.find(c => c[0].toLowerCase() === String(hex).toLowerCase()) || [0, 'Custom'])[1];
const forced = page => S.forced[page] || '';
const pageOk = id => !!S.pages.find(p => p.id === id)?.who.includes(S.viewer);
function applyColours() { for (const [id, p] of Object.entries(S.people)) document.documentElement.style.setProperty('--p-' + id, p.colour); }
function applyMotion() { document.documentElement.classList.toggle('rm', !!S.rm); }

/* ---------- routes ---------- */
// portal.html#/home · #/approvals[/id] · #/family[/member|invite|add] · #/connections[/groups] · #/vault[/add|/id[/edit]]
// #/vault/check/id · #/automations[/add|/id] · #/settings · #/p/week[/item] · #/p/school/child · #/p/trip/id · #/signin
function parse(hash) {
  const path = decodeURIComponent((hash || '').replace(/^#/, '')) || '/home';
  const seg = path.split('/').filter(Boolean);
  const r = { path: '/' + seg.join('/'), page: 'missing', params: {}, drawer: null, base: '#/home' };
  const a = seg[0];
  if (a === 'home' || !a) { r.page = 'home'; r.base = '#/home'; }
  else if (a === 'approvals') { r.page = 'approvals'; r.base = '#/approvals'; r.params.focus = seg[1] || null; }
  else if (a === 'family') { r.page = 'family'; r.base = '#/family'; r.drawer = seg[1] || null; }
  else if (a === 'connections') { r.page = 'connections'; r.base = '#/connections'; r.drawer = seg[1] || null; }
  else if (a === 'vault' && seg[1] === 'check') { r.page = 'check'; r.params.id = seg[2] || 'sls-aarav'; r.base = '#/vault/check/' + r.params.id; }
  else if (a === 'vault') { r.page = 'vault'; r.base = '#/vault'; r.drawer = seg[1] ? (seg[1] === 'add' ? 'add' : seg[2] === 'edit' ? 'edit:' + seg[1] : 'item:' + seg[1]) : null; }
  else if (a === 'automations') { r.page = 'automations'; r.base = '#/automations'; r.drawer = seg[1] ? (seg[1] === 'add' ? 'add' : 'edit:' + seg[1]) : null; }
  else if (a === 'settings') { r.page = 'settings'; r.base = '#/settings'; }
  else if (a === 'signin') { r.page = 'signin'; r.base = '#/signin'; }
  else if (a === 'p' && seg[1] === 'week') { r.page = 'week'; r.base = '#/p/week'; r.drawer = seg[2] ? 'item:' + seg[2] : null; }
  else if (a === 'p' && seg[1] === 'school') { r.page = 'school'; r.params.child = seg[2] || (S.viewer === 'aarav' ? 'aarav' : 'aarav'); r.base = '#/p/school/' + r.params.child; }
  else if (a === 'p' && seg[1] === 'trip') { r.page = 'trip'; r.params.id = seg[2] || 'penang'; r.base = '#/p/trip/' + r.params.id; }
  r.key = r.page + ':' + (r.params.child || r.params.id || '');
  return r;
}
function access(r) {
  const v = S.viewer;
  if (r.page === 'signin' || r.page === 'missing') return null;
  if (S.gone[v]) return S.gone[v]; // left the family or deleted the account
  if (v === 'out') return 'signin';
  if (v === 'stranger') return 'private';
  if (['approvals', 'family', 'vault', 'check'].includes(r.page) && !isParent(v)) return 'parents';
  if (r.page === 'week' && !pageOk('week')) return 'notshared';
  if (r.page === 'school') { if (!D.school[r.params.child]) return 'missing'; if (!pageOk('school-' + r.params.child)) return 'notshared'; }
  if (r.page === 'trip') { if (!S.trips[r.params.id]) return 'missing'; if (!pageOk('trip-' + r.params.id)) return 'notshared'; }
  return null;
}
const go = hash => { if (location.hash === hash) route(true); else location.hash = hash; };

/* ---------- registry filled by portal-pages.js ---------- */
const PAGES = {}, COMP = {}, ACT = {};

/* ---------- shell ---------- */
function navItems() {
  const v = S.viewer;
  if (!S.people[v] || S.gone[v]) return [];
  const parent = isParent(v);
  const waiting = S.approvals.filter(a => a.who === v && a.status === 'waiting').length;
  const kids = Object.keys(D.school).filter(c => pageOk('school-' + c));
  return [
    { href: '#/home', key: 'home:', icon: 'home', label: 'Home', short: 'Home' },
    parent && { href: '#/approvals', key: 'approvals:', icon: 'approvals', label: 'Approvals', short: 'Approvals', count: waiting },
    { grp: 'Live pages' },
    pageOk('week') && { href: '#/p/week', key: 'week:', icon: 'week', label: 'Family Week', short: 'Week' },
    ...kids.map(c => ({ href: '#/p/school/' + c, key: 'school:' + c, icon: 'school', label: v === c ? 'My school' : 'School · ' + nm(c), short: v === c ? 'School' : nm(c) })),
    pageOk('trip-penang') && { href: '#/p/trip/penang', key: 'trip:penang', icon: 'trip', label: 'Penang trip', short: 'Penang' },
    { grp: 'Family' },
    parent && { href: '#/family', key: 'family:', icon: 'family', label: 'Family and access', short: 'Family' },
    { href: '#/connections', key: 'connections:', icon: 'link', label: 'Connections', short: 'Links' },
    parent && { href: '#/vault', key: 'vault:', icon: 'lock', label: 'Vault', short: 'Vault' },
    { href: '#/automations', key: 'automations:', icon: 'auto', label: 'Automations', short: 'Auto' },
    { href: '#/settings', key: 'settings:', icon: 'settings', label: 'Settings', short: 'Settings' },
  ].filter(Boolean);
}
const activeKey = () => {
  if (!cur) return '';
  if (cur.page === 'check') return 'vault:';
  return cur.key;
};
function renderShell() {
  applyColours();
  const items = navItems(), ak = activeKey();
  $('#nav').innerHTML = `<span class="nav-ind" aria-hidden="true"></span>` + items.map(i => i.grp ? `<p class="grp">${i.grp}</p>` :
    `<a href="${i.href}" data-key="${i.key}" ${i.key === ak ? 'aria-current="page"' : ''}>${I[i.icon]}<span class="lb">${esc(i.label)}</span><span class="lb-short">${esc(i.short)}</span>${i.count ? `<span class="count" aria-label="${i.count} waiting">${i.count}</span>` : ''}</a>`).join('');
  const p = me();
  $('#me').innerHTML = p && !S.gone[S.viewer] ? `<span class="av" style="--c:var(--p-${p.id})">${esc(p.name[0])}</span><span class="who"><b>${esc(p.full)}</b><span>${esc(p.roleLabel)} · ${esc(D.meta.family)}</span></span>` : '';
  // phone: top bar and tab bar
  $('#menuBtn').innerHTML = I.menu;
  const waiting = S.approvals.filter(a => a.who === S.viewer && a.status === 'waiting').length;
  const parent = isParent(S.viewer);
  $('#bell').hidden = !parent;
  $('#bell').innerHTML = I.bell + (waiting ? `<span class="badge">${waiting}</span>` : '');
  $('#bell').setAttribute('aria-label', waiting ? `Approvals, ${waiting} waiting` : 'Approvals');
  const kid = Object.keys(D.school).find(c => pageOk('school-' + c));
  const tabs = items.length ? [
    { href: '#/home', key: 'home:', icon: 'home', label: 'Home' },
    pageOk('week') && { href: '#/p/week', key: 'week:', icon: 'week', label: 'Week' },
    kid && { href: '#/p/school/' + kid, key: 'school:' + kid, icon: 'school', label: 'School' },
    parent ? { href: '#/approvals', key: 'approvals:', icon: 'approvals', label: 'Approvals', count: waiting } : { href: '#/settings', key: 'settings:', icon: 'settings', label: 'Settings' },
  ].filter(Boolean) : [];
  $('#tabbar').hidden = !tabs.length;
  $('#tabbar').innerHTML = tabs.map(t => `<a href="${t.href}" ${t.key === ak || (t.key.startsWith('school:') && ak.startsWith('school:')) ? 'aria-current="page"' : ''}>${I[t.icon]}${t.label}${t.count ? `<span class="count">${t.count}</span>` : ''}</a>`).join('') +
    `<button type="button" data-act="menu" aria-label="More pages">${I.more}More</button>`;
  $('#tabbar').style.gridTemplateColumns = `repeat(${tabs.length + 1},1fr)`;
  moveIndicator();
  renderProto();
}
let lastIndY = null; // the nav is re-rendered on every page, so the white pill springs from where it was
function moveIndicator() {
  const ind = $('.nav-ind'), a = $('#nav a[aria-current=page]');
  if (!ind) return;
  if (!a) { ind.style.opacity = 0; lastIndY = null; return; }
  const y = a.offsetTop, h = a.offsetHeight;
  ind.style.height = h + 'px';
  ind.style.opacity = 1;
  if (lastIndY === null || lastIndY === y) ind.style.transform = `translateY(${y}px)`;
  else anim(ind, 'transform', `translateY(${y}px)`, { from: `translateY(${lastIndY}px)`, spring: [.75, 2.4] });
  lastIndY = y;
}
function setSide(open) {
  $('#side').classList.toggle('open', open);
  $('#menuBtn').setAttribute('aria-expanded', open);
  const sc = $('#scrim');
  if (open) { sc.hidden = false; sc.style.opacity = 1; sc.dataset.for = 'side'; document.body.classList.add('locked'); $('#nav a')?.focus(); }
  else if (sc.dataset.for === 'side') { sc.hidden = true; sc.dataset.for = ''; document.body.classList.remove('locked'); }
}

/* ---------- head and Otie ---------- */
function setHead(h, animate = true) {
  const ht = $('#ht');
  ht.innerHTML = `${h.eyebrow ? `<p class="eyebrow">${h.eyebrow}</p>` : ''}<h1 class="ttl" tabindex="-1">${esc(h.title)}</h1>${h.sub ? `<p class="sub">${h.sub}</p>` : ''}${h.actions ? `<div class="hact">${h.actions}</div>` : ''}`;
  if (!animate) return;
  rise($('.eyebrow', ht), 0, 8, F(12), EASE.enter);
  words($('.ttl', ht));
  rise($('.sub', ht), F(6), 8, F(14), EASE.enter);
  rise($('.hact', ht), F(9), 10);
}
// pose -> mirrored so Otie faces the page content
const POSE = { direct: {}, warm: { flip: 1 }, playful: {}, phone: {}, mail: {}, think: {}, school: { flip: 1 }, wave: {}, celebrate: {}, eyes: {}, peek: { peek: 1 } };
Object.keys(POSE).forEach(k => { const im = new Image(); im.src = `assets/otie-${k}.png`; });
let pose = null, basePose = null, poseTimer;
async function swapPose(k) {
  if (!k || k === pose) return;
  const rig = $('#rig'), img = $('#otie'), first = !pose;
  pose = k;
  if (!first) {
    anim(rig, 'transform', 'translateY(0px) scale(1.06, 0.88)', { dur: F(2), ease: 'linear' });
    await anim(rig, 'opacity', '0', { dur: F(2), ease: 'linear' });
    if (pose !== k) return; // a newer pose took over
  }
  img.src = `assets/otie-${k}.png`;
  img.className = 'otie-img' + (POSE[k]?.flip ? ' flip' : '') + (POSE[k]?.peek ? ' peek' : '');
  if (first) {
    anim(rig, 'transform', 'translateY(0px) scale(1, 1)', { from: 'translateY(105%) scale(1, 1)', spring: [.55, 1.8], delay: F(8) });
    anim(rig, 'opacity', '1', { from: '0', dur: F(4), ease: 'linear', delay: F(8) });
  } else {
    anim(rig, 'transform', 'translateY(0px) scale(1, 1)', { from: 'translateY(0px) scale(1.1, 0.84)', spring: [.45, 2.6] });
    anim(rig, 'opacity', '1', { from: '0', dur: F(2), ease: 'linear' });
  }
}
function setPose(k) { basePose = k; clearTimeout(poseTimer); swapPose(k); }
function react(k, ms = 1900) { clearTimeout(poseTimer); swapPose(k); poseTimer = setTimeout(() => swapPose(basePose), ms); }
let bubId = 0, bubTimer;
function bubble(text, ms = 4800) {
  if (!text) return;
  const b = $('#bubble'), id = ++bubId;
  b.textContent = text; b.classList.add('on');
  anim(b, 'transform', 'scale(1)', { from: 'scale(0.86)', spring: [.55, 3] });
  anim(b, 'opacity', '1', { from: '0', dur: F(3), ease: 'linear' });
  clearTimeout(bubTimer);
  if (ms) bubTimer = setTimeout(() => id === bubId && bubbleOff(), ms);
}
function bubbleOff() {
  const b = $('#bubble');
  if (!b.classList.contains('on')) return;
  const id = ++bubId;
  anim(b, 'transform', 'scale(0.92)', { dur: F(4), ease: EASE.exit });
  anim(b, 'opacity', '0', { dur: F(4), ease: EASE.exit }).then(() => { if (id === bubId) b.classList.remove('on'); });
}

/* ---------- drawer ---------- */
let drawerTrigger = null, drawerGen = 0, drawerFromBase = false;
function openDrawer(spec) {
  const d = $('#drawer'), sc = $('#scrim'), was = !d.hidden, gen = ++drawerGen;
  if (!was) drawerTrigger = document.activeElement;
  d.className = 'drawer' + (spec.cls ? ' ' + spec.cls : '');
  d.innerHTML = `<header class="dr-h"><div class="dr-ht">${spec.eyebrow ? `<p class="eyebrow">${spec.eyebrow}</p>` : ''}<h2 id="drawerTitle" tabindex="-1">${esc(spec.title)}</h2>${spec.sub ? `<p class="sub">${spec.sub}</p>` : ''}</div>
    <button class="icon-b" type="button" data-act="drawer-close" aria-label="Close">${I.x}</button></header>
    <div class="dr-b">${spec.body}</div>${spec.foot ? `<footer class="dr-f">${spec.foot}</footer>` : ''}`;
  if (!was) {
    d.hidden = false; sc.hidden = false; sc.dataset.for = 'drawer';
    document.body.classList.add('locked');
    const phone = innerWidth <= 760;
    anim(d, 'transform', 'translate(0px, 0px)', { from: phone ? 'translate(0px, 100%)' : 'translate(100%, 0px)', dur: F(15), ease: EASE.quint });
    anim(sc, 'opacity', '1', { from: '0', dur: F(8), ease: 'linear' });
  } else rise($('.dr-b', d), 0, 8, F(10));
  spec.mount?.(d);
  requestAnimationFrame(() => { if (gen === drawerGen) ($('[autofocus]', d) || $('#drawerTitle', d))?.focus({ preventScroll: true }); });
}
async function closeDrawer() {
  const d = $('#drawer'), sc = $('#scrim');
  if (d.hidden) return;
  const gen = ++drawerGen, phone = innerWidth <= 760;
  anim(sc, 'opacity', '0', { dur: F(6), ease: EASE.exit });
  await anim(d, 'transform', phone ? 'translate(0px, 100%)' : 'translate(100%, 0px)', { dur: F(8), ease: EASE.exit });
  if (gen !== drawerGen) return;
  d.hidden = true; sc.hidden = true; sc.dataset.for = ''; d.innerHTML = '';
  document.body.classList.remove('locked');
  const t = drawerTrigger; drawerTrigger = null;
  if (t && document.contains(t)) t.focus({ preventScroll: true });
}
function closeDrawerRoute() {
  if (!cur) return;
  if (drawerFromBase) { drawerFromBase = false; history.back(); }
  else location.hash = cur.base;
}

/* ---------- confirm dialog ---------- */
let dlgClose = null;
function ask({ title, body = '', yes = 'Yes', no = 'Cancel', danger = false, type = '' }) {
  return new Promise(resolve => {
    const w = $('#dlg'), prev = document.activeElement;
    w.innerHTML = `<div class="dlg" role="alertdialog" aria-modal="true" aria-labelledby="dlgT" aria-describedby="dlgB">
      <h2 id="dlgT">${esc(title)}</h2><div id="dlgB" class="dlg-b">${body}</div>
      ${type ? `<div class="fld"><label for="dlgIn">Type ${esc(type)} to confirm</label><input id="dlgIn" class="in" autocomplete="off" spellcheck="false"></div>` : ''}
      <div class="acts"><button type="button" class="b ghost" data-r="0">${esc(no)}</button><button type="button" class="b ${danger ? 'danger' : 'dark'}" data-r="1" ${type ? 'disabled' : ''}>${esc(yes)}</button></div></div>`;
    w.hidden = false;
    anim(w, 'opacity', '1', { from: '0', dur: F(6), ease: 'linear' });
    anim($('.dlg', w), 'transform', 'scale(1)', { from: 'scale(0.96)', dur: F(12) });
    const inp = $('#dlgIn', w), yesB = $('[data-r="1"]', w);
    inp?.addEventListener('input', () => { yesB.disabled = inp.value.trim().toUpperCase() !== type.toUpperCase(); });
    inp?.addEventListener('keydown', e => { if (e.key === 'Enter' && !yesB.disabled) done(true); });
    const done = v => { if (dlgClose !== cancel) return; dlgClose = null; w.hidden = true; w.innerHTML = ''; if (prev && document.contains(prev)) prev.focus({ preventScroll: true }); resolve(v); };
    const cancel = () => done(false);
    dlgClose = cancel;
    w.onclick = e => { const b = e.target.closest('[data-r]'); if (b && !b.disabled) done(b.dataset.r === '1'); else if (e.target === w) done(false); };
    (inp || $('[data-r="0"]', w)).focus();
  });
}

/* ---------- toast ---------- */
let toastT;
function toast(msg, action) {
  const t = $('#toast');
  t.innerHTML = `<span>${esc(msg)}</span>${action ? `<button type="button">${esc(action.label)}</button>` : ''}`;
  if (action) $('button', t).onclick = () => { t.classList.remove('on'); action.fn(); };
  t.classList.add('on');
  clearTimeout(toastT);
  toastT = setTimeout(() => t.classList.remove('on'), action ? 6500 : 3400);
}

/* ---------- partial repaint: swap one component, keep focus and scroll ---------- */
function paint(name) {
  $$(`[data-c="${name}"]`).forEach(el => {
    const html = COMP[name]?.({ ...el.dataset });
    if (html == null) return;
    const fk = document.activeElement?.closest?.('[data-k]')?.dataset.k;
    const tmp = document.createElement('div'); tmp.innerHTML = html.trim();
    const next = tmp.firstElementChild;
    if (!next) return;
    el.replaceWith(next);
    if (fk) { const f = $(`[data-k="${CSS.escape(fk)}"]`); if (f) f.focus({ preventScroll: true }); }
  });
}
function refresh() {
  if (!cur) return;
  const y = scrollY, Pg = PAGES[cur.page] || PAGES.missing;
  renderShell();
  setHead(Pg.head(cur), false);
  $('#page').innerHTML = Pg.body(cur);
  scrollTo(0, y);
  Pg.after?.(cur);
  if (!$('#drawer').hidden) { const spec = cur.drawer && Pg.drawer ? Pg.drawer(cur) : null; spec ? openDrawer(spec) : closeDrawer(); }
}

/* ---------- the route pipeline ---------- */
let cur = null, first = true, seq = 0;
async function route(force) {
  const r = parse(location.hash);
  const block = access(r);
  if (block) { r.block = block; r.page = block === 'missing' ? 'missing' : 'blocked'; r.key = 'blocked:' + block; r.drawer = null; }
  const prev = cur;
  setSide(false);
  if (!force && prev && prev.key === r.key) { // same page: only the drawer or the focus changed
    drawerFromBase = !prev.drawer && !!r.drawer;
    cur = r;
    (PAGES[r.page]?.sync || (() => {}))(r);
    syncDrawer(r);
    return;
  }
  cur = r;
  const Pg = PAGES[r.page] || PAGES.missing;
  bubbleOff(); if (!$('#drawer').hidden) closeDrawer();
  if (prev && !force) {
    await Promise.all([anim($('#page'), 'opacity', '0', { dur: F(6), ease: EASE.exit }), anim($('#ht'), 'opacity', '0', { dur: F(6), ease: EASE.exit })]);
    if (cur !== r) return; // a newer navigation took over
  }
  scrollTo(0, 0);
  seq++;
  renderShell();
  const h = Pg.head(r);
  $('#ht').style.opacity = 1; $('#page').style.opacity = 1;
  setHead(h);
  // the message waits hidden in its space, so the head is sized for it now rather than when it appears
  if (!$('#bubble').classList.contains('on')) $('#bubble').textContent = h.line || '';
  $('#page').innerHTML = Pg.body(r);
  $('#page').dataset.page = r.page;
  $$('#page .fi').slice(0, 14).forEach((el, k) => rise(el, F(8 + k * 3), 14));
  setPose(typeof Pg.pose === 'function' ? Pg.pose(r) : Pg.pose);
  if (h.line) { const rr = r; setTimeout(() => cur === rr && bubble(h.line), first ? F(34) : F(16)); }
  drawerFromBase = false;
  syncDrawer(r);
  Pg.after?.(r);
  if (!first) $('#ht .ttl')?.focus({ preventScroll: true });
  first = false;
  document.title = (h.title ? h.title + ' · ' : '') + 'Otie';
}
function syncDrawer(r) {
  const Pg = PAGES[r.page];
  const spec = r.drawer && Pg?.drawer ? Pg.drawer(r) : null;
  if (spec) openDrawer(spec); else closeDrawer();
}

/* ---------- review switcher (prototype only) ---------- */
const VIEWERS = [['maya', 'Maya · parent'], ['arjun', 'Arjun · parent'], ['aarav', 'Aarav · 14'], ['out', 'Signed out'], ['stranger', 'Not in the family']];
const SCREENS = [['#/home', 'Home'], ['#/approvals', 'Approvals'], ['#/family', 'Family and access'], ['#/family/arjun', 'Family · member'], ['#/family/invite', 'Family · invite'],
  ['#/connections', 'Connections'], ['#/connections/groups', 'Connections · WhatsApp groups'], ['#/vault', 'Vault'], ['#/vault/sls-aarav', 'Vault · details'], ['#/vault/add', 'Vault · add'],
  ['#/vault/check/sls-aarav', 'Login check'], ['#/automations', 'Automations'], ['#/automations/add', 'Automations · add'], ['#/settings', 'Settings'],
  ['#/p/week', 'Family Week'], ['#/p/week/tue-swim', 'Family Week · item'], ['#/p/school/aarav', 'School · Aarav'], ['#/p/school/ethan', 'School · Ethan'], ['#/p/trip/penang', 'Trip · Penang'], ['#/signin', 'Sign in']];
let protoOpen = false;
function renderProto() {
  const pg = cur && PAGES[cur.page];
  const states = pg?.states || [];
  const fs = cur ? forced(cur.page) : '';
  $('#proto').innerHTML = `<button type="button" class="proto-pill" data-act="proto" aria-expanded="${protoOpen}" aria-controls="protoPanel"><span class="dot"></span>Prototype</button>
  <div class="proto-panel" id="protoPanel" role="region" aria-label="Review controls" ${protoOpen ? '' : 'hidden'}>
    <h3>Viewing as</h3><div class="opts">${VIEWERS.map(([id, l]) => `<button type="button" class="o" data-act="viewer" data-id="${id}" aria-pressed="${S.viewer === id}">${l}</button>`).join('')}</div>
    <h3>Screen</h3><select data-chg="screen" aria-label="Go to a screen">${SCREENS.map(([h, l]) => `<option value="${h}" ${location.hash === h ? 'selected' : ''}>${l}</option>`).join('')}</select>
    ${states.length ? `<h3>State</h3><div class="opts">${states.map(([id, l]) => `<button type="button" class="o" data-act="state" data-id="${id}" aria-pressed="${(fs || states[0][0]) === id}">${l}</button>`).join('')}</div>` : ''}
    <h3>Demo</h3><div class="opts"><button type="button" class="o" data-act="rm" aria-pressed="${!!S.rm}">Reduce motion</button><button type="button" class="o" data-act="reset">Reset demo</button><a class="o" href="index.html">Onboarding</a></div>
    <p class="hint">Made-up family data, kept in this browser. Nothing is sent, booked or paid. Press \` to open or close.</p>
  </div>`;
}
Object.assign(ACT, {
  proto: () => { protoOpen = !protoOpen; renderProto(); if (protoOpen) $('#protoPanel .o')?.focus(); },
  viewer: el => { S.viewer = el.dataset.id; save(); bubbleOff(); route(true); toast(el.dataset.id === 'out' ? 'Signed out' : 'Viewing as ' + el.textContent.trim()); },
  state: el => { const id = el.dataset.id, st = PAGES[cur.page].states; if (id === st[0][0]) delete S.forced[cur.page]; else S.forced[cur.page] = id; save(); PAGES[cur.page].onState?.(id); route(true); },
  rm: () => { S.rm = !S.rm; save(); applyMotion(); renderProto(); toast(S.rm ? 'Reduced motion on' : 'Reduced motion off'); },
  reset: async () => { if (await ask({ title: 'Reset the demo?', body: '<p>Every change you made in this prototype goes back to the start.</p>', yes: 'Reset' })) resetDemo(); },
  screen: el => { protoOpen = true; go(el.value); },
  'drawer-close': () => closeDrawerRoute(),
  scrim: () => { const sc = $('#scrim'); if (sc.dataset.for === 'side') setSide(false); else closeDrawerRoute(); },
  menu: () => setSide(!$('#side').classList.contains('open')),
  skip: () => { $('#main').focus(); },
});

/* ---------- events ---------- */
document.addEventListener('click', e => {
  const el = e.target.closest('[data-act]');
  if (!el || el.disabled || el.getAttribute('aria-disabled') === 'true') return;
  const fn = ACT[el.dataset.act];
  if (!fn) return;
  e.preventDefault();
  fn(el, e);
});
document.addEventListener('change', e => { const el = e.target.closest('[data-chg]'); if (el) ACT[el.dataset.chg]?.(el, e); });
document.addEventListener('submit', e => { const f = e.target.closest('form[data-sub]'); if (f) { e.preventDefault(); ACT[f.dataset.sub]?.(f, e); } });
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    if (dlgClose) { e.preventDefault(); dlgClose(); return; }
    if (!$('#drawer').hidden) { e.preventDefault(); closeDrawerRoute(); return; }
    if (protoOpen) { protoOpen = false; renderProto(); $('.proto-pill').focus(); return; }
    if ($('#side').classList.contains('open')) { setSide(false); $('#menuBtn').focus(); return; }
  }
  if (e.key === 'Tab') trap(e);
  if (e.key === '`' && !e.target.closest('input, textarea, select, [contenteditable]')) { e.preventDefault(); ACT.proto(); }
});
function trap(e) {
  const box = dlgClose ? $('#dlg .dlg') : !$('#drawer').hidden ? $('#drawer') : $('#side').classList.contains('open') ? $('#side') : null;
  if (!box) return;
  const f = $$('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea, [tabindex]:not([tabindex="-1"])', box).filter(x => x.offsetParent !== null || x === document.activeElement);
  if (!f.length) return;
  const a = f[0], z = f[f.length - 1];
  if (!box.contains(document.activeElement)) { e.preventDefault(); a.focus(); }
  else if (e.shiftKey && document.activeElement === a) { e.preventDefault(); z.focus(); }
  else if (!e.shiftKey && document.activeElement === z) { e.preventDefault(); a.focus(); }
}
addEventListener('hashchange', () => route());
addEventListener('resize', () => moveIndicator());
mq.addEventListener?.('change', () => refresh());

/* ---------- shared with portal-pages.js ---------- */
window.OP = { D, get S() { return S; }, $, $$, esc, sleep, F, EASE, anim, rise, words, spring, I, CHECK, save, paint, refresh, route, go, toast, ask, bubble, bubbleOff,
  react, setPose, setHead, openDrawer, closeDrawer, closeDrawerRoute, PAGES, COMP, ACT, me, nm, isParent, say, talk, colourName, forced, pageOk, applyColours, renderShell,
  get cur() { return cur; }, get seq() { return seq; }, reduced };
window.OP_START = () => { applyMotion(); applyColours(); if (!location.hash) location.replace('#/home'); route(); };
})();
