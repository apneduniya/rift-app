/* Otie portal prototype: every page, its states and its actions. Scope: Part 6 C and D of the MVP scope
   (docs/product/2026-10-16-otie-mvp-scope) and flows E1 to E7. Mapping: screen-map.md. */
(() => {
const O = window.OP;
const { D, $, $$, esc, sleep, F, anim, I, CHECK, save, paint, refresh, go, toast, ask, bubble, react, setPose, PAGES, COMP, ACT, nm, isParent, say, colourName, forced } = O;
const St = O.S;

/* ---------- helpers ---------- */
const t12 = t => { if (!t) return ''; const [h, m] = t.split(':').map(Number); const ap = h >= 12 ? 'pm' : 'am'; const hh = h % 12 || 12; return m ? `${hh}:${String(m).padStart(2, '0')}${ap}` : `${hh}${ap}`; };
const byTime = (a, b) => a.d - b.d || a.t.localeCompare(b.t);
const plural = (n, w, ws = w + 's') => `${n} ${n === 1 ? w : ws}`;
const money = n => 'S$' + n.toLocaleString('en-GB');
const code = () => Math.random().toString(36).slice(2, 6).replace(/^./, c => c.toUpperCase());
const av = (id, cls = '') => id && St.people[id] ? `<span class="av ${cls}" style="--c:var(--p-${id})" aria-hidden="true">${esc(nm(id)[0])}</span>` : `<span class="av none ${cls}" aria-hidden="true">?</span>`;
const chip = (t, tone = '') => `<span class="chip ${tone}">${t}</span>`;
const okChip = t => `<span class="chip ok"><span class="chk" style="width:16px;height:16px">${CHECK}</span>${esc(t)}</span>`;
const SRC_ICON = { mail: 'mail', calendar: 'week', voice: 'mic', portal: 'building', whatsapp: 'chat', otie: 'sparkle' };
const src = (kind, label) => `<span class="src">${I[SRC_ICON[kind] || 'mail']}${esc(label)}</span>`;
function panel(title, body, { meta = '', c = '', cls = '', flush = false, attrs = '' } = {}) {
  return `<section class="panel fi ${cls}" ${c ? `data-c="${c}"` : ''} ${attrs}>${title ? `<div class="panel-h"><h2>${title}</h2>${meta ? `<span class="meta">${meta}</span>` : ''}</div>` : ''}<div class="panel-b ${flush ? 'flush' : ''}">${body}</div></section>`;
}
const hiddenC = c => `<div data-c="${c}" hidden></div>`;
const skel = (h = 16, w = '100%') => `<span class="skel" style="height:${h}px;width:${w}"></span>`;
const skelPanel = (rows = 4) => panel('', `<div style="display:grid;gap:14px" aria-busy="true" aria-label="Loading">${skel(18, '38%')}${Array.from({ length: rows }, () => skel(48)).join('')}</div>`);
const item = id => St.week.find(i => i.id === id);
const members = () => Object.values(St.people).filter(p => !p.removed);
const adults = () => members().filter(p => isParent(p.id));
const fld = (id, label, control, err = '', hint = '') => `<div class="fld"><label for="${id}">${label}</label>${control}${hint ? `<span class="hint">${hint}</span>` : ''}${err ? `<span class="err" id="${id}-err">${err}</span>` : ''}</div>`;
function check(form, rules) {
  let ok = true, firstBad = null;
  for (const [name, test] of Object.entries(rules)) {
    const el = form.elements[name]; if (!el) continue;
    const bad = !test(String(el.value).trim(), el);
    el.closest('.fld')?.classList.toggle('bad', bad);
    el.setAttribute('aria-invalid', bad);
    if (bad) { el.setAttribute('aria-describedby', el.id + '-err'); ok = false; firstBad = firstBad || el; }
  }
  firstBad?.focus();
  return ok;
}
const LEVELS = ['Nursery', 'K1', 'K2', 'P1', 'P2', 'P3', 'P4', 'P5', 'P6'];
const viewerName = () => nm(St.viewer);
const isClash = i => !!(i.clash && item(i.clash) && item(i.clash).owner === i.owner && !item(i.clash).hidden);

/* ---------- shared logic ---------- */
function schoolItems(c) {
  const s = D.school[c]; let items = s.items.slice();
  if (c === 'aarav' && St.school.aarav.checked) items = [...s.fresh.map(x => ({ ...x, isNew: true })), ...items];
  return items;
}
function tripItem(tripId, id) {
  const t = St.trips[tripId]; if (!t) return null;
  return t.bookings.find(b => b.id === id) || t.days.flatMap(d => d.items).find(i => i.id === id) || null;
}
function handover(i, to) {
  const from = i.owner;
  i.was = from || null; i.owner = to;
  St.requests.forEach(r => { if (r.item === i.id && r.state === 'waiting') r.state = 'accepted'; });
  St.changes.unshift({ id: 'c' + Date.now(), text: `${nm(to)} took ${i.title}`, item: i.id });
  St.seen = false;
  save();
  return from;
}
function paintWeekBits() { ['grid', 'changes', 'flags', 'today', 'pages', 'requests', 'wktools'].forEach(paint); }

/* =========================================================
   Home
   ========================================================= */
function homeItems(v) {
  const vis = St.week.filter(i => !i.hidden);
  return {
    today: vis.filter(i => i.d === D.meta.todayIndex && i.owner === v).sort(byTime),
    tomorrow: vis.filter(i => i.d === D.meta.todayIndex + 1 && (i.owner === v || (!i.owner && isParent(v)))).sort(byTime),
  };
}
const waitingFor = (v = St.viewer) => St.approvals.filter(a => a.who === v && a.status === 'waiting');
PAGES.home = {
  pose: () => O.talk(),
  states: [['normal', 'Normal'], ['loading', 'Loading'], ['empty', 'Quiet day']],
  head: () => {
    const p = O.me(), n = homeItems(p.id).today.length, w = isParent(p.id) ? waitingFor().length : 0;
    if (forced('home') === 'empty') return { eyebrow: D.meta.todayLabel, title: `Good morning, ${p.name}`, sub: 'Nothing needs you today.', line: say('Quiet day.', `A quiet day, ${p.name}. Enjoy it.`, 'Nothing today. I checked twice.') };
    if (!n && !w) return { eyebrow: D.meta.todayLabel, title: `Good morning, ${p.name}`, sub: 'Nothing on your list today. Tomorrow is below.', line: say('Nothing today.', `Nothing on your list today, ${p.name}.`, 'Nothing today. Enjoy it.') };
    return { eyebrow: D.meta.todayLabel, title: `Good morning, ${p.name}`,
      sub: `${n ? plural(n, 'thing') + ' on your list today' : 'Nothing on your list today'}${w ? `, and ${w} ${w === 1 ? 'needs' : 'need'} your yes` : ''}.`,
      line: say(`${n} today. ${w ? `${w} need your yes.` : 'All clear.'}`, `Morning, ${p.name}! ${plural(n, 'thing')} today${w ? `, and ${w} waiting for your yes` : ''}.`, `${n} today${w ? `, ${w} need a yes` : ''}. Let's go.`) };
  },
  body: () => {
    const f = forced('home');
    if (f === 'loading') return `<div class="home"><div class="stack">${skelPanel(3)}${skelPanel(2)}</div><div class="stack">${skelPanel(3)}</div></div>`;
    if (f === 'empty') return `<div class="home"><div class="stack">${panel('Today', `<div class="empty"><h3>Nothing on your list.</h3><p>Otie keeps reading school mail and calendars. New things show up here and in your 6pm summary.</p></div>`)}${COMP.pages()}</div><div class="stack">${COMP.did()}</div></div>`;
    return `<div class="home"><div class="stack">${COMP.today()}${COMP.pages()}</div><div class="stack">${COMP.requests()}${COMP.waiting()}${COMP.did()}</div></div>`;
  },
};
COMP.today = () => {
  const { today, tomorrow } = homeItems(St.viewer);
  const row = i => `<li class="tl-i"><span class="tl-t">${t12(i.t)}</span><a class="it ${i.gap ? 'gap' : ''}" href="#/p/week/${i.id}" style="--c:var(--p-${i.owner || 'maya'})"><span class="tt">${esc(i.title)}</span><span class="ss">${esc(i.sub)}</span>${src(i.kind, i.src)}</a></li>`;
  return panel('Today', `<ol class="tl" aria-label="Today"><li class="tl-now" aria-label="Now, ${D.meta.now}"><span>${D.meta.now}</span><i></i></li>${today.length ? today.map(row).join('') : '<li class="muted">Nothing else on your list today.</li>'}</ol>
    ${tomorrow.length ? `<p class="tl-day">Tomorrow</p><ol class="tl" aria-label="Tomorrow">${tomorrow.map(row).join('')}</ol>` : ''}`,
    { c: 'today', meta: `<a class="b link sm" href="#/p/week">Family Week</a>` });
};
function tile(p, icon, preview, status) { return `<a href="${p.href}"><span class="lp-t">${icon}${esc(p.label)}</span>${preview}<span class="lp-s">${status}</span></a>`; }
COMP.pages = () => {
  const v = St.viewer;
  const tiles = St.pages.filter(p => p.who.includes(v)).map(p => {
    if (p.id === 'week') {
      const unseen = St.seen ? 0 : St.changes.length;
      const cols = D.days.map((d, k) => `<span>${St.week.filter(i => i.d === k && !i.hidden && i.owner).sort(byTime).map(i => `<i style="--c:var(--p-${i.owner})"></i>`).join('')}<b>${d[0]}</b></span>`).join('');
      return tile(p, I.week, `<div class="mini-wk" aria-hidden="true">${cols}</div>`, unseen ? `${plural(unseen, 'change')} since you looked` : 'Up to date');
    }
    if (p.id.startsWith('school-')) {
      const c = p.id.slice(7), it = schoolItems(c), due = it.filter(i => i.type === 'due').length, late = it.filter(i => i.type === 'late').length;
      const stale = c === 'aarav' && !St.school.aarav.checked;
      return tile(p, I.school, `<div class="row" style="gap:18px"><span><span class="grade">${due}</span> <span class="muted">due</span></span><span><span class="grade">${late}</span> <span class="muted">late</span></span></div>`, stale ? chip('SLS needs a login check', 'warn') : `Updated ${St.school[c]?.refreshed || (c === 'aarav' ? 'just now' : '20 min ago')}`);
    }
    if (p.id.startsWith('trip-')) {
      const t = St.trips[p.id.slice(5)], hotel = t.bookings.find(b => b.id === 'hotel');
      const items = [...t.bookings, ...t.days.flatMap(d => d.items)].filter(x => x.price);
      const spent = items.filter(x => x.status === 'booked').reduce((s, x) => s + x.price, 0);
      return tile(p, I.trip, `<div><div class="fine">${esc(t.dates)}</div><div class="meter" style="margin-top:8px"><i style="width:${Math.round(spent / t.budget * 100)}%"></i></div></div>`, hotel.status === 'booked' ? 'Hotel booked' : hotel.status === 'waiting' && isParent(v) ? 'Hotel waiting for your yes' : 'Hotel not booked yet');
    }
    return '';
  });
  return panel('Your live pages', `<div class="lp">${tiles.join('')}</div>`, { c: 'pages', meta: 'Family only' });
};
COMP.requests = () => {
  const rs = St.requests.filter(r => r.to === St.viewer && r.state === 'waiting');
  if (!rs.length) return hiddenC('requests');
  return panel('Asked of you', rs.map(r => { const it = item(r.item); return `<div class="req">${av(r.from)}<div><p><b>${esc(nm(r.from))}</b> asked you to take <b>${esc(it.title)}</b>.</p><p class="muted">${D.days[it.d]}, ${t12(it.t)} · ${esc(it.sub)}</p>
    <div class="row"><button type="button" class="b dark sm" data-act="req-accept" data-id="${r.id}" data-k="ra-${r.id}">Take it</button><button type="button" class="b ghost sm" data-act="req-decline" data-id="${r.id}">Not this time</button></div></div></div>`; }).join(''), { c: 'requests', cls: 'glass' });
};
const AP_ICON = { book: 'card', pay: 'card', send: 'send', accept: 'week' };
function apSummary(a) {
  const r = Object.fromEntries(a.rows);
  if (a.kind === 'book' || a.kind === 'pay') return [r.Amount, r['Pay with'], r.Cancel && (r.Cancel.startsWith('Free') ? 'free cancellation ' + r.Cancel.slice(5) : r.Cancel.toLowerCase())].filter(Boolean).join(' · ');
  if (a.kind === 'send') return `To ${r.To}`;
  return r.When || '';
}
function apButtons(a, mini) {
  const sm = mini ? 'sm' : '';
  if (a.status === 'doing') return `<span class="b dark ${sm} busy" role="status"><span class="spin"></span>${esc(a.doing)}</span>`;
  if (a.status === 'done') return okChip(a.done) + (a.trip ? ` <a class="b link sm" href="#/p/trip/${a.trip}">Open the Trip page</a>` : '');
  if (a.status === 'declined') return `${chip('You said no')}<button type="button" class="b link sm" data-act="ap-undo" data-id="${a.id}" data-k="apu-${a.id}">Undo</button>`;
  if (a.status === 'failed') return `${chip(I.alert + "It didn't go through. Nothing was charged.", 'bad')}<button type="button" class="b dark ${sm}" data-act="approve" data-id="${a.id}" data-k="apy-${a.id}">Try again</button>`;
  return `<button type="button" class="b ghost ${sm}" data-act="decline" data-id="${a.id}" data-k="apn-${a.id}">No</button><button type="button" class="b dark ${sm}" data-act="approve" data-id="${a.id}" data-k="apy-${a.id}">${esc(a.yes)}</button>${mini ? `<a class="b link sm" href="#/approvals/${a.id}">Details</a>` : ''}`;
}
COMP.waiting = () => {
  if (!isParent(St.viewer)) return hiddenC('waiting');
  const list = St.approvals.filter(a => a.who === St.viewer && (['waiting', 'doing', 'failed'].includes(a.status) || a.fresh === O.seq));
  const body = list.length ? list.map(a => `<div class="mini-ap"><div class="between"><h3>${esc(a.title)}</h3><span class="fine">${esc(a.when)}</span></div><p>${esc(apSummary(a))}</p><div class="row">${apButtons(a, true)}</div></div>`).join('')
    : `<div class="empty"><p>Nothing is waiting for your yes.</p></div>`;
  return panel('Waiting for your yes', body, { c: 'waiting', meta: `<a class="b link sm" href="#/approvals">All approvals</a>` });
};
COMP.did = () => {
  const list = St.done.filter(d => d.who === St.viewer);
  const btn = d => d.state === 'undone' ? (d.undo === 'cancel' ? '' : `<button type="button" class="b link sm" data-act="redo" data-id="${d.id}" data-k="u-${d.id}">Redo</button>`) : `<button type="button" class="b link sm" data-act="undo" data-id="${d.id}" data-k="u-${d.id}">${I.undo}Undo</button>`;
  return panel('What Otie did', list.length ? `<ul class="feed">${list.map(d => `<li class="fd ${d.state}"><span class="fd-t">${esc(d.state === 'undone' ? d.undone : d.text)}</span><span class="fd-w">${esc(d.when)}${d.state === 'undone' ? ' · undone' : ''}</span>${btn(d)}</li>`).join('')}</ul><p class="fine" style="margin-top:10px">You can undo anything for 24 hours.</p>` : '<p class="muted">Nothing yet today.</p>', { c: 'did' });
};
function applyUndo(d, undo) {
  const it = d.item && item(d.item);
  if (d.undo === 'hide' && it) it.hidden = undo;
  if (d.undo === 'swim' && it) {
    if (undo) { it._orig = { d: it.d, t: it.t, sub: it.sub }; Object.assign(it, { d: 1, t: '16:00', sub: 'Aarav' }); }
    else if (it._orig) { Object.assign(it, it._orig); delete it._orig; }
  }
  if (d.undo === 'cancel') {
    const a = St.approvals.find(x => x.id === d.approval);
    const b = a?.trip && tripItem(a.trip, a.tripItem);
    if (b) { b.status = 'planned'; b.ref = ''; }
    if (a) a.status = 'cancelled';
  }
}
ACT.undo = async el => {
  const d = St.done.find(x => x.id === el.dataset.id); if (!d || d.state === 'undone') return;
  if (d.undo === 'cancel' && !await ask({ title: 'Cancel this booking?', body: `<p>${esc(d.text)}. Otie cancels it with the hotel. Cancelling is free until 5 Dec.</p>`, yes: 'Cancel booking', no: 'Keep it', danger: true })) return;
  applyUndo(d, true); d.state = 'undone'; save();
  ['did', 'today', 'pages', 'grid', 'trip'].forEach(paint);
  toast(d.undone, d.undo === 'cancel' ? null : { label: 'Redo', fn: () => ACT.redo(el) });
};
ACT.redo = el => {
  const d = St.done.find(x => x.id === el.dataset.id); if (!d || d.state !== 'undone') return;
  applyUndo(d, false); d.state = 'done'; save();
  ['did', 'today', 'pages', 'grid'].forEach(paint);
  toast('Done again');
};
ACT['req-accept'] = el => {
  const r = St.requests.find(x => x.id === el.dataset.id); if (!r) return;
  const it = item(r.item); handover(it, r.to); r.state = 'accepted'; save();
  paintWeekBits(); react('celebrate');
  bubble(say(`${it.title} is yours. I told ${nm(r.from)}.`, `Thanks for taking ${it.title}. I've told ${nm(r.from)} in their chat.`, `${it.title}: yours now. ${nm(r.from)} knows.`));
  toast(`Told ${nm(r.from)} in their chat`);
};
ACT['req-decline'] = el => {
  const r = St.requests.find(x => x.id === el.dataset.id); if (!r) return;
  r.state = 'declined'; save(); paintWeekBits();
  toast(`Told ${nm(r.from)} you can't this time`);
};

/* =========================================================
   Approvals (E3)
   ========================================================= */
let apTab = 'waiting';
const apList = () => forced('approvals') === 'empty' ? [] : St.approvals.filter(a => a.who === St.viewer && (['waiting', 'doing', 'failed'].includes(a.status) || a.fresh === O.seq));
const histList = () => St.history.filter(h => h.who === St.viewer);
PAGES.approvals = {
  pose: () => apList().some(a => a.status === 'waiting') ? 'phone' : 'celebrate',
  states: [['normal', 'Waiting'], ['empty', 'Nothing waiting'], ['error', 'Booking fails']],
  head: () => {
    const n = apList().filter(a => a.status === 'waiting').length;
    return { title: 'Waiting for your yes', sub: 'Otie asks before it sends, accepts, books or pays. The same request is in your WhatsApp chat.',
      line: n ? say(`${plural(n, 'thing')} waiting.`, `${n === 1 ? 'One thing is' : n + ' things are'} waiting for you. Take your time.`, `${plural(n, 'thing')} waiting. The hotel is the big one.`) : say('Nothing waiting.', 'Nothing is waiting for you.', 'All clear. Nice.') };
  },
  body: () => `<div class="tabs" role="tablist" aria-label="Approvals">
      <button type="button" role="tab" id="tab-w" aria-selected="${apTab === 'waiting'}" aria-controls="ap-panel" data-act="ap-tab" data-id="waiting">Waiting<span class="n">${apList().filter(a => a.status === 'waiting').length}</span></button>
      <button type="button" role="tab" id="tab-h" aria-selected="${apTab === 'history'}" aria-controls="ap-panel" data-act="ap-tab" data-id="history">History<span class="n">${histList().length}</span></button></div>
    <div id="ap-panel" role="tabpanel" aria-labelledby="${apTab === 'waiting' ? 'tab-w' : 'tab-h'}">${apTab === 'waiting' ? COMP.aplist() : COMP.aphist()}</div>`,
  after: r => focusAp(r),
  sync: r => { if (apTab !== 'waiting') { apTab = 'waiting'; refresh(); } focusAp(r); },
};
function focusAp(r) {
  const id = r.params.focus; if (!id) return;
  const el = $('#ap-' + id); if (!el) return;
  el.classList.add('focus');
  setTimeout(() => { el.scrollIntoView({ block: 'center', behavior: O.reduced() ? 'auto' : 'smooth' }); $(`[data-k="apy-${id}"]`)?.focus({ preventScroll: true }); }, F(10));
  setTimeout(() => el.classList.remove('focus'), 2600);
}
COMP.ap = ({ id }) => {
  const a = St.approvals.find(x => x.id === id); if (!a) return '';
  return `<article class="panel ap fi ${a.status}" id="ap-${a.id}" data-c="ap" data-id="${a.id}" aria-labelledby="apt-${a.id}">
    <header class="ap-h"><span class="ap-ic">${I[AP_ICON[a.kind]]}</span><div><p class="eyebrow">${esc(a.label)}</p><h3 id="apt-${a.id}">${esc(a.title)}</h3></div><span class="meta">${esc(a.when)}</span></header>
    <dl class="ap-dl">${a.rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>
    ${a.quote ? `<blockquote class="ap-q" aria-label="Exact text">${esc(a.quote)}</blockquote>` : ''}
    <footer class="ap-f"><span class="grow">${a.status === 'waiting' ? 'Also in your WhatsApp chat. A yes in either place counts once.' : ''}</span>${apButtons(a)}</footer></article>`;
};
COMP.aplist = () => {
  const list = apList();
  return `<div class="ap-list" data-c="aplist">${list.length ? list.map(a => COMP.ap({ id: a.id })).join('') : panel('', `<div class="empty"><h3>Nothing is waiting for your yes.</h3><p>When Otie needs one, it asks here and in your chat.</p><a class="b ghost" href="#/home">Back to Home</a></div>`)}</div>`;
};
COMP.aphist = () => `<ul class="hist" data-c="aphist">${histList().map(h => `<li><span class="when fine">${esc(h.when)}</span><span><b>${esc(h.title)}</b></span>${h.yes ? okChip(h.result) : chip(esc(h.result))}</li>`).join('') || '<li class="muted">No history yet.</li>'}</ul>`;
const doneText = a => a.kind === 'book' ? `Booked ${a.title}` : a.kind === 'send' ? `Sent the ${a.title.toLowerCase()}` : `Accepted ${a.title}`;
const undoneText = a => a.kind === 'book' ? `Cancelled ${a.title}. Nothing was charged.` : a.kind === 'send' ? 'Otie sent a short note: please ignore the last mail' : `Declined ${a.title} instead`;
const paintAp = () => { paint('ap'); paint('waiting'); paint('trip'); O.renderShell(); };
ACT['ap-tab'] = el => { apTab = el.dataset.id; refresh(); $(`[data-act="ap-tab"][data-id="${apTab}"]`)?.focus(); };
ACT.approve = async el => {
  const a = St.approvals.find(x => x.id === el.dataset.id);
  if (!a || !['waiting', 'failed'].includes(a.status)) return;
  a.status = 'doing'; a.fresh = O.seq; save(); paintAp();
  await sleep(1400);
  if (forced('approvals') === 'error' && a.kind === 'book' && !a.failedOnce) {
    a.status = 'failed'; a.failedOnce = true; save(); paintAp(); react('think', 2400);
    bubble(say("It didn't go through. Nothing was charged.", "That didn't go through, and nothing was charged. Try again when you're ready.", 'The booking bounced. Your card is fine.'));
    return;
  }
  a.status = 'done';
  St.history.unshift({ who: a.who, when: 'Today', title: a.title, result: a.done.split(' · ')[0], yes: true, ap: a.id });
  const b = a.trip && tripItem(a.trip, a.tripItem);
  if (b) { b.status = 'booked'; b.ref = a.done.split(' · ')[1] || ''; }
  St.done.unshift({ id: 'd' + Date.now(), who: a.who, when: 'Just now', text: doneText(a), undo: a.kind === 'book' ? 'cancel' : 'note', approval: a.id, undone: undoneText(a), state: 'done' });
  save(); paintAp(); paint('did'); paint('pages');
  react('celebrate', 2100);
  bubble(say(`${a.done}.`, `All done: ${a.done}.`, `${a.done}. Smooth.`));
};
ACT.decline = el => {
  const a = St.approvals.find(x => x.id === el.dataset.id); if (!a || a.status !== 'waiting') return;
  a.status = 'declined'; a.fresh = O.seq;
  St.history.unshift({ who: a.who, when: 'Today', title: a.title, result: 'You said no', yes: false, ap: a.id });
  const b = a.trip && tripItem(a.trip, a.tripItem); if (b) b.status = 'planned';
  save(); paintAp();
  bubble(say('OK. Not doing it.', "No problem, I won't do it.", 'Skipped. No hard feelings.'));
};
ACT['ap-undo'] = el => {
  const a = St.approvals.find(x => x.id === el.dataset.id); if (!a || a.status !== 'declined') return;
  a.status = 'waiting';
  St.history = St.history.filter(h => !(h.ap === a.id && !h.yes));
  const b = a.trip && tripItem(a.trip, a.tripItem); if (b) b.status = 'waiting';
  save(); paintAp();
};

/* =========================================================
   Family and access (E6)
   ========================================================= */
PAGES.family = {
  pose: 'wave',
  states: [['normal', 'Normal'], ['pending', 'Invite waiting'], ['expired', 'Invite expired']],
  onState: id => {
    St.invites = St.invites.filter(i => i.id !== 'i4');
    if (id !== 'normal') St.invites.unshift({ id: 'i4', name: 'Anya', role: 'Child · own chat', age: 11, state: id === 'pending' ? 'sent' : 'expired', when: id === 'pending' ? 'Sent today · expires in 7 days' : 'Expired yesterday · Anya tried to open it', link: 'heyotie.com/join/7Hq2' });
    save();
  },
  head: () => ({ title: 'Family and access', sub: `Who is in the ${D.meta.family}, their colours, and who can open each page.`,
    actions: `<a class="b dark" href="#/family/invite">${I.plus}Invite someone</a><a class="b ghost" href="#/family/add">Add a child profile</a>`,
    line: say(`${members().length} of you. No shared colours.`, 'Everyone has their own colour, so you always know who has what.', `${members().length} of you, ${members().length} colours. Tidy.`) }),
  body: () => `<div class="stack">${COMP.members()}<div class="cols">${COMP.matrix()}${COMP.invites()}</div></div>`,
  drawer: r => familyDrawer(r.drawer),
};
COMP.members = () => panel('Members', `<div class="members">${members().map(p => `<a class="mem" href="#/family/${p.id}" data-k="mem-${p.id}">${av(p.id, 'lg')}
  <div><h3>${esc(p.full)}${p.id === St.viewer ? ' <span class="chip sky">You</span>' : ''}</h3><p>${esc(p.roleLabel)}${p.age ? ` · ${p.age}` : ''}${p.level ? ` · ${esc(p.level)}` : ''}</p></div>
  <div class="row"><span class="chip line"><span class="dot" style="--c:var(--p-${p.id})"></span>${esc(colourName(p.colour))}</span>${p.chat ? chip('Chats with Otie', 'sky') : chip('Profile you manage')}</div></a>`).join('')}</div>`, { c: 'members', meta: plural(members().length, 'person', 'people') });
COMP.matrix = () => {
  const cols = members().filter(p => p.chat);
  return panel('Who can open each page', `<div style="overflow-x:auto"><table class="matrix"><thead><tr><th scope="col">Page</th>${cols.map(p => `<th scope="col">${av(p.id, 'sm')}${esc(p.name)}</th>`).join('')}</tr></thead>
    <tbody>${St.pages.map(pg => `<tr><th scope="row">${esc(pg.label)}</th>${cols.map(p => `<td><input type="checkbox" ${pg.who.includes(p.id) ? 'checked' : ''} ${p.role === 'admin' ? 'disabled' : ''} data-chg="share" data-page="${pg.id}" data-who="${p.id}" data-k="sh-${pg.id}-${p.id}" aria-label="${esc(p.name)} can open ${esc(pg.label)}"></td>`).join('')}</tr>`).join('')}</tbody></table></div>
    <p class="fine" style="margin-top:10px">Children without a phone don't open pages. The admin always can.</p>`, { c: 'matrix' });
};
function setShare(pageId, who, on) {
  const pg = St.pages.find(p => p.id === pageId); if (!pg) return;
  pg.who = on ? [...new Set([...pg.who, who])] : pg.who.filter(x => x !== who);
  save(); O.renderShell();
  toast(on ? `${nm(who)} can open ${pg.label}` : `${nm(who)} can't open ${pg.label} now`);
}
ACT.share = el => { setShare(el.dataset.page, el.dataset.who, el.checked); paint('tshare'); };
ACT['share-tg'] = el => { const on = el.getAttribute('aria-checked') !== 'true'; el.setAttribute('aria-checked', on); setShare(el.dataset.page, el.dataset.who, on); paint('matrix'); };
const replaced = inv => inv.state === 'expired' && members().some(p => p.name === inv.name && p.chat);
function inviteActs(inv) {
  if (inv.state === 'sent') return `${chip('Waiting', 'sky')}<button type="button" class="b ghost sm" data-act="inv-copy" data-id="${inv.id}">${I.copy}Copy link</button><button type="button" class="b ghost sm" data-act="inv-wa" data-id="${inv.id}">Send on WhatsApp</button><button type="button" class="b quiet sm" data-act="inv-resend" data-id="${inv.id}" data-k="ir-${inv.id}">Resend</button><button type="button" class="b quiet sm danger-t" data-act="inv-revoke" data-id="${inv.id}">Revoke</button>`;
  if (inv.state === 'expired') return replaced(inv) ? chip('Expired') : `${chip('Expired', 'warn')}<button type="button" class="b dark sm" data-act="inv-resend" data-id="${inv.id}" data-k="ir-${inv.id}">Send a new link</button>`;
  if (inv.state === 'revoked') return chip('Revoked');
  return okChip('Used');
}
COMP.invites = () => panel('Invites', St.invites.map(inv => `<div class="inv"><div><b>${esc(inv.name)}</b> <span class="muted">· ${esc(inv.role)}</span><div class="fine">${esc(inv.when)}</div></div><div class="acts">${inviteActs(inv)}</div></div>`).join('') || '<p class="muted">No invites yet.</p>', { c: 'invites', meta: 'Single use · 7 days' });
const invOf = el => St.invites.find(i => i.id === el.dataset.id);
async function copyLink(inv) { try { await navigator.clipboard.writeText('https://' + inv.link); return true; } catch { return false; } }
ACT['inv-copy'] = async el => { const inv = invOf(el); toast(await copyLink(inv) ? 'Link copied' : `Link: ${inv.link}`); };
ACT['inv-wa'] = async el => { const inv = invOf(el); await copyLink(inv); toast('In the live app this opens WhatsApp with the link filled in. Link copied for now.'); };
ACT['inv-resend'] = el => { const inv = invOf(el); inv.state = 'sent'; inv.when = 'Sent just now · expires in 7 days'; inv.link = 'heyotie.com/join/' + code(); save(); paint('invites'); toast('New link made. The old one stops working.'); };
ACT['inv-revoke'] = async el => {
  const inv = invOf(el);
  if (!await ask({ title: `Revoke ${inv.name}'s invite?`, body: '<p>The link stops working now. You can make a new one later.</p>', yes: 'Revoke', danger: true })) return;
  inv.state = 'revoked'; inv.when = 'Revoked just now'; save(); paint('invites'); toast('Invite revoked');
};
function swatches(pid) {
  return `<div class="swatches" role="group" aria-label="Colour">${D.colours.map(([hex, name]) => {
    const owner = members().find(q => q.colour.toLowerCase() === hex.toLowerCase());
    const mine = owner?.id === pid, taken = owner && !mine;
    return `<button type="button" class="swb" style="--c:${hex}" aria-pressed="${!!mine}" ${taken ? 'disabled' : ''} aria-label="${name}${taken ? `, ${esc(owner.name)}'s colour` : ''}" title="${taken ? `${esc(owner.name)}'s colour` : name}" data-act="colour" data-who="${pid}" data-hex="${hex}" data-k="sw-${pid}-${name}"><span class="halo"></span></button>`;
  }).join('')}</div>`;
}
ACT.colour = el => {
  const p = St.people[el.dataset.who]; if (!p) return;
  p.colour = el.dataset.hex; save(); O.applyColours();
  $$('.swatches').forEach(g => { const pid = g.querySelector('.swb')?.dataset.who; if (pid) g.outerHTML = swatches(pid); });
  $(`[data-k="sw-${p.id}-${colourName(p.colour)}"]`)?.focus();
  paint('members'); paint('trip');
  toast(`${p.id === St.viewer ? 'You are' : p.name + ' is'} ${colourName(p.colour)} now, everywhere`);
  if (p.id === St.viewer) bubble(say(`${colourName(p.colour)} it is.`, `${colourName(p.colour)} suits you. Everything you own changed with it.`, `${colourName(p.colour)}. Bold choice.`), 3200);
};
function familyDrawer(d) {
  if (d === 'invite') return inviteDrawer();
  if (d === 'add') return addChildDrawer();
  const p = St.people[d];
  if (!p || p.removed) return { title: 'Not in the family', body: '<p class="muted">This person is no longer in the family.</p>' };
  const self = p.id === St.viewer;
  return { eyebrow: esc(p.roleLabel), title: p.full,
    body: `<div class="dr-sec"><div class="row" style="gap:16px">${av(p.id, 'xl')}<div><p><b>${esc(p.roleLabel)}</b>${p.age ? ` · ${p.age}` : ''}${p.level ? ` · ${esc(p.level)}` : ''}</p><p class="fine">${p.chat ? `Chats with Otie${p.joined ? ' · joined ' + esc(p.joined) : ''}` : 'No phone. Parents manage this profile.'}</p></div></div></div>
      <div class="dr-sec"><h3>Colour</h3>${swatches(p.id)}<p class="fine" style="margin-top:12px">Everything ${self ? 'you own shows' : esc(p.name) + ' owns shows'} in this colour, here and on the family calendar.</p></div>
      ${p.chat && p.role !== 'admin' ? `<div class="dr-sec"><h3>Pages ${esc(p.name)} can open</h3>${St.pages.map(pg => `<div class="set-row"><span class="lb"><b>${esc(pg.label)}</b></span><button type="button" class="tg" role="switch" aria-checked="${pg.who.includes(p.id)}" aria-label="${esc(p.name)} can open ${esc(pg.label)}" data-act="share-tg" data-page="${pg.id}" data-who="${p.id}" data-k="stg-${pg.id}"></button></div>`).join('')}</div>` : ''}
      ${p.role === 'profile' ? `<form class="dr-sec" id="pf" data-sub="save-profile" data-id="${p.id}" novalidate><h3>Profile</h3>
        ${fld('pf-name', 'Name', `<input class="in" id="pf-name" name="name" value="${esc(p.name)}" autocomplete="off" required>`, 'Add a name')}
        ${fld('pf-age', 'Age', `<input class="in" id="pf-age" name="age" type="number" inputmode="numeric" min="0" max="12" value="${p.age ?? ''}" required>`, 'Use an age from 0 to 12')}
        ${fld('pf-level', 'School level', `<select class="in" id="pf-level" name="level">${LEVELS.map(l => `<option ${l === p.level ? 'selected' : ''}>${l}</option>`).join('')}</select>`)}
        <button class="b dark" type="submit">Save profile</button></form>` : ''}`,
    foot: self || p.role === 'admin' ? `<span class="fine grow">${self ? 'This is you.' : "The admin can't be removed."}</span><button type="button" class="b quiet" data-act="drawer-close">Close</button>` : `<button type="button" class="b ghost danger-t" data-act="remove-member" data-id="${p.id}">${I.trash}Remove from the family</button><button type="button" class="b quiet" data-act="drawer-close">Close</button>` };
}
ACT['save-profile'] = form => {
  if (!check(form, { name: v => v.length > 0, age: v => v !== '' && +v >= 0 && +v <= 12 })) return;
  const p = St.people[form.dataset.id];
  p.name = form.elements.name.value.trim(); p.full = p.name + ' Tan'; p.age = +form.elements.age.value; p.level = form.elements.level.value;
  save(); paint('members'); paint('matrix'); O.renderShell(); toast('Profile saved'); O.closeDrawerRoute();
};
ACT['remove-member'] = async el => {
  const p = St.people[el.dataset.id];
  if (!await ask({ title: `Remove ${p.name} from the family?`, body: `<p>${esc(p.name)} can no longer open family pages.${p.chat ? ` ${esc(p.name)}'s own chat with Otie and own accounts stay theirs.` : ''}</p>`, yes: 'Remove', danger: true })) return;
  p.removed = true; const was = St.pages.map(pg => [pg.id, pg.who.includes(p.id)]);
  St.pages.forEach(pg => { pg.who = pg.who.filter(w => w !== p.id); });
  save(); O.closeDrawerRoute(); paint('members'); paint('matrix'); O.renderShell();
  toast(`Removed ${p.name}`, { label: 'Undo', fn: () => { p.removed = false; was.forEach(([id, on]) => { if (on) St.pages.find(pg => pg.id === id).who.push(p.id); }); save(); paint('members'); paint('matrix'); O.renderShell(); } });
};
function inviteDrawer() {
  const hasCo = members().some(p => p.role === 'coadmin');
  return { eyebrow: 'Family and access', title: 'Invite someone', sub: 'They get their own chat with Otie. The link works once, for 7 days.',
    body: `<form id="ivf" data-sub="invite" novalidate>
      ${fld('iv-name', 'Their name', '<input class="in" id="iv-name" name="name" autocomplete="off" required autofocus>', 'Add their name')}
      <div class="fld"><span class="lb" id="iv-role-l">Role</span><div class="seg" role="radiogroup" aria-labelledby="iv-role-l"><label><input type="radio" name="role" value="child" checked data-chg="iv-role"><span>Child with a phone</span></label><label><input type="radio" name="role" value="coadmin" ${hasCo ? 'disabled' : ''} data-chg="iv-role"><span>Co-admin</span></label></div>${hasCo ? `<span class="hint">${esc(members().find(p => p.role === 'coadmin').name)} is already co-admin.</span>` : ''}</div>
      <div id="iv-age-w">${fld('iv-age', 'Age', '<input class="in" id="iv-age" name="age" type="number" inputmode="numeric" min="6" max="17" required>', 'Use an age from 6 to 17', 'Children 6 and up can have their own chat. Younger ones get a profile.')}</div>
    </form>`,
    foot: `<button class="b dark" type="submit" form="ivf">Make the invite link</button><button type="button" class="b quiet" data-act="drawer-close">Cancel</button>` };
}
ACT['iv-role'] = el => { $('#iv-age-w').hidden = el.value !== 'child'; };
ACT.invite = form => {
  const child = form.elements.role.value === 'child';
  if (!check(form, { name: v => v.length > 0, ...(child ? { age: v => +v >= 6 && +v <= 17 } : {}) })) return;
  const inv = { id: 'i' + Date.now(), name: form.elements.name.value.trim(), role: child ? 'Child · own chat' : 'Co-admin', age: child ? +form.elements.age.value : null, state: 'sent', when: 'Sent just now · expires in 7 days', link: 'heyotie.com/join/' + code() };
  St.invites.unshift(inv); save(); paint('invites');
  O.openDrawer({ eyebrow: 'Invite ready', title: `${inv.name}'s link`, sub: 'Send it on WhatsApp or copy it. It works once.',
    body: `<div class="dr-sec"><div class="linkbox">${esc(inv.link)}</div></div><div class="dr-sec row"><button type="button" class="b dark" data-act="inv-wa" data-id="${inv.id}" autofocus>Send on WhatsApp</button><button type="button" class="b ghost" data-act="inv-copy" data-id="${inv.id}">${I.copy}Copy link</button></div>
      <p class="fine">When ${esc(inv.name)} opens it, they sign in, send Otie one WhatsApp message and pick how Otie talks to them.</p>`,
    foot: '<button type="button" class="b quiet" data-act="drawer-close">Done</button>' });
};
function addChildDrawer() {
  const free = D.colours.find(([h]) => !members().some(p => p.colour.toLowerCase() === h.toLowerCase()));
  return { eyebrow: 'Family and access', title: 'Add a child profile', sub: 'For a child without a phone. Parents manage it.',
    body: `<form id="acf" data-sub="add-child" novalidate>
      ${fld('ac-name', 'Name', '<input class="in" id="ac-name" name="name" autocomplete="off" required autofocus>', 'Add a name')}
      ${fld('ac-age', 'Age', '<input class="in" id="ac-age" name="age" type="number" inputmode="numeric" min="0" max="12" required>', 'Use an age from 0 to 12')}
      ${fld('ac-level', 'School level', `<select class="in" id="ac-level" name="level">${LEVELS.map(l => `<option>${l}</option>`).join('')}</select>`)}
      <p class="fine">Their colour: ${free ? `<span class="chip line"><span class="dot" style="--c:${free[0]}"></span>${free[1]}</span>` : 'none left'}. You can change it later.</p></form>`,
    foot: `<button class="b dark" type="submit" form="acf" ${free ? '' : 'disabled'}>Add profile</button><button type="button" class="b quiet" data-act="drawer-close">Cancel</button>` };
}
ACT['add-child'] = form => {
  if (!check(form, { name: v => /[a-z]/i.test(v), age: v => v !== '' && +v >= 0 && +v <= 12 })) return;
  const free = D.colours.find(([h]) => !members().some(p => p.colour.toLowerCase() === h.toLowerCase())); if (!free) return;
  const name = form.elements.name.value.trim();
  let id = name.toLowerCase().replace(/[^a-z]/g, '') || 'child'; while (St.people[id]) id += 'x';
  St.people[id] = { id, name, full: name + ' Tan', role: 'profile', roleLabel: 'Child · profile', colour: free[0], chat: false, age: +form.elements.age.value, level: form.elements.level.value };
  save(); O.applyColours(); paint('members'); paint('matrix');
  toast(`Added ${name}`); O.closeDrawerRoute();
};

/* =========================================================
   Connections (E4, E7)
   ========================================================= */
const conn = () => St.connections[St.viewer] || (St.connections[St.viewer] = { accounts: [], number: { last4: '0000', since: 'today' }, whatsapp: { linked: false, groups: [] }, plan: null });
const loadingConn = () => forced('connections') === 'loading' || !St.visited.connections;
PAGES.connections = {
  pose: 'mail',
  states: [['normal', 'Normal'], ['loading', 'Checking'], ['error', 'Account disconnected']],
  head: () => {
    const c = conn(), attention = c.accounts.some(a => a.state !== 'ok') || forced('connections') === 'error', pl = c.plan;
    return { title: 'Connections', sub: 'Your mail and calendars, your WhatsApp and your AI plan.',
      line: attention ? say('One account needs you.', 'One of your accounts needs you to sign in again. The rest are fine.', 'One account wants a fresh sign-in.')
        : pl && pl.used >= 80 ? say(`${pl.name} is at ${pl.used}% this week.`, `Your ${pl.name} plan is at ${pl.used}% this week. It resets ${pl.resets}.`, `${pl.name} is at ${pl.used}%. Pace yourself.`)
        : say('All connected.', 'Everything is connected and working.', 'All plugged in.') };
  },
  body: () => `<div class="cols"><div class="stack">${COMP.accounts()}${isParent(St.viewer) ? COMP.plans() : ''}</div><div class="stack">${COMP.plan()}${COMP.wa()}</div></div>`,
  after: () => { if (!St.visited.connections && forced('connections') !== 'loading') setTimeout(() => { St.visited.connections = true; save(); ['accounts', 'plan', 'wa'].forEach(paint); }, 900); },
  drawer: r => r.drawer === 'groups' ? groupsDrawer() : null,
};
const acctChip = (st, a) => st === 'ok' ? okChip('Connected') : st === 'attention' ? chip(`${I.alert}${esc(a.note || 'Needs you')}`, 'warn') : chip(`${I.alert}Disconnected`, 'bad');
COMP.accounts = () => {
  const c = conn(), loading = loadingConn();
  const rows = c.accounts.map(a => {
    const st = forced('connections') === 'error' && a.provider === 'Google' ? 'off' : a.state;
    return `<div class="acct"><span class="prov" aria-hidden="true">${a.provider[0]}</span><span class="nm">${esc(a.email)}</span>
      <span class="st">${loading ? '<span class="chip"><span class="spin dk"></span>Checking</span>' : acctChip(st, a)}</span><span class="sv">${esc(a.provider)} · ${esc(a.services)}${a.demo ? ' · demo' : ''}</span>
      <div class="ctl"><div class="seg" role="radiogroup" aria-label="What the family sees from ${esc(a.email)}"><label><input type="radio" name="sees-${a.id}" value="family" ${a.sees === 'family' ? 'checked' : ''} data-chg="sees" data-id="${a.id}"><span>Family items</span></label><label><input type="radio" name="sees-${a.id}" value="busy" ${a.sees === 'busy' ? 'checked' : ''} data-chg="sees" data-id="${a.id}"><span>Busy or free only</span></label></div>
      ${!loading && st !== 'ok' ? `<button type="button" class="b dark sm ${a.busy ? 'busy' : ''}" data-act="reconnect" data-id="${a.id}" data-k="rc-${a.id}">${a.busy ? '<span class="spin"></span>Reconnecting' : 'Reconnect'}</button>` : ''}
      <button type="button" class="b quiet sm danger-t" data-act="remove-acct" data-id="${a.id}">Remove</button></div></div>`;
  }).join('');
  return panel('Mail and calendars', (rows || '<p class="muted">No accounts yet. Add one so Otie can read school mail and your calendar.</p>') +
    `<div class="row" style="margin-top:14px"><button type="button" class="b ghost sm" data-act="add-acct" data-id="Google">${I.plus}Add Google account</button><button type="button" class="b ghost sm" data-act="add-acct" data-id="Microsoft">${I.plus}Add Microsoft account</button></div>`,
    { c: 'accounts', meta: 'Read and write · asks before sending' });
};
ACT.sees = el => { const a = conn().accounts.find(x => x.id === el.dataset.id); a.sees = el.value; save(); toast(el.value === 'family' ? `The family sees family items from ${a.email}` : `The family sees only busy or free from ${a.email}`); };
ACT.reconnect = async el => {
  const a = conn().accounts.find(x => x.id === el.dataset.id); if (!a || a.busy) return;
  a.busy = true; paint('accounts'); await sleep(1300);
  a.busy = false; a.state = 'ok'; delete a.note; if (forced('connections') === 'error') delete St.forced.connections;
  save(); paint('accounts'); react('celebrate', 1600); toast(`${a.email} is connected again`);
};
ACT['remove-acct'] = async el => {
  const c = conn(), a = c.accounts.find(x => x.id === el.dataset.id);
  if (!await ask({ title: `Remove ${a.email}?`, body: `<p>Otie stops reading it now and deletes the ${(a.items || 0).toLocaleString('en-GB')} items it read within 24 hours.</p><p>Items you already shared stay on the family calendar until you remove them.</p>`, yes: 'Remove and delete', danger: true })) return;
  c.accounts = c.accounts.filter(x => x !== a); save(); paint('accounts');
  toast(`Removed ${a.email}. Otie is deleting what it read.`);
  bubble(say('Removed. Deleting what I read.', `Done. I've stopped reading ${a.email} and I'm deleting what I read from it.`, 'Gone. Forgetting it now.'));
};
ACT['add-acct'] = async el => {
  const prov = el.dataset.id;
  if (!await ask({ title: `Add a ${prov} account`, body: `<p>In the live app, ${prov}'s own sign-in opens here. You pick the account and allow mail and calendar.</p><p>This prototype adds a demo account instead.</p>`, yes: 'Add a demo account' })) return;
  conn().accounts.push({ id: 'x' + Date.now(), provider: prov, email: prov === 'Google' ? 'family.demo@example.com' : 'work.demo@example.com', services: prov === 'Google' ? 'Gmail · Calendar' : 'Outlook · Calendar · Teams', state: 'ok', sees: 'family', items: 0, demo: true });
  save(); paint('accounts'); toast('Demo account added');
};
COMP.wa = () => {
  const c = conn(), w = c.whatsapp, n = c.number;
  return panel('WhatsApp', `<div class="acct"><span class="prov" aria-hidden="true">${I.chat}</span><span class="nm">Your number, ending ${esc(n?.last4 || '')}</span><span class="st">${okChip('Linked')}</span><span class="sv">Talks to Otie · since ${esc(n?.since || '')}</span></div>
    <div class="acct"><span class="prov" aria-hidden="true">${I.chat}</span><span class="nm">Your own WhatsApp</span><span class="st">${w.linked ? okChip(plural(w.groups.length, 'chat')) : chip('Not linked')}</span><span class="sv">${w.linked ? 'Otie reads only the chats you pick and never posts in them.' : 'Link it so Otie can read class and club groups.'}</span>
    ${w.linked ? `${w.groups.length ? `<div class="ctl">${w.groups.map(g => chip(esc(g), 'line')).join('')}</div>` : ''}<div class="ctl"><a class="b ghost sm" href="#/connections/groups">Change chats</a><button type="button" class="b quiet sm danger-t" data-act="unlink">Unlink</button></div>` : `<div class="ctl"><button type="button" class="b dark sm" data-act="link-wa">Link your WhatsApp</button></div>`}</div>`, { c: 'wa' });
};
ACT.unlink = async () => {
  const w = conn().whatsapp;
  if (!await ask({ title: 'Unlink your WhatsApp?', body: `<p>Otie stops reading your ${plural(w.groups.length, 'chat')} and leaves your Linked devices.</p>`, yes: 'Unlink', danger: true })) return;
  w.linked = false; w.prev = w.groups; w.groups = []; save(); paint('wa'); toast('Unlinked. Otie left your Linked devices.');
};
ACT['link-wa'] = async () => {
  if (!await ask({ title: 'Link your WhatsApp', body: '<p>In the live app you scan a code in WhatsApp, under Linked devices. Then you pick the chats Otie may read.</p><p>This prototype links a demo phone.</p>', yes: 'Link a demo phone' })) return;
  const w = conn().whatsapp; w.linked = true; w.groups = w.prev || []; save(); paint('wa'); go('#/connections/groups');
};
function groupsDrawer() {
  const w = conn().whatsapp;
  return { eyebrow: 'WhatsApp', title: 'Chats Otie may read', sub: 'Otie reads only these. It never posts in them.',
    body: `<form id="grf" data-sub="groups"><div class="checks" role="group" aria-label="Chats">${D.groupsAvailable.map(g => `<label class="ck"><input type="checkbox" name="g" value="${esc(g)}" ${w.groups.includes(g) ? 'checked' : ''}><span>${esc(g)}</span></label>`).join('')}</div></form>
      <p class="fine" style="margin-top:16px">Class, club, tuition and family chats work best. Otie skips your one-to-one chats unless you pick them.</p>`,
    foot: '<button class="b dark" type="submit" form="grf">Save</button><button type="button" class="b quiet" data-act="drawer-close">Cancel</button>' };
}
ACT.groups = form => {
  const gs = $$('input[name=g]:checked', form).map(i => i.value), w = conn().whatsapp;
  w.groups = gs; w.linked = true; save(); paint('wa'); toast(`Otie reads ${plural(gs.length, 'chat')} now`); O.closeDrawerRoute();
};
COMP.plan = () => {
  const pl = conn().plan; if (!pl) return hiddenC('plan');
  const loading = loadingConn(), tone = pl.used >= 95 ? 'bad' : pl.used >= 80 ? 'warn' : '';
  return panel('Your AI plan', `<div class="plan"><div class="between"><span class="big">${esc(pl.name)} · ${esc(pl.tier)}</span>${loading ? '<span class="chip"><span class="spin dk"></span>Checking</span>' : pl.state === 'reconnect' ? chip(I.alert + 'Sign in again', 'bad') : okChip('Connected')}</div>
    ${pl.state === 'reconnect' ? `<p class="muted">The ${esc(pl.name)} sign-in ran out. Chats and automations wait until it's back.</p>`
      : `<div><div class="between fine"><span>${pl.used}% of this week's use</span><span>Resets ${esc(pl.resets)}</span></div><div class="meter ${tone}" style="margin-top:6px" role="meter" aria-valuenow="${pl.used}" aria-valuemin="0" aria-valuemax="100" aria-label="Plan use this week"><i style="width:${pl.used}%"></i></div></div>
      ${pl.used >= 80 ? '<p class="fine">Close to the limit. Otie tells you in your chat at 85%, and again if it runs out, with when it resets.</p>' : ''}`}
    <p class="fine">Otie picks the model for each task. There is nothing to choose.</p>
    <div class="row"><button type="button" class="b ${pl.state === 'reconnect' ? 'dark' : 'ghost'} sm ${pl.busy ? 'busy' : ''}" data-act="plan-reconnect" data-k="plan-rc">${pl.busy ? `<span class="spin ${pl.state === 'reconnect' ? '' : 'dk'}"></span>Signing in` : pl.state === 'reconnect' ? 'Sign in again' : 'Reconnect'}</button><button type="button" class="b quiet sm" data-act="plan-switch">Use ${pl.name === 'Claude' ? 'ChatGPT' : 'Claude'} instead</button></div></div>`, { c: 'plan' });
};
ACT['plan-reconnect'] = async () => {
  const pl = conn().plan; if (!pl || pl.busy) return;
  pl.busy = true; paint('plan'); await sleep(1300);
  pl.busy = false; pl.state = 'ok'; save(); paint('plan'); paint('plans'); toast(`${pl.name} is connected`);
};
ACT['plan-switch'] = async () => {
  const pl = conn().plan, other = pl.name === 'Claude' ? 'ChatGPT' : 'Claude';
  if (!await ask({ title: `Use ${other} instead?`, body: `<p>In the live app, ${other === 'Claude' ? "Anthropic's" : "OpenAI's"} own sign-in opens. Your chats and automations move to that plan.</p><p>This prototype switches without signing in.</p>`, yes: `Switch to ${other}` })) return;
  Object.assign(pl, { name: other, tier: other === 'Claude' ? 'Pro' : 'Plus', used: 12, resets: 'next week', state: 'ok' });
  save(); paint('plan'); paint('plans'); toast(`Now on ${other}`);
};
COMP.plans = () => {
  if (!isParent(St.viewer)) return hiddenC('plans');
  const rows = members().filter(p => p.chat).map(p => {
    const pl = St.connections[p.id]?.plan;
    const status = !pl ? '' : pl.state === 'reconnect' ? chip('Needs to sign in again', 'warn') : `${pl.used}% used · resets ${esc(pl.resets)}`;
    const action = pl?.state === 'reconnect' && p.id !== St.viewer ? (pl.reminded ? chip('Reminder sent') : `<button type="button" class="b ghost sm" data-act="remind" data-id="${p.id}">Remind ${esc(p.name)}</button>`) : '';
    return `<tr><td><span class="row" style="gap:10px">${av(p.id, 'sm')}<b>${esc(p.name)}</b></span></td><td>${pl ? esc(pl.name + ' ' + pl.tier) : 'None'}</td><td>${status}</td><td>${action}</td></tr>`;
  }).join('');
  return panel('Family plans', `<div style="overflow-x:auto"><table class="tbl"><thead><tr><th scope="col">Person</th><th scope="col">Plan</th><th scope="col">Use</th><th scope="col"><span class="sr">Action</span></th></tr></thead><tbody>${rows}</tbody></table></div>
    <p class="fine" style="margin-top:10px">Each person's chats run on their own plan. You see the status, never their chats.</p>`, { c: 'plans' });
};
ACT.remind = el => { const pl = St.connections[el.dataset.id].plan; pl.reminded = true; save(); paint('plans'); toast(`Otie will remind ${nm(el.dataset.id)} in their chat`); };

/* =========================================================
   Vault
   ========================================================= */
const VGROUP = [['school', 'School logins'], ['booking', 'Booking sites'], ['pay', 'Payment']];
const MAY = { read: 'Read', book: 'Book', pay: 'Pay' };
PAGES.vault = {
  pose: 'eyes',
  states: [['normal', 'Normal'], ['empty', 'Empty'], ['paused', 'Paused']],
  onState: id => { St.vault.paused = id === 'paused'; save(); },
  head: () => ({ title: 'Vault', sub: 'Logins and cards Otie uses for the family. The AI never sees them.', actions: `<a class="b dark" href="#/vault/add">${I.plus}Add a login or card</a>`,
    line: St.vault.paused ? say('Paused. Nothing gets used.', "The Vault is paused, so I won't use anything in it.", 'Paused. Hands off.') : say("I use these. I don't look.", 'I keep these safe, and I never look at them.', 'Eyes closed. Promise.') }),
  body: () => `${COMP.vbar()}<div class="cols" style="margin-top:24px">${COMP.vitems()}${COMP.vlog()}</div>`,
  drawer: r => vaultDrawer(r.drawer),
};
COMP.vbar = () => panel('', `<div class="set-row" style="padding:0;border:0"><span class="lb"><b>Pause all</b><span>Otie stops using every login and card until you turn this off.</span></span><button type="button" class="tg" role="switch" aria-checked="${St.vault.paused}" aria-label="Pause all" data-act="vault-pause" data-k="vp"></button></div>
  ${St.vault.paused ? '<div class="banner" style="margin-top:14px"><span class="bt"><b>The Vault is paused</b><span>School pages keep their last data. Bookings and payments wait.</span></span></div>' : ''}`, { c: 'vbar' });
const vrow = i => `<button type="button" class="v-row" data-act="vault-open" data-id="${i.id}" data-k="vr-${i.id}"><span class="v-ic" aria-hidden="true">${I[i.group === 'pay' ? 'card' : i.group === 'booking' ? 'bed' : 'building']}</span>
  <span><span class="v-nm">${esc(i.site)}</span>${i.for && i.group !== 'pay' ? ` <span class="muted">· for ${esc(nm(i.for))}</span>` : ''}<span class="v-sub" style="display:block">${esc(i.via)} · last used ${esc(i.last)}</span></span>
  <span class="v-may">${i.may.map(m => chip(MAY[m], 'line')).join('')}${i.warn ? chip(I.alert + 'Login check', 'warn') : ''}</span>
  <span class="avs" title="Who may use it">${i.users.map(u => av(u, 'sm')).join('')}<span class="sr">May use: ${i.users.map(nm).join(', ')}</span></span></button>`;
COMP.vitems = () => {
  const items = forced('vault') === 'empty' ? [] : St.vault.items;
  if (!items.length) return `<div data-c="vitems">${panel('', `<div class="empty"><h3>Nothing in the Vault yet.</h3><p>Add a school login so Otie can read the portal, or a card so it can pay after your yes.</p><a class="b dark" href="#/vault/add">${I.plus}Add a login or card</a></div>`)}</div>`;
  return `<div class="stack" data-c="vitems">${VGROUP.map(([g, label]) => { const list = items.filter(i => i.group === g); return list.length ? panel(label, list.map(vrow).join(''), { flush: true, cls: St.vault.paused ? 'v-paused' : '' }) : ''; }).join('')}</div>`;
};
const logRow = l => { const it = St.vault.items.find(i => i.id === l.item); return `<li><span class="when fine">${esc(l.when)}</span><span><b>${esc(it?.site || 'Removed item')}</b> · ${esc(l.text)}</span>${l.ok ? okChip('OK') : chip('Stopped', 'warn')}</li>`; };
COMP.vlog = () => panel('Activity', `<ul class="log">${St.vault.log.slice(0, 9).map(logRow).join('')}</ul>`, { c: 'vlog', cls: 'rows2', meta: 'Every use, with the result' });
ACT['vault-open'] = el => go('#/vault/' + el.dataset.id);
ACT['vault-pause'] = el => {
  St.vault.paused = !St.vault.paused; if (!St.vault.paused && forced('vault') === 'paused') delete St.forced.vault;
  save(); el.setAttribute('aria-checked', St.vault.paused);
  setTimeout(() => { paint('vbar'); paint('vitems'); }, 380);
  toast(St.vault.paused ? 'Vault paused' : 'Vault on again');
  bubble(St.vault.paused ? say('Paused.', "Paused. I won't use any of it until you switch it back on.", 'Hands off. Got it.') : say('Back on.', "Back on. I'll use these again when I need them.", 'Back in business.'), 3000);
};
function vaultDrawer(d) {
  if (!d) return null;
  if (d === 'add') return vaultForm(null);
  const [kind, id] = d.split(':'), it = St.vault.items.find(i => i.id === id);
  if (!it) return { title: 'Not in the Vault', body: '<p class="muted">This item was removed.</p>', foot: '<button type="button" class="b quiet" data-act="drawer-close">Close</button>' };
  return kind === 'edit' ? vaultForm(it) : vaultDetails(it);
}
function vaultDetails(it) {
  const pay = it.group === 'pay';
  return { eyebrow: VGROUP.find(g => g[0] === it.group)[1], title: it.site + (pay ? '' : ` · ${nm(it.for)}`),
    body: `<div class="dr-sec"><dl class="dl"><dt>${pay ? 'Card' : 'Login'}</dt><dd>${esc(pay ? it.via : it.login)}</dd><dt>${pay ? 'Details' : 'Password'}</dt><dd><span class="row" style="gap:6px">${I.lock}Saved. Never shown, not even to the AI.</span></dd><dt>For</dt><dd>${esc(nm(it.for))}</dd><dt>Saved by</dt><dd>${esc(nm(it.savedBy))}</dd><dt>Last used</dt><dd>${esc(it.last)}${it.result ? ` · ${esc(it.result)}` : ''}</dd></dl>
      ${it.warn ? `<div class="banner" style="margin-top:16px"><span class="bt"><b>${esc(it.site)} wants a Singpass check</b><span>Otie asked ${esc(nm(it.savedBy))} on WhatsApp.</span></span><a class="b dark sm" href="#/vault/check/${it.id}">Do the check</a></div>` : ''}</div>
    <div class="dr-sec"><h3>Who may use it</h3><div class="checks">${adults().map(p => `<label class="ck"><input type="checkbox" data-chg="vault-user" data-id="${it.id}" value="${p.id}" ${it.users.includes(p.id) ? 'checked' : ''}><span>${esc(p.name)}</span></label>`).join('')}</div></div>
    <div class="dr-sec"><h3>What Otie may do</h3><div class="checks">${(pay ? ['pay'] : it.group === 'booking' ? ['read', 'book'] : ['read']).map(m => `<label class="ck"><input type="checkbox" data-chg="vault-may" data-id="${it.id}" value="${m}" ${it.may.includes(m) ? 'checked' : ''}><span>${MAY[m]}</span></label>`).join('')}</div>
      <p class="fine" style="margin-top:10px">${pay ? 'Otie asks before every payment, with the amount and the merchant.' : it.group === 'booking' ? 'Every booking waits for a yes on Approvals.' : 'Otie only reads. It never submits or signs anything.'}</p></div>
    <div class="dr-sec"><h3>Activity</h3><ul class="log">${St.vault.log.filter(l => l.item === it.id).map(logRow).join('') || '<li class="muted">Not used yet.</li>'}</ul></div>`,
    foot: `<a class="b dark" href="#/vault/${it.id}/edit">Edit</a><button type="button" class="b ghost danger-t" data-act="vault-remove" data-id="${it.id}">${I.trash}Remove</button>` };
}
ACT['vault-user'] = el => {
  const it = St.vault.items.find(i => i.id === el.dataset.id);
  const next = el.checked ? [...new Set([...it.users, el.value])] : it.users.filter(u => u !== el.value);
  if (!next.length) { el.checked = true; toast('At least one person has to be able to use it'); return; }
  it.users = next; save(); paint('vitems'); toast('Saved');
};
ACT['vault-may'] = el => {
  const it = St.vault.items.find(i => i.id === el.dataset.id);
  it.may = el.checked ? [...new Set([...it.may, el.value])] : it.may.filter(m => m !== el.value);
  save(); paint('vitems'); toast(el.checked ? `Otie may ${el.value} with ${it.site}` : `Otie won't ${el.value} with ${it.site}`);
};
ACT['vault-remove'] = async el => {
  const it = St.vault.items.find(i => i.id === el.dataset.id);
  if (!await ask({ title: `Remove ${it.site}?`, body: `<p>Otie can no longer use it.${it.group === 'school' ? ` ${esc(nm(it.for))}'s School page keeps what it already shows.` : ''}</p>`, yes: 'Remove', danger: true })) return;
  St.vault.items = St.vault.items.filter(i => i !== it);
  St.vault.log.unshift({ when: 'Just now', item: it.id, text: `${it.site} removed by ${nm(St.viewer)}`, ok: true });
  save(); O.closeDrawerRoute(); paint('vitems'); paint('vlog'); toast(`Removed ${it.site}`);
};
function vfFields(g, it) {
  if (g === 'pay') return `${fld('vf-site', 'Card or wallet', `<select class="in" id="vf-site" name="site">${['Card ending 4242', 'Stripe Link'].map(o => `<option ${it?.site === o ? 'selected' : ''}>${o}</option>`).join('')}</select>`, '', 'Prototype: demo cards only. No card numbers are typed here.')}
    ${fld('vf-for', 'Whose', `<select class="in" id="vf-for" name="for">${adults().map(p => `<option value="${p.id}" ${it?.for === p.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select>`)}
    <div class="fld"><span class="lb">What Otie may do</span><div class="checks"><label class="ck"><input type="checkbox" checked disabled><span>Pay, after a yes</span></label></div></div>`;
  const forList = g === 'school' ? members().filter(p => !isParent(p.id)).concat(adults()) : adults();
  return `${g === 'school' ? fld('vf-site', 'Portal', `<select class="in" id="vf-site" name="site"><option value="">Pick a portal</option>${D.platforms.map(p => { const v = p.replace(/ \(MIMS\)$/, ''); return `<option value="${esc(v)}" ${it?.site === v ? 'selected' : ''}>${esc(p)}</option>`; }).join('')}</select>`, 'Pick a portal', 'Tested platforms first. MIMS covers SLS, Classroom and Teams.')
    : fld('vf-site', 'Site', `<input class="in" id="vf-site" name="site" value="${esc(it?.site || '')}" autocomplete="off" placeholder="For example Booking.com">`, 'Add the site')}
    ${fld('vf-for', g === 'school' ? 'For' : 'Whose login', `<select class="in" id="vf-for" name="for">${forList.map(p => `<option value="${p.id}" ${it?.for === p.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select>`)}
    ${fld('vf-login', 'Username or email', `<input class="in" id="vf-login" name="login" value="${esc(it?.login || '')}" autocomplete="off" spellcheck="false">`, 'Add the username')}
    <div class="fld" id="vf-secret-f"><span class="lb" id="vf-secret-l">Password</span><div class="secret" role="group" aria-labelledby="vf-secret-l"><span class="dots" id="vf-dots" aria-live="polite">${it ? '••••••••••' : ''}</span><button type="button" class="b ghost sm" data-act="demo-secret">${it ? 'Change it with a demo password' : 'Fill a demo password'}</button></div><span class="err" id="vf-secret-err">Fill the demo password first</span>
      <div class="peek-note" style="margin-top:10px"><img class="mini-otie" src="assets/otie-eyes.png" alt="">Prototype: no real passwords here. In the live app you type it once, on this page only, and Otie never sees it.</div></div>
    <div class="fld"><span class="lb">What Otie may do</span><div class="checks"><label class="ck"><input type="checkbox" name="may" value="read" ${!it || it.may.includes('read') ? 'checked' : ''}><span>Read</span></label>${g === 'booking' ? `<label class="ck"><input type="checkbox" name="may" value="book" ${it?.may.includes('book') ? 'checked' : ''}><span>Book, after a yes</span></label>` : ''}</div></div>`;
}
function vaultForm(it) {
  const g = it?.group || 'school';
  return { eyebrow: 'Vault', title: it ? `Edit ${it.site}` : 'Add a login or card', sub: 'Saved in the family Vault. The AI never sees it.',
    body: `<form id="vf" data-sub="vault-save" data-id="${it?.id || ''}" novalidate>
      <div class="fld"><span class="lb" id="vf-type-l">Type</span><div class="seg" role="radiogroup" aria-labelledby="vf-type-l">${VGROUP.map(([k, l]) => `<label><input type="radio" name="group" value="${k}" ${g === k ? 'checked' : ''} ${it ? 'disabled' : ''} data-chg="vf-type"><span>${{ school: 'School login', booking: 'Booking site', pay: 'Payment' }[k]}</span></label>`).join('')}</div></div>
      <div id="vf-fields">${vfFields(g, it)}</div>
      <div class="fld" id="vf-users-f"><span class="lb" id="vf-users-l">Who may use it</span><div class="checks" role="group" aria-labelledby="vf-users-l">${adults().map(p => `<label class="ck"><input type="checkbox" name="users" value="${p.id}" ${(it ? it.users : [St.viewer]).includes(p.id) ? 'checked' : ''}><span>${esc(p.name)}</span></label>`).join('')}</div><span class="err" id="vf-users-err">Pick at least one person</span></div>
    </form>`,
    foot: `<button class="b dark" type="submit" form="vf">${it ? 'Save changes' : 'Save to Vault'}</button><button type="button" class="b quiet" data-act="drawer-close">Cancel</button>` };
}
ACT['vf-type'] = el => { $('#vf-fields').innerHTML = vfFields(el.value, null); };
ACT['demo-secret'] = async el => {
  const dots = $('#vf-dots'), img = $('#vf-secret-f .mini-otie'); if (!dots) return;
  el.disabled = true; dots.textContent = '';
  if (img) anim(img, 'transform', 'scale(1)', { from: 'scale(1.12, 0.84)', spring: [.45, 2.6] });
  for (let i = 0; i < 10; i++) { dots.textContent += '•'; await sleep(F(2)); }
  dots.dataset.filled = '1'; el.disabled = false; el.textContent = 'Fill it again';
  $('#vf-secret-f').classList.remove('bad');
};
ACT['vault-save'] = form => {
  const id = form.dataset.id, it = id ? St.vault.items.find(i => i.id === id) : null;
  const g = it ? it.group : form.querySelector('input[name=group]:checked').value;
  const users = $$('input[name=users]:checked', form).map(i => i.value);
  let ok = check(form, g === 'pay' ? { site: v => !!v } : { site: v => !!v, login: v => !!v });
  $('#vf-users-f').classList.toggle('bad', !users.length); if (!users.length) ok = false;
  if (g !== 'pay' && !it) { const filled = $('#vf-dots')?.dataset.filled; $('#vf-secret-f').classList.toggle('bad', !filled); if (!filled) ok = false; }
  if (!ok) return;
  const data = { group: g, site: form.elements.site.value.trim(), for: form.elements.for.value, login: g === 'pay' ? null : form.elements.login.value.trim(), users,
    may: g === 'pay' ? ['pay'] : $$('input[name=may]:checked', form).map(i => i.value) };
  if (it) Object.assign(it, data);
  else {
    const nid = 'v' + Date.now();
    St.vault.items.push({ id: nid, ...data, via: g === 'pay' ? 'Demo card' : g === 'school' ? 'Portal login' : 'Site login', savedBy: St.viewer, last: 'not yet', result: '' });
    St.vault.log.unshift({ when: 'Just now', item: nid, text: `Saved by ${nm(St.viewer)}`, ok: true });
  }
  if (forced('vault') === 'empty') delete St.forced.vault;
  save(); O.closeDrawerRoute(); paint('vitems'); paint('vlog');
  toast(it ? 'Saved' : `${data.site} is in the Vault`);
};

/* =========================================================
   Login check (E1)
   ========================================================= */
let checkRun = 0;
const chk = id => St.check[id] || 'waiting';
const CHECK_POSE = { waiting: 'eyes', opening: 'eyes', approved: 'eyes', reading: 'think', done: 'celebrate', expired: 'think', error: 'think' };
PAGES.check = {
  pose: r => CHECK_POSE[chk(r.params.id)] || 'eyes',
  states: [['waiting', 'Waiting'], ['done', 'Approved'], ['expired', 'Expired'], ['error', "Didn't work"]],
  onState: id => { St.check['sls-aarav'] = id; if (id === 'done') completeCheck('sls-aarav', true); save(); },
  head: r => {
    const ch = D.checks[r.params.id], st = chk(r.params.id);
    if (!ch) return { title: 'This check is closed' };
    const T = { waiting: 'One step needs you', opening: 'One step needs you', approved: 'Approved', reading: 'Approved', done: 'All done', expired: 'This check expired', error: "That didn't work" };
    return { eyebrow: `Login check · ${esc(ch.site)}`, title: T[st], sub: `${esc(ch.site)} wants a ${esc(ch.step)} on ${esc(nm(ch.child))}'s account before Otie can read this week's work.`,
      line: st === 'done' ? say('Done. School page updated.', `All done. ${nm(ch.child)}'s School page is up to date.`, 'Done. Fresh homework, straight from SLS.') : st === 'waiting' ? say('One tap in Singpass.', 'This takes one tap in Singpass on your phone. I wait here.', 'One tap. I promise not to look.') : '' };
  },
  body: r => COMP.check({ id: r.params.id }),
};
COMP.check = ({ id }) => {
  const ch = D.checks[id];
  if (!ch) return `<div class="check" data-c="check" data-id="${esc(id)}">${panel('', '<div class="empty"><h3>This check is closed.</h3><p>Otie asks again in your chat when it needs one.</p><a class="b ghost" href="#/home">Home</a></div>')}</div>`;
  const st = chk(id), owner = ch.owner === St.viewer;
  const steps = [['Approve it in Singpass on your phone', ['approved', 'reading', 'done'].includes(st) ? 'ok' : ['waiting', 'opening'].includes(st) ? 'on' : ''],
    ["Otie reads this week's work", st === 'done' ? 'ok' : st === 'reading' ? 'on' : ''], [`${nm(ch.child)}'s School page updates`, st === 'done' ? 'ok' : '']];
  const status = { waiting: chip('Waiting for you', 'sky'), opening: '<span class="chip sky"><span class="spin dk"></span>Waiting for Singpass</span>', approved: okChip('Approved'),
    reading: '<span class="chip sky"><span class="spin dk"></span>Reading</span>', done: okChip('Done'), expired: chip('Expired', 'warn'), error: chip("Didn't work", 'bad') }[st];
  let act;
  if (!owner) act = `<div class="banner sky"><span class="bt"><b>This check is waiting for ${esc(nm(ch.owner))}</b><span>Otie sends it only to the person who saved this login.</span></span></div>`;
  else if (st === 'waiting') act = `<button type="button" class="b dark wide" data-act="check-open" data-id="${id}" data-k="ck-open">Open Singpass</button><p class="fine" style="margin-top:12px">Otie never sees your Singpass details. This check stays open until ${esc(ch.expires)}.</p>`;
  else if (['opening', 'approved', 'reading'].includes(st)) act = '<p class="fine" role="status">Keep this page open. It moves on by itself.</p>';
  else if (st === 'done') act = `<a class="b dark wide" href="#/p/school/${ch.child}" data-k="ck-done">Open ${esc(nm(ch.child))}'s School page</a><p class="fine" style="margin-top:12px">The same news is in your WhatsApp chat.</p>`;
  else if (st === 'expired') act = `<button type="button" class="b dark wide" data-act="check-retry" data-id="${id}" data-k="ck-retry">Ask Otie to try again</button><p class="fine" style="margin-top:12px">Until then, the School page shows Monday's SLS work.</p>`;
  else act = `<button type="button" class="b dark wide" data-act="check-retry" data-id="${id}" data-k="ck-retry">Try again</button><p class="fine" style="margin-top:12px">${esc(ch.site)} didn't accept the check. Nothing changed on the account.</p>`;
  return `<div class="check" data-c="check" data-id="${id}">${panel('', `<div class="site"><span class="v-ic" style="width:48px;height:48px;border-radius:14px;background:#EFEDE8;display:grid;place-items:center" aria-hidden="true">${I.building}</span><div><p><b>${esc(ch.site)} · ${esc(nm(ch.child))}</b></p><p class="fine">${esc(ch.step)}</p></div><span style="margin-left:auto">${status}</span></div>
    <ol class="steps">${steps.map(([t, c]) => `<li class="${c}">${esc(t)}</li>`).join('')}</ol><div style="margin-top:24px">${act}</div>`, { cls: 'glass' })}</div>`;
};
function showCheck(id) {
  const r = O.cur; if (!r || r.page !== 'check') return;
  O.setHead(PAGES.check.head(r)); paint('check'); setPose(PAGES.check.pose(r));
  $('[data-c="check"] [data-k]')?.focus({ preventScroll: true });
}
function completeCheck(id, quiet) {
  St.check[id] = 'done'; St.school.aarav.checked = true; St.school.aarav.refreshed = 'just now';
  const v = St.vault.items.find(i => i.id === id); if (v) { v.warn = false; v.last = 'just now'; v.result = "Read this week's work"; }
  if (!quiet) St.vault.log.unshift({ when: 'Just now', item: id, text: "Read this week's work after Maya's Singpass check", ok: true });
  const a = St.automations.find(x => x.id === 'a5'); if (a) { a.ok = true; a.result = 'Sent'; a.last = 'just now'; }
  save();
}
ACT['check-open'] = async el => {
  const id = el.dataset.id, run = ++checkRun;
  delete St.forced.check;
  St.check[id] = 'opening'; save(); showCheck(id);
  await sleep(1900); if (run !== checkRun) return;
  St.check[id] = 'approved'; save(); showCheck(id);
  await sleep(800); if (run !== checkRun) return;
  St.check[id] = 'reading'; save(); showCheck(id);
  await sleep(1500); if (run !== checkRun) return;
  completeCheck(id); showCheck(id);
  bubble(say('Done. School page updated.', `All done. ${nm(D.checks[id].child)}'s School page is up to date.`, 'Done. Fresh homework, straight from SLS.'));
};
ACT['check-retry'] = el => { checkRun++; delete St.forced.check; St.check[el.dataset.id] = 'waiting'; save(); showCheck(el.dataset.id); };

/* =========================================================
   Automations
   ========================================================= */
const FREQ = { daily: 'Every day', weekdays: 'Weekdays', weekly: 'Every week', monthly: 'Every month', event: 'When mail arrives' };
const whenText = a => a.freq === 'event' ? (a.event || FREQ.event) : `${FREQ[a.freq]}${a.freq === 'weekly' && a.day ? ' on ' + a.day : ''} at ${t12(a.time)}`;
const myAutos = () => forced('automations') === 'empty' ? [] : St.automations.filter(a => a.who === St.viewer);
PAGES.automations = {
  pose: 'think',
  states: [['normal', 'Normal'], ['empty', 'None yet'], ['error', 'A run failed']],
  head: () => {
    const pl = St.connections[St.viewer]?.plan, bad = myAutos().filter(a => a.on && (!a.ok || (forced('automations') === 'error' && a.id === 'a2'))).length;
    return { title: 'Automations', sub: `Jobs Otie runs for you${pl ? ` on your ${esc(pl.name)} plan` : ''}. Each one tells you what it did.`, actions: `<a class="b dark" href="#/automations/add">${I.plus}Add an automation</a>`,
      line: bad ? say(`${plural(bad, 'job')} need a look.`, `${bad === 1 ? 'One job needs' : bad + ' jobs need'} a look. The rest ran fine.`, `${plural(bad, 'job')} tripped up. Easy fix.`) : say('All running.', 'Everything ran on time.', 'All humming along.') };
  },
  body: () => `<div class="stack">${COMP.autos()}${COMP.sugg()}</div>`,
  drawer: r => r.drawer === 'add' ? autoForm(null) : r.drawer?.startsWith('edit:') ? autoForm(St.automations.find(a => a.id === r.drawer.slice(5)) || null, true) : null,
};
COMP.autos = () => {
  const list = myAutos(), failing = forced('automations') === 'error';
  if (!list.length) return panel('', '<div class="empty"><h3>No automations yet.</h3><p>Pick one of the suggestions. Otie runs it on your plan and tells you what it did.</p></div>', { c: 'autos' });
  return panel('Running for you', list.map(a => {
    const bad = !a.ok || (failing && a.id === 'a2'), why = failing && a.id === 'a2' ? 'Gmail did not respond' : a.result;
    return `<div class="au ${a.on ? '' : 'off'}"><button type="button" class="tg" role="switch" aria-checked="${a.on}" aria-label="${esc(a.name)}" data-act="auto-tg" data-id="${a.id}" data-k="atg-${a.id}"></button>
      <div><div class="au-nm">${esc(a.name)}</div><div class="au-sub"><span>${I.clock}${esc(whenText(a))}</span><span class="avs">${a.to.map(p => av(p, 'sm')).join('')}<span class="sr">For ${a.to.map(nm).join(', ')}</span></span>
      <span>${!a.on ? 'Paused' : bad ? `${chip(I.alert + 'Last run: ' + esc(why), 'warn')}${a.fix ? ` <a class="b link sm" href="${a.fix}">Fix it</a>` : ''}` : `Last run ${esc(a.last)} · ${esc(a.result)}`}</span></div></div>
      <a class="b quiet sm" href="#/automations/${a.id}" aria-label="Edit ${esc(a.name)}">Edit</a></div>`;
  }).join(''), { c: 'autos', flush: true });
};
COMP.sugg = () => {
  const list = St.suggestions.filter(s => !s.added);
  return list.length ? panel('Suggested for you', `<div class="sugg">${list.map(s => `<div class="s"><b>${esc(s.name)}</b><span>${esc(whenText(s))}</span><button type="button" class="b ghost sm" data-act="auto-add-s" data-id="${s.id}" data-k="sg-${s.id}">${I.plus}Add</button></div>`).join('')}</div>`, { c: 'sugg' }) : hiddenC('sugg');
};
function addAuto(a) {
  St.automations.push(a); if (forced('automations') === 'empty') delete St.forced.automations;
  save(); paint('autos'); paint('sugg');
  requestAnimationFrame(() => $(`[data-k="atg-${a.id}"]`)?.closest('.au')?.classList.add('pop'));
  react('celebrate', 1500);
}
ACT['auto-add-s'] = el => {
  const s = St.suggestions.find(x => x.id === el.dataset.id); if (!s || s.added) return;
  s.added = true;
  addAuto({ id: 'a' + Date.now(), who: St.viewer, name: s.name, freq: s.freq, time: s.time, day: s.day, on: true, to: [St.viewer], last: 'not yet', result: 'First run tonight', ok: true });
  toast(`Added "${s.name}"`);
};
ACT['auto-tg'] = el => {
  const a = St.automations.find(x => x.id === el.dataset.id); a.on = !a.on; save();
  el.setAttribute('aria-checked', a.on); el.closest('.au').classList.toggle('off', !a.on);
  setTimeout(() => paint('autos'), 400);
  toast(a.on ? `${a.name} is on` : `Paused ${a.name}`);
};
function autoForm(a, editing) {
  if (editing && !a) return { title: 'Not found', body: '<p class="muted">This automation was removed.</p>', foot: '<button type="button" class="b quiet" data-act="drawer-close">Close</button>' };
  const left = St.suggestions.filter(s => !s.added);
  return { eyebrow: 'Automations', title: a ? 'Edit automation' : 'Add an automation', sub: a ? `Runs on your ${esc(St.connections[St.viewer]?.plan?.name || 'AI')} plan.` : 'Start from a suggestion or say it in your own words.',
    body: `${a ? '' : `<div class="dr-sec"><h3>Suggestions</h3><div class="checks">${left.map(s => `<button type="button" class="b ghost sm" data-act="auto-pick" data-id="${s.id}">${esc(s.name)}</button>`).join('') || '<span class="muted">You added all of them.</span>'}</div></div>`}
    <form id="af" data-sub="auto-save" data-id="${a?.id || ''}" novalidate>
      ${fld('af-name', 'What Otie does', `<input class="in" id="af-name" name="name" value="${esc(a?.name || '')}" autocomplete="off" required ${a ? '' : 'autofocus'}>`, 'Say what Otie should do', 'For example: remind me when library books are due.')}
      ${fld('af-freq', 'When', `<select class="in" id="af-freq" name="freq" data-chg="af-freq">${Object.entries(FREQ).map(([k, l]) => `<option value="${k}" ${(a?.freq || 'daily') === k ? 'selected' : ''}>${l}</option>`).join('')}</select>`)}
      <div id="af-time-w" ${a?.freq === 'event' ? 'hidden' : ''}>${fld('af-time', 'Time', `<input class="in" id="af-time" name="time" type="time" value="${a?.time || '18:00'}">`, 'Pick a time')}</div>
      <div class="fld" id="af-to-f"><span class="lb" id="af-to-l">Who hears about it</span><div class="checks" role="group" aria-labelledby="af-to-l">${members().filter(p => p.chat).map(p => `<label class="ck"><input type="checkbox" name="to" value="${p.id}" ${(a ? a.to : [St.viewer]).includes(p.id) ? 'checked' : ''}><span>${esc(p.name)}</span></label>`).join('')}</div><span class="err" id="af-to-err">Pick at least one person</span></div>
    </form>`,
    foot: `<button class="b dark" type="submit" form="af">${a ? 'Save' : 'Add'}</button>${a ? `<button type="button" class="b ghost danger-t" data-act="auto-remove" data-id="${a.id}">${I.trash}Remove</button>` : ''}<button type="button" class="b quiet" data-act="drawer-close">Cancel</button>` };
}
ACT['af-freq'] = el => { $('#af-time-w').hidden = el.value === 'event'; };
ACT['auto-pick'] = el => {
  const s = St.suggestions.find(x => x.id === el.dataset.id), f = $('#af'); if (!s || !f) return;
  f.elements.name.value = s.name; f.elements.freq.value = s.freq; f.elements.time.value = s.time || '18:00'; f.dataset.sugg = s.id;
  $('#af-time-w').hidden = s.freq === 'event'; f.elements.name.focus();
};
ACT['auto-save'] = form => {
  const freq = form.elements.freq.value, to = $$('input[name=to]:checked', form).map(i => i.value);
  let ok = check(form, { name: v => v.length > 2, ...(freq === 'event' ? {} : { time: v => /^\d\d:\d\d$/.test(v) }) });
  $('#af-to-f').classList.toggle('bad', !to.length); if (!to.length) ok = false;
  if (!ok) return;
  const data = { name: form.elements.name.value.trim(), freq, time: form.elements.time.value, to, event: freq === 'event' ? 'When mail arrives' : undefined };
  const a = form.dataset.id && St.automations.find(x => x.id === form.dataset.id);
  if (a) { Object.assign(a, data); save(); paint('autos'); toast('Saved'); }
  else {
    const s = form.dataset.sugg && St.suggestions.find(x => x.id === form.dataset.sugg); if (s) s.added = true;
    addAuto({ id: 'a' + Date.now(), who: St.viewer, ...data, on: true, last: 'not yet', result: 'First run soon', ok: true }); toast(`Added "${data.name}"`);
  }
  O.closeDrawerRoute();
};
ACT['auto-remove'] = async el => {
  const a = St.automations.find(x => x.id === el.dataset.id);
  if (!await ask({ title: `Remove "${a.name}"?`, body: '<p>Otie stops running it. You can add it again later.</p>', yes: 'Remove', danger: true })) return;
  const idx = St.automations.indexOf(a); St.automations.splice(idx, 1); save(); O.closeDrawerRoute(); paint('autos');
  toast(`Removed "${a.name}"`, { label: 'Undo', fn: () => { St.automations.splice(idx, 0, a); save(); paint('autos'); } });
};

/* =========================================================
   Settings
   ========================================================= */
const sample = k => ({ direct: 'PTM Fri 4pm. Booked.', warm: `Morning, ${viewerName()}! The PTM is on Friday at 4. I've booked it for you.`, playful: "PTM, Friday at 4. Booked. You're welcome." })[k];
const TIMES = ['16:00', '17:00', '17:30', '18:00', '18:30', '19:00', '19:30', '20:00', '21:00'];
const QFROM = ['21:00', '21:30', '22:00', '22:30', '23:00'], QTO = ['06:00', '06:30', '07:00', '07:30', '08:00'];
const opts = (list, val) => [...new Set([...list, val])].sort().map(t => `<option value="${t}" ${t === val ? 'selected' : ''}>${t12(t)}</option>`).join('');
PAGES.settings = {
  pose: () => O.talk(),
  head: () => ({ title: 'Settings', sub: `Just for you, ${esc(viewerName())}. The family doesn't see these.`, line: sample(O.talk()) }),
  body: () => `<div class="cols">${COMP.setTalk()}${COMP.setMore()}</div>`,
};
COMP.setTalk = () => {
  const st = St.settings[St.viewer];
  const choices = [['direct', 'Short and direct', 'One line. Facts first.'], ['warm', 'Warm', 'Friendly, a little more detail.'], ['playful', 'Playful', 'Light, with some otter humour.']];
  return `<div class="stack" data-c="setTalk">${panel('How Otie talks to you', `<div role="radiogroup" aria-label="How Otie talks to you">${choices.map(([k, t, s]) => `<button type="button" class="opt" role="radio" aria-checked="${st.talk === k}" tabindex="${st.talk === k ? 0 : -1}" data-act="talk" data-id="${k}" data-k="talk-${k}"><span class="t1">${t}</span><span class="t2">${s}</span>${k === 'direct' ? '<span class="tag">Recommended</span>' : ''}<span class="ring"></span></button>`).join('')}</div>
    <p class="fine">Recommended from how you write your mail. Only your own chat changes.</p>`)}
    ${panel('Your colour', `${swatches(St.viewer)}<p class="fine" style="margin-top:12px">Everything you own shows in this colour, on Family Week and the family calendar. A crossed-out colour belongs to someone else.</p>`)}</div>`;
};
COMP.setMore = () => {
  const st = St.settings[St.viewer], p = O.me(), pl = St.connections[St.viewer]?.plan;
  return `<div class="stack" data-c="setMore">${panel('Messages', `
    <div class="set-row"><span class="lb"><b>Daily summary</b><span>One message with what's coming up.</span></span><span class="row"><select class="in" aria-label="Summary time" data-chg="set-summary" ${st.summaryOn ? '' : 'disabled'}>${opts(TIMES, st.summary)}</select><button type="button" class="tg" role="switch" aria-checked="${st.summaryOn}" aria-label="Daily summary" data-act="set-tg" data-id="summaryOn" data-k="tg-sum"></button></span></div>
    <div class="set-row"><span class="lb"><b>Quiet hours</b><span>No messages from Otie, except a login check you started.</span></span><span class="times"><select class="in" aria-label="Quiet from" data-chg="set-quiet" data-id="quietFrom">${opts(QFROM, st.quietFrom)}</select><span class="muted">to</span><select class="in" aria-label="Quiet until" data-chg="set-quiet" data-id="quietTo">${opts(QTO, st.quietTo)}</select></span></div>
    <div class="set-row"><span class="lb"><b>Backup email</b><span>If WhatsApp is down, the same message and link go to ${esc(p.email || 'your email')}.</span></span><button type="button" class="tg" role="switch" aria-checked="${st.backup}" aria-label="Backup email" data-act="set-tg" data-id="backup" data-k="tg-bk"></button></div>`)}
    ${panel('AI plan', `<div class="set-row"><span class="lb"><b>${pl ? esc(pl.name + ' · ' + pl.tier) : 'No plan connected'}</b><span>Otie picks the model for each task.</span></span><a class="b ghost sm" href="#/connections">Manage</a></div>`)}
    ${panel('Leave or delete', `<div class="set-row"><span class="lb"><b>Leave the ${esc(D.meta.family)}</b><span>Your own chat and accounts stay yours.</span></span><button type="button" class="b ghost sm danger-t" data-act="leave">Leave</button></div>
      <div class="set-row"><span class="lb"><b>Delete my account and data</b><span>Otie deletes what it read within 24 hours.</span></span><button type="button" class="b ghost sm danger-t" data-act="delete">Delete</button></div>`)}</div>`;
};
ACT.talk = el => {
  const st = St.settings[St.viewer]; st.talk = el.dataset.id; save();
  $$('[data-act="talk"]').forEach(b => { const on = b.dataset.id === st.talk; b.setAttribute('aria-checked', on); b.tabIndex = on ? 0 : -1; });
  setPose(st.talk); bubble(sample(st.talk));
};
ACT['set-tg'] = el => {
  const st = St.settings[St.viewer], k = el.dataset.id; st[k] = !st[k]; save();
  el.setAttribute('aria-checked', st[k]);
  if (k === 'summaryOn') el.closest('.set-row').querySelector('select').disabled = !st[k];
  toast(k === 'summaryOn' ? (st[k] ? `Summary at ${t12(st.summary)}` : 'No daily summary') : st[k] ? 'Backup email on' : 'Backup email off');
};
ACT['set-summary'] = el => { St.settings[St.viewer].summary = el.value; save(); toast(`Summary at ${t12(el.value)}`); };
ACT['set-quiet'] = el => { const st = St.settings[St.viewer]; st[el.dataset.id] = el.value; save(); toast(`Quiet from ${t12(st.quietFrom)} to ${t12(st.quietTo)}`); };
ACT.leave = async () => {
  const admin = O.me().role === 'admin', co = members().find(p => p.role === 'coadmin');
  if (!await ask({ title: `Leave the ${D.meta.family}?`, body: `<p>You can no longer open family pages. Your own chat with Otie and your own accounts stay yours.</p>${admin && co ? `<p>${esc(co.name)} becomes the admin.</p>` : ''}`, yes: 'Leave the family', danger: true })) return;
  St.gone[St.viewer] = 'left'; save(); O.route(true);
};
ACT.delete = async () => {
  if (!await ask({ title: 'Delete your account and data?', body: '<p>Otie stops reading your accounts now and deletes everything it read within 24 hours. Your chat history goes too.</p><p>This cannot be undone.</p>', yes: 'Delete everything', danger: true, type: 'DELETE' })) return;
  St.gone[St.viewer] = 'deleted'; save(); O.route(true);
};

/* =========================================================
   Family Week (E2, handover)
   ========================================================= */
let wkDay = D.meta.todayIndex;
const wkHide = new Set();
PAGES.week = {
  pose: 'peek',
  states: [['normal', 'Normal'], ['loading', 'Loading'], ['empty', 'Empty week'], ['error', 'A calendar failed']],
  head: () => {
    const clashes = St.week.filter(i => isClash(i) && i.d >= 0).length / 2, gaps = St.week.filter(i => i.gap && !i.owner && !i.hidden).length;
    return { eyebrow: `${D.meta.weekLabel} · ${D.meta.family}`, title: 'This week', sub: 'Updated 5 min ago, from every connected calendar, school portal and chat.',
      line: forced('week') === 'empty' ? say('Empty week.', 'Nothing on the calendar this week.', 'An empty week. Rare.') : (clashes || gaps) ? say(`${plural(clashes + gaps, 'thing')} to sort out.`, `Mostly sorted. ${plural(clashes + gaps, 'thing')} still need someone.`, `Nearly perfect. ${plural(clashes + gaps, 'gap')} to fill.`) : say('All sorted.', 'Everything has an owner this week.', 'Everyone has a job. Love it.') };
  },
  body: () => {
    if (forced('week') === 'loading') return `<div aria-busy="true" aria-label="Loading">${skel(52)}<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:10px;margin-top:18px">${Array.from({ length: 7 }, () => skel(380)).join('')}</div></div>`;
    return `${COMP.changes()}${forced('week') === 'error' ? `<div class="banner bad fi" style="margin-bottom:14px"><span class="bt"><b>Outlook didn't respond at 7:40am</b><span>Maya's work calendar shows what Otie had at 6:10am. Otie tries again in 15 minutes.</span></span><button type="button" class="b ghost sm" data-act="wk-retry">Try now</button></div>` : ''}${COMP.wktools()}${COMP.grid()}<div style="margin-top:24px">${COMP.flags()}</div>`;
  },
  drawer: r => r.drawer ? weekDrawer(r.drawer.slice(5)) : null,
};
COMP.changes = () => {
  if (St.seen || !St.changes.length || forced('week') === 'empty') return hiddenC('changes');
  return `<div class="changes fi" data-c="changes"><span class="lbl">Changed since you last looked</span>${St.changes.slice(0, 4).map(c => `<button type="button" class="chip" data-act="wk-open" data-id="${c.item}">${esc(c.text)}</button>`).join('')}<button type="button" class="b link sm" data-act="wk-seen" style="margin-left:auto">Mark as seen</button></div>`;
};
COMP.wktools = () => {
  const ppl = members().filter(p => St.week.some(i => i.owner === p.id));
  return `<div class="toolbar fi" data-c="wktools"><div class="row" role="group" aria-label="Show items for">${ppl.map(p => `<button type="button" class="pf" aria-pressed="${!wkHide.has(p.id)}" data-act="wk-filter" data-id="${p.id}" data-k="pf-${p.id}">${av(p.id)}${esc(p.name)}</button>`).join('')}</div><span class="grow"></span><span class="fine">One owner per item, in their colour.</span></div>`;
};
function wkCard(i) {
  const req = St.requests.find(r => r.item === i.id && r.state === 'waiting'), clash = isClash(i), dim = i.owner && wkHide.has(i.owner);
  const tags = [i.otie ? chip('Otie added', 'sky') : '', i.was ? `<span class="was">was ${esc(nm(i.was))}'s</span>` : '', clash ? chip('Clash', 'bad') : '', req ? `<span class="was">asked ${esc(nm(req.to))}</span>` : ''].join('');
  const label = `${D.days[i.d]}, ${t12(i.t)}, ${i.title}. ${i.owner ? nm(i.owner) + "'s" : 'No owner yet'}.${clash ? ' Clash.' : ''}${req ? ` Asked ${nm(req.to)}.` : ''}`;
  return `<button type="button" class="wk-it ${i.gap && !i.owner ? 'gap' : ''} ${clash ? 'clash' : ''} ${req ? 'asked' : ''} ${dim ? 'dim' : ''}" style="--c:var(--p-${i.owner || 'maya'})${req ? `;--c2:var(--p-${req.to})` : ''}" data-act="wk-open" data-id="${i.id}" data-k="wi-${i.id}" aria-label="${esc(label)}">
    <span class="tm">${t12(i.t)} · ${i.owner ? esc(nm(i.owner)) : 'No one yet'}</span><span class="tt">${esc(i.title)}</span><span class="ss">${esc(i.sub)}</span>${tags ? `<span class="tags">${tags}</span>` : ''}</button>`;
}
COMP.grid = () => {
  if (forced('week') === 'empty') return `<div data-c="grid">${panel('', "<div class=\"empty\"><h3>Nothing on the calendar this week.</h3><p>When school mail, calendars or chats add something, it shows here in the owner's colour.</p></div>")}</div>`;
  const items = St.week.filter(i => !i.hidden);
  const cols = D.days.map((d, k) => { const list = items.filter(i => i.d === k).sort(byTime); const [wd, dn] = d.split(' ');
    return `<div class="wk-col ${k === D.meta.todayIndex ? 'today' : ''}" role="listitem" aria-label="${d}${k === D.meta.todayIndex ? ', today' : ''}"><div class="wk-dl"><span>${wd}</span><span>${k === D.meta.todayIndex ? 'Today' : dn}</span></div>${list.map(wkCard).join('') || '<span class="fine" style="padding:4px">Free</span>'}</div>`; }).join('');
  const day = items.filter(i => i.d === wkDay).sort(byTime);
  return `<div data-c="grid" class="fi"><div class="wk-scroll"><div class="wk" role="list" aria-label="This week">${cols}</div></div>
    <div class="dayv"><div class="daytabs" role="tablist" aria-label="Day">${D.days.map((d, k) => `<button type="button" role="tab" aria-selected="${k === wkDay}" data-act="wk-day" data-id="${k}" data-k="dt-${k}">${k === D.meta.todayIndex ? 'Today' : d}</button>`).join('')}</div>
    <div class="daylist" role="tabpanel" aria-label="${D.days[wkDay]}">${day.map(wkCard).join('') || '<p class="muted">Nothing on this day.</p>'}</div></div></div>`;
};
COMP.flags = () => {
  if (forced('week') === 'empty') return hiddenC('flags');
  const gaps = St.week.filter(i => i.gap && !i.owner && !i.hidden);
  const pick = item('thu-pick'), call = item('thu-call');
  const rows = [...gaps.map(i => `<div class="flag"><span class="ft"><b>Pickup gap · ${D.days[i.d]}, ${t12(i.t)}</b>${esc(i.title)}. ${esc(i.sub)}.</span><a class="b dark sm" href="#/p/week/${i.id}">Find someone</a></div>`),
    pick && isClash(pick) ? `<div class="flag"><span class="ft"><b>Clash · ${D.days[pick.d]}, ${t12(call.t)}</b>${esc(nm(call.owner))}'s ${esc(call.title.toLowerCase())} runs into ${esc(pick.title.toLowerCase())} at ${t12(pick.t)}.</span><a class="b ghost sm" href="#/p/week/${pick.id}">Ask someone</a></div>` : ''].filter(Boolean);
  return rows.length ? panel('Needs a look', `<div class="flags">${rows.join('')}</div>`, { c: 'flags' }) : panel('Needs a look', '<p class="muted">Nothing. Every item has an owner and nothing clashes.</p>', { c: 'flags' });
};
function weekDrawer(id) {
  const i = item(id);
  if (!i || i.hidden) return { title: 'Not on the calendar', body: '<p class="muted">This item was removed or undone.</p>', foot: '<button type="button" class="b quiet" data-act="drawer-close">Close</button>' };
  const v = St.viewer, req = St.requests.find(r => r.item === i.id && r.state === 'waiting'), mine = i.owner === v, clash = isClash(i);
  const others = members().filter(p => p.chat && p.id !== v && p.id !== i.owner);
  let act = '', foot = '<button type="button" class="b quiet" data-act="drawer-close">Close</button>';
  if (req) {
    act = `<div class="banner sky"><span class="bt"><b>Waiting for ${esc(nm(req.to))}</b><span>Otie asked in ${esc(nm(req.to))}'s chat. Both of you hear when it's settled.</span></span><button type="button" class="b ghost sm" data-act="req-cancel" data-id="${req.id}">Cancel the ask</button></div>
      ${req.to !== v ? `<p style="margin-top:12px"><button type="button" class="b link sm" data-act="viewer-as" data-id="${req.to}">Answer as ${esc(nm(req.to))} (prototype)</button></p>` : ''}`;
  } else if ((mine || !i.owner) && others.length) {
    act = `<form id="ho" data-sub="ask-take" data-id="${i.id}"><div class="fld"><span class="lb" id="ho-l">${i.owner ? 'Ask someone to take it' : 'Who can take it?'}</span><div class="owner-pick" role="radiogroup" aria-labelledby="ho-l">${others.map((p, k) => `<label><input type="radio" name="to" value="${p.id}" ${k === 0 ? 'checked' : ''}>${av(p.id, 'sm')}<span>${esc(p.name)}</span></label>`).join('')}</div><span class="hint">The ask goes to their chat. If they say yes, the item changes to their colour.</span></div></form>`;
    foot = `<button class="b dark" type="submit" form="ho">${i.owner ? 'Send the ask' : 'Ask them'}</button>${!i.owner ? `<button type="button" class="b ghost" data-act="take" data-id="${i.id}">I'll take it</button>` : ''}<button type="button" class="b quiet" data-act="drawer-close">Close</button>`;
  } else if (!mine && i.owner) {
    foot = `<button type="button" class="b dark" data-act="take" data-id="${i.id}" data-k="take-${i.id}">Take it from ${esc(nm(i.owner))}</button><button type="button" class="b quiet" data-act="drawer-close">Close</button>`;
  }
  return { eyebrow: `${D.days[i.d]} · ${t12(i.t)}`, title: i.title, sub: esc(i.sub),
    body: `<div class="dr-sec"><dl class="dl"><dt>Owner</dt><dd><span class="row" style="gap:8px">${av(i.owner, 'sm')}${i.owner ? esc(nm(i.owner)) : 'No one yet'}${i.owner ? `<span class="chip line"><span class="dot" style="--c:var(--p-${i.owner})"></span>${esc(colourName(St.people[i.owner].colour))}</span>` : ''}</span>${i.was ? `<p class="fine" style="margin-top:6px">Was ${esc(nm(i.was))}'s. This note goes after 24 hours.</p>` : ''}</dd>
      <dt>From</dt><dd>${src(i.kind, i.src)}${i.otie ? '<p class="fine" style="margin-top:4px">Otie added this.</p>' : ''}</dd><dt>Shows on</dt><dd>Family Week and the shared family calendar, in the owner's colour</dd></dl>
      ${clash ? `<div class="banner bad" style="margin-top:16px"><span class="bt"><b>Clash</b><span>${esc(item(i.clash).title)} at ${t12(item(i.clash).t)} overlaps.</span></span></div>` : ''}</div>${act ? `<div class="dr-sec">${act}</div>` : ''}`, foot };
}
ACT['wk-open'] = el => go('#/p/week/' + el.dataset.id);
ACT['wk-seen'] = () => { St.seen = true; save(); paint('changes'); paint('pages'); toast('Marked as seen'); };
ACT['wk-filter'] = el => { const id = el.dataset.id; wkHide.has(id) ? wkHide.delete(id) : wkHide.add(id); paint('wktools'); paint('grid'); };
ACT['wk-day'] = el => { wkDay = +el.dataset.id; paint('grid'); };
ACT['wk-retry'] = async el => { el.innerHTML = '<span class="spin dk"></span>Trying'; await sleep(1100); delete St.forced.week; save(); refresh(); toast('Outlook is back. Family Week is up to date.'); };
ACT['ask-take'] = form => {
  const i = item(form.dataset.id), to = form.elements.to?.value; if (!i || !to) return;
  St.requests.push({ id: 'r' + Date.now(), item: i.id, from: St.viewer, to, state: 'waiting' }); save();
  paintWeekBits(); O.openDrawer(weekDrawer(i.id));
  toast(`Asked ${nm(to)} in their chat`);
  bubble(say(`Asked ${nm(to)}.`, `I've asked ${nm(to)}. I'll tell you as soon as they answer.`, `Asked ${nm(to)}. Fingers crossed.`), 3600);
};
ACT.take = el => {
  const i = item(el.dataset.id); if (!i) return;
  const from = handover(i, St.viewer);
  paintWeekBits(); O.openDrawer(weekDrawer(i.id)); react('celebrate');
  toast(from ? `Told ${nm(from)} in their chat` : 'Told the family');
  bubble(say(`${i.title} is yours.`, `${i.title} is yours now. ${from ? `I've told ${nm(from)}.` : 'Thanks for stepping in.'}`, `${i.title}: yours. Hero move.`), 3600);
};
ACT['req-cancel'] = el => { const r = St.requests.find(x => x.id === el.dataset.id); r.state = 'cancelled'; save(); paintWeekBits(); O.openDrawer(weekDrawer(r.item)); toast('Ask cancelled'); };
ACT['viewer-as'] = el => { St.viewer = el.dataset.id; save(); location.hash = '#/home'; O.route(true); toast(`Viewing as ${nm(el.dataset.id)}`); };

/* =========================================================
   School (E5, E1)
   ========================================================= */
let scFilter = 'all';
const SC_CHIP = { due: ['Due', 'sky'], late: ['Late', 'bad'], done: ['Done', 'ok'], test: ['Test', ''], grade: ['Grade', ''], form: ['Form', 'warn'], news: ['News', 'line'] };
const srcKind = s => /voice/i.test(s) ? 'voice' : /mail/i.test(s) ? 'mail' : 'portal';
PAGES.school = {
  pose: 'school',
  states: [['normal', 'Normal'], ['loading', 'Loading'], ['error', 'Portal error'], ['empty', 'Nothing due']],
  head: r => {
    const c = r.params.child, s = D.school[c], st = St.school[c] || {}, own = St.viewer === c, stale = c === 'aarav' && !St.school.aarav.checked;
    const it = schoolItems(c), due = it.filter(i => i.type === 'due').length, late = it.filter(i => i.type === 'late').length;
    const kids = Object.keys(D.school).filter(k => O.pageOk('school-' + k));
    return { eyebrow: own ? 'School' : `School · ${esc(nm(c))}`, title: own ? 'Your school week' : s.title,
      sub: `Updated ${esc(st.refreshed || (c === 'aarav' && St.school.aarav.checked ? 'just now' : '5 min ago'))} · ${esc(s.sources.map(x => x.name).join(', '))}`,
      actions: `${!own && kids.length > 1 ? `<nav class="seg" aria-label="Child">${kids.map(k => `<a href="#/p/school/${k}" ${k === c ? 'aria-current="page"' : ''}>${esc(nm(k))}</a>`).join('')}</nav>` : ''}<button type="button" class="b ghost sm" data-act="sc-refresh" data-id="${c}" data-k="sc-rf">${I.refresh}Refresh</button>`,
      line: stale ? say('SLS needs a login check.', "SLS is waiting for a Singpass check, so this page shows Monday's SLS work.", 'SLS wants a Singpass check first.')
        : say(`${due} due, ${late} late.`, `${own ? 'You have' : nm(c) + ' has'} ${due} due this week${late ? ` and ${late} late` : ''}.`, `${due} due${late ? `, ${late} late` : ''}. Could be worse.`) };
  },
  body: r => forced('school') === 'loading' ? `<div class="cols"><div class="stack">${skelPanel(4)}${skelPanel(2)}</div><div class="stack">${skelPanel(3)}</div></div>` : COMP.school({ child: r.params.child }),
  sync: () => {},
};
function scRow(i, own) {
  const [l, tone] = SC_CHIP[i.type];
  const right = i.type === 'grade' ? `<span class="grade">${esc(i.grade)}</span>` : i.type === 'form' ? (i.signed ? okChip('Signed') : own ? chip('A parent signs this') : `<button type="button" class="b ghost sm" data-act="sc-form" data-id="${i.id}">Sign in Parents Gateway ${I.external}</button>`) : chip(l, tone);
  return `<div class="sc-it"><div><span class="tt">${esc(i.title)}</span> ${i.isNew ? '<span class="new">New</span>' : ''}</div><div class="rt">${right}</div><div class="meta"><span>${esc(i.when)}</span>${i.sub ? `<span>${esc(i.sub)}</span>` : ''}${src(srcKind(i.src), i.src)}</div></div>`;
}
COMP.school = ({ child: c }) => {
  const s = D.school[c], own = St.viewer === c, stale = c === 'aarav' && !St.school.aarav.checked;
  let items = schoolItems(c);
  if (forced('school') === 'empty') items = items.filter(i => ['news', 'done', 'grade'].includes(i.type));
  const n = t => items.filter(i => i.type === t && !(t === 'form' && i.signed)).length;
  const filters = [['all', 'All', items.length], ['due', 'Due', n('due')], ['late', 'Late', n('late')], ['test', 'Tests', n('test')], ['grade', 'Grades', n('grade')], ['form', 'Forms', n('form')]].filter(([k, , x]) => k === 'all' || x);
  if (!filters.some(f => f[0] === scFilter)) scFilter = 'all';
  const shown = scFilter === 'all' ? items : items.filter(i => i.type === scFilter);
  const sec = (title, types) => { const list = shown.filter(i => types.includes(i.type)); return list.length ? panel(title, list.map(i => scRow(i, own)).join('')) : ''; };
  const banner = stale ? (own ? `<div class="banner fi"><span class="bt"><b>SLS is waiting for a login check</b><span>${esc(nm('maya'))} approves it on their phone. Until then this page shows Monday's SLS work.</span></span></div>`
    : `<div class="banner fi"><span class="bt"><b>SLS is waiting for a Singpass check</b><span>This page shows Monday's SLS work until then.</span></span><a class="b dark sm" href="#/vault/check/sls-aarav">Do the check</a></div>`) : '';
  const err = forced('school') === 'error' ? `<div class="banner bad fi"><span class="bt"><b>${esc(s.sources[1]?.name || s.sources[0].name)} didn't respond at 7:40am</b><span>These items are from 6:10am. Otie tries again in 15 minutes.</span></span><button type="button" class="b ghost sm" data-act="sc-refresh" data-id="${c}">Try now</button></div>` : '';
  const main = sec('Due and late', ['late', 'due', 'done']) + sec('Tests', ['test']) + sec('Grades', ['grade']) + sec('Forms to sign', ['form']);
  return `<div data-c="school" data-child="${c}" class="stack">${banner}${err}
    <div class="sc-sum fi" role="group" aria-label="Show">${filters.map(([k, l, x]) => `<button type="button" aria-pressed="${scFilter === k}" data-act="sc-filter" data-id="${k}" data-k="scf-${k}"><b>${x}</b><span>${l}</span></button>`).join('')}</div>
    <div class="cols"><div class="stack">${main || panel('', `<div class="empty"><h3>Nothing due.</h3><p>Otie checks ${esc(s.sources.map(x => x.name).join(', '))} every day and tells you when something new comes in.</p></div>`)}</div>
    <div class="stack">${sec('Announcements', ['news'])}${COMP.sources({ child: c })}</div></div></div>`;
};
COMP.sources = ({ child: c }) => {
  const s = D.school[c], st = St.school[c] || {};
  return panel('Sources', `<ul class="srcs">${s.sources.map(x => {
    const stale = x.state === 'stale' && !(c === 'aarav' && St.school.aarav.checked);
    const when = st.refreshing && !stale ? 'Checking now' : stale ? `Last read ${x.when}` : `Read ${st.refreshed || x.when}`;
    return `<li>${st.refreshing && !stale ? '<span class="spin dk" aria-hidden="true"></span>' : stale ? '<span class="stale-dot" aria-hidden="true"></span>' : '<span class="ok-dot" aria-hidden="true"></span>'}<span class="grow"><b>${esc(x.name)}</b></span><span class="fine">${esc(when)}</span></li>`;
  }).join('')}</ul>`, { c: 'sources', attrs: `data-child="${c}"` });
};
ACT['sc-filter'] = el => { scFilter = el.dataset.id; paint('school'); };
ACT['sc-form'] = () => toast('Parents Gateway opens in the live app. Only a parent can sign there.');
ACT['sc-refresh'] = async el => {
  const c = el.dataset.id, st = St.school[c] || (St.school[c] = {}); if (st.refreshing) return;
  st.refreshing = true; paint('sources'); await sleep(1300);
  st.refreshing = false; st.refreshed = 'just now'; if (forced('school') === 'error') delete St.forced.school;
  save(); paint('school');
  const r = O.cur; if (r?.page === 'school') O.setHead(PAGES.school.head(r), false);
  bubble(c === 'aarav' && !St.school.aarav.checked ? say('Refreshed. SLS still needs the check.', 'Everything else is fresh. SLS still needs the Singpass check.', 'Fresh. Except SLS, which wants that check.') : say('Up to date.', 'All up to date.', 'Fresh as it gets.'), 3400);
};

/* =========================================================
   Trip (E3)
   ========================================================= */
PAGES.trip = {
  pose: r => St.trips[r.params.id]?.bookings.every(b => b.status === 'booked') ? 'celebrate' : 'wave',
  states: [['normal', 'Normal'], ['loading', 'Loading'], ['booked', 'All booked']],
  head: r => {
    const t = St.trips[r.params.id], all = forced('trip') === 'booked', hotel = t.bookings.find(b => b.id === 'hotel');
    return { eyebrow: `Trip · ${esc(t.dates)}`, title: t.title, sub: esc(t.short),
      actions: `<span class="avs" title="Going">${t.travellers.map(p => av(p)).join('')}<span class="sr">Going: ${t.travellers.map(nm).join(', ')}</span></span><button type="button" class="b ghost sm" data-act="trip-share">Share</button>`,
      line: all || hotel.status === 'booked' ? say('Booked. See you in Penang.', 'The big things are booked. Penang is going to be lovely.', 'Booked. Pack the sunscreen.') : hotel.status === 'waiting' && canBook() ? say('The hotel needs your yes.', 'Everything is planned. The hotel just needs your yes.', 'Penang is ready. The hotel is waiting on you.') : say('The hotel is not booked.', "The hotel isn't booked yet.", 'No hotel yet. Beach camping?') };
  },
  body: r => forced('trip') === 'loading' ? `<div class="cols"><div class="stack">${skelPanel(2)}${skelPanel(5)}</div><div class="stack">${skelPanel(2)}${skelPanel(3)}</div></div>` : COMP.trip({ id: r.params.id }),
};
const canBook = () => isParent(St.viewer);
const tripStatus = (x, all) => all && ['planned', 'waiting'].includes(x.status) && (x.price || x.approval) ? 'booked' : x.status;
COMP.trip = ({ id }) => {
  const t = St.trips[id], all = forced('trip') === 'booked';
  const bookings = t.bookings.map(b => { const st = tripStatus(b, all); return `<div class="bk"><span class="bk-ic" aria-hidden="true">${I[b.kind === 'Flights' ? 'plane' : 'bed']}</span><span class="tt">${esc(b.title)}</span>
    <span class="rt">${st === 'booked' ? okChip('Booked') : st === 'waiting' ? chip(canBook() ? 'Waiting for your yes' : "Waiting for a parent's yes", 'sky') : chip('Not booked')}<span class="fine">${money(b.price)}</span></span>
    <span class="sub2">${esc(b.sub)} · ${esc(b.src)}${st === 'booked' && (b.ref || all) ? ` · Ref ${esc(b.ref || 'PNG-55821')}` : ''}</span>
    ${!canBook() ? '' : st === 'waiting' ? `<span style="grid-column:2 / -1;margin-top:8px"><a class="b dark sm" href="#/approvals/${b.approval}">Review and say yes</a></span>` : st === 'planned' && b.approval ? `<span style="grid-column:2 / -1;margin-top:8px"><button type="button" class="b dark sm" data-act="trip-book" data-trip="${t.id}" data-id="${b.id}">Book</button></span>` : ''}</div>`; }).join('');
  const days = t.days.map(d => `<div class="day"><h3>${esc(d.d)}</h3>${d.items.map(i => { const st = tripStatus(i, all);
    const right = st === 'booked' ? okChip('Booked') : st === 'free' ? chip('No booking needed') : !canBook() ? chip('Not booked yet') : st === 'waiting' ? `<a class="b ghost sm" href="#/approvals/${i.approval}">Waiting for your yes</a>` : i.approval ? `<button type="button" class="b dark sm" data-act="trip-book" data-trip="${t.id}" data-id="${i.id}" data-k="tb-${i.id}">Book · ${money(i.price)}</button>` : chip('Planned');
    return `<div class="ditem"><span class="tm">${esc(i.t)}</span><div><div class="tt">${esc(i.title)}</div>${i.pick ? `<div class="pk">${av(i.pick, 'sm')}${esc(nm(i.pick))}'s pick</div>` : ''}</div><div class="rt">${right}</div></div>`; }).join('')}</div>`).join('');
  const priced = [...t.bookings, ...t.days.flatMap(d => d.items)].filter(x => x.price);
  const spent = priced.filter(x => tripStatus(x, all) === 'booked').reduce((s, x) => s + x.price, 0);
  const picks = t.days.flatMap(d => d.items.filter(i => i.pick).map(i => ({ ...i, day: d.d })));
  return `<div class="cols" data-c="trip" data-id="${id}"><div class="stack">
      ${panel('Flights and stay', bookings, { meta: `Updated ${esc(t.updated)}` })}
      ${panel('Day by day', `<div class="days">${days}</div>`, { cls: 'rows2' })}</div>
    <div class="stack">
      ${panel('Budget', `<div class="between"><span class="grade">${money(spent)}</span><span class="fine">of ${money(t.budget)} planned</span></div><div class="meter" style="margin-top:10px" role="meter" aria-valuenow="${spent}" aria-valuemin="0" aria-valuemax="${t.budget}" aria-label="Booked so far"><i style="width:${Math.min(100, Math.round(spent / t.budget * 100))}%"></i></div><p class="fine" style="margin-top:10px">Booked so far. Hawker dinner and the gardens are free.</p>`)}
      ${panel('One pick each', `<ul class="picks">${t.travellers.map(p => { const pk = picks.find(x => x.pick === p); return `<li>${av(p)}<span><b>${esc(nm(p))}</b>${pk ? `${esc(pk.title)} · ${esc(pk.day.split(' ')[0])}` : '<span class="muted">No pick yet</span>'}</span></li>`; }).join('')}</ul>`)}
      ${COMP.tshare()}</div></div>`;
};
COMP.tshare = () => {
  const pg = St.pages.find(p => p.id === 'trip-penang');
  return panel('Shared with', `${members().map(p => `<div class="share-row"><span class="who">${av(p.id, 'sm')}${esc(p.name)}</span>${p.role === 'admin' ? '<span class="fine">Always</span>' : p.chat ? `<button type="button" class="tg" role="switch" aria-checked="${pg.who.includes(p.id)}" aria-label="Share the Penang trip with ${esc(p.name)}" data-act="share-tg" data-page="${pg.id}" data-who="${p.id}" data-k="ts-${p.id}"></button>` : '<span class="fine">No phone</span>'}</div>`).join('')}
    <p class="fine" style="margin-top:8px">Only the people you pick can open this page.</p>`, { c: 'tshare', attrs: 'id="share"' });
};
ACT['trip-share'] = () => { const s = $('#share'); if (!s) return; s.scrollIntoView({ block: 'center', behavior: O.reduced() ? 'auto' : 'smooth' }); setTimeout(() => { $('#share .tg')?.focus({ preventScroll: true }); s.classList.add('flash'); setTimeout(() => s.classList.remove('flash'), 1700); }, 350); };
ACT['trip-book'] = el => {
  const x = tripItem(el.dataset.trip, el.dataset.id); if (!x) return;
  let a = St.approvals.find(q => q.id === x.approval);
  if (!a) { a = { ...JSON.parse(JSON.stringify(D.bookable[x.approval])), status: 'waiting' }; St.approvals.push(a); }
  else { a.status = 'waiting'; a.failedOnce = false; }
  x.status = 'waiting'; save(); O.renderShell();
  toast('Sent to Approvals. Nothing is booked until you say yes.');
  go('#/approvals/' + a.id);
};

/* =========================================================
   Sign in, no access, gone, missing
   ========================================================= */
const gate = (body, pose) => `<div class="gate fi">${panel('', body, { cls: 'glass' })}</div>`;
const signinBody = () => gate(`<p class="muted">Sign in with the account you joined the family with.</p><div class="stackb"><button type="button" class="b ghost wide" data-act="signin" data-id="google" data-k="si-g">Continue with Google</button><button type="button" class="b ghost wide" data-act="signin" data-id="microsoft">Continue with Microsoft</button></div><p class="fine" style="margin-top:16px">New to Otie? <a class="b link sm" href="index.html">Start a family space</a></p>`);
const BLOCK = {
  signin: { pose: 'wave', head: { title: 'Sign in to see this page', sub: 'Otie pages are only for family members.' }, body: signinBody },
  private: { pose: 'think', head: { title: 'This page is private to its family', sub: 'If you think you should see it, ask the person who sent you the link.' }, body: () => gate('<p class="muted">You are signed in, but not as a member of this family.</p><div class="stackb"><button type="button" class="b ghost" data-act="signout">Sign in with another account</button></div>') },
  parents: { pose: 'school', head: { title: 'Only parents can open this', sub: 'Ask Maya or Arjun if you need something here.' }, body: () => gate('<div class="stackb"><a class="b dark" href="#/home">Back to Home</a></div>') },
  notshared: { pose: 'think', head: { title: "This page isn't shared with you", sub: 'A parent can share it from Family and access.' }, body: () => gate('<div class="stackb"><a class="b dark" href="#/home">Back to Home</a></div>') },
  left: { pose: 'wave', head: { title: `You left the ${D.meta.family}`, sub: 'Your own chat with Otie and your own accounts stay yours.' }, body: () => gate('<p class="muted">The family can invite you again any time.</p><div class="stackb"><a class="b dark" href="index.html">Start your own family space</a></div>') },
  deleted: { pose: 'think', head: { title: 'Your account is being deleted', sub: 'Otie stopped reading your accounts. Everything it read is gone within 24 hours.' }, body: () => gate('<p class="muted">Thanks for trying Otie.</p><div class="stackb"><a class="b ghost" href="index.html">Start again</a></div>') },
};
PAGES.blocked = { pose: r => BLOCK[r.block]?.pose || 'think', head: r => ({ ...BLOCK[r.block].head }), body: r => BLOCK[r.block].body() };
PAGES.signin = {
  pose: 'wave',
  head: () => ['out', 'stranger'].includes(St.viewer) ? BLOCK.signin.head : { title: `You're signed in, ${viewerName()}`, sub: 'Pick up where you left off.' },
  body: () => ['out', 'stranger'].includes(St.viewer) ? signinBody() : gate('<div class="stackb"><a class="b dark" href="#/home">Go to Home</a></div>'),
};
PAGES.missing = { pose: 'think', head: () => ({ title: "We couldn't find that page", sub: 'The link may be old, or the page was removed.' }), body: () => gate('<div class="stackb"><a class="b dark" href="#/home">Go to Home</a></div>') };
ACT.signin = () => { St.viewer = 'maya'; save(); if (location.hash === '#/signin') location.hash = '#/home'; O.route(true); toast('Signed in as Maya'); };
ACT.signout = () => { St.viewer = 'out'; save(); O.route(true); };

/* radio groups move with the arrow keys */
document.addEventListener('keydown', e => {
  const r = e.target.closest?.('[role=radio]');
  if (!r || !['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return;
  const all = $$('[role=radio]', r.closest('[role=radiogroup]')), i = all.indexOf(r);
  const n = all[(i + (e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : all.length - 1)) % all.length];
  e.preventDefault(); n.focus(); n.click();
});

window.OP_START();
})();
