/* Otie onboarding prototype.
   The five onboarding screens from the launch film, made clickable. Timings are the film's frame counts
   at 30 fps; the easings and springs are the same curves (Motion Lab tokens). */

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const F = frames => Math.round(frames * 1000 / 30);
const esc = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const EASE = {
  enter: 'cubic-bezier(.16,1,.3,1)',   // ease-out-expo
  quint: 'cubic-bezier(.22,1,.36,1)',  // ease-out-quint
  exit: 'cubic-bezier(.7,0,.84,0)',    // ease-in-expo
};
const CHECK = '<svg viewBox="0 0 14 14"><path d="M3 7.5l2.6 2.5L11 4.5" stroke="#fff" stroke-width="2.2" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const CHECK_SPAN = `<span class="chk">${CHECK}</span>`;

// spring progress 0..1 at time t (s); zeta = damping ratio, hz = speed
function spring(t, zeta, hz) {
  if (t <= 0) return 0;
  const w = 2 * Math.PI * hz;
  if (zeta >= 1) return 1 - Math.exp(-w * t) * (1 + w * t);
  const wd = w * Math.sqrt(1 - zeta * zeta);
  return 1 - Math.exp(-zeta * w * t) * (Math.cos(wd * t) + (zeta * w / wd) * Math.sin(wd * t));
}
const springs = {};
function springTiming(zeta, hz) { // the spring as a CSS linear() easing, so the Web Animations API can play it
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

// Animate one CSS property from its current value. A new call on the same property takes over smoothly.
function anim(el, prop, to, { from, dur = F(14), ease = EASE.quint, delay = 0, spring: sp } = {}) {
  el._a = el._a || {};
  const start = from ?? getComputedStyle(el)[prop];
  if (el._a[prop]) el._a[prop].cancel();
  const timing = sp ? springTiming(...sp) : { duration: dur, easing: ease };
  const a = el.animate([{ [prop]: start }, { [prop]: to }], { ...timing, delay, fill: 'both' });
  el._a[prop] = a;
  return a.finished.then(() => {
    if (el._a[prop] === a) { el.style[prop] = to; a.cancel(); el._a[prop] = null; }
  }, () => {});
}
function rise(el, delay, dist, dur = F(14), ease = EASE.quint) {
  anim(el, 'opacity', '1', { from: '0', dur, ease, delay });
  return anim(el, 'transform', 'translateY(0px)', { from: `translateY(${dist}px)`, dur, ease, delay });
}

/* ---------- state ---------- */
const stage = $('#stage');
const steps = $$('.step');
const PROG = [1, 3, 6, 7, 8]; // where each screen sits in the 9-step sign-up (steps 2, 4, 5 and 9 are not drawn yet)
const OTTERS = ['mail', 'think', 'warm', 'playful', 'direct', 'phone', 'eyes', 'school'];
const S = { step: -1, moving: false, signedIn: false, email: 'maya@example.com', connected: [false, false, false],
  talk: null, colour: null, family: [false, false, false], saved: false, otter: null, disc: false, playing: false, editing: false };
const line = key => ($(`#copy [data-e="${key}"]`)?.textContent || key).trim();
const pw = $('#pw');

function fit() {
  const s = Math.min(innerWidth / 1920, innerHeight / 1080);
  stage.style.transform = `translate(${(innerWidth - 1920 * s) / 2}px, ${(innerHeight - 1080 * s) / 2}px) scale(${s})`;
}
addEventListener('resize', fit);
fit();

/* ---------- screens ---------- */
function splitWords(el) {
  if (el.dataset.src === undefined) el.dataset.src = el.textContent.trim();
  el.innerHTML = el.dataset.src.split(/\s+/).map(w => `<span class="w"><span>${esc(w)}</span></span>`).join(' ');
}
function enterStep(i) {
  const el = steps[i];
  el.hidden = false; el.style.opacity = 1; el.style.filter = 'none';
  const st = $('.st', el);
  if (S.editing) st.textContent = st.dataset.src ?? st.textContent;
  else {
    splitWords(st);
    $$('.w>span', st).forEach((s, k) => anim(s, 'transform', 'translateY(0%)', { from: 'translateY(112%)', ease: EASE.enter, delay: F(1 + k * 2) }));
  }
  rise($('.ss', el), F(6), 8, F(14), EASE.enter);
  $$('.fi', el).forEach((r, k) => rise(r, F(9 + k * 3), 14));
}
async function exitStep(i) {
  const el = steps[i];
  anim(el, 'filter', 'grayscale(1)', { from: 'grayscale(0)', dur: F(6), ease: EASE.exit });
  await anim(el, 'opacity', '0', { dur: F(6), ease: EASE.exit });
  el.hidden = true;
}
function progress(i) {
  $('#plabel').textContent = `${PROG[i]} of 9`;
  anim($('#pfill'), 'width', `${PROG[i] / 9 * 100}%`, { delay: F(2) });
}

async function go(i) {
  if (i < 0 || i >= steps.length || i === S.step || S.moving) return;
  S.moving = true;
  bubbleOff();
  if (document.activeElement === pw) pw.blur();
  if (S.step >= 0) await exitStep(S.step);
  else rise($('#pcard'), F(4), 28, F(16));
  fillBefore(i);
  S.step = i;
  history.replaceState(null, '', `?step=${i + 1}`);
  progress(i);
  enterStep(i);
  stageFor(i);
  $$('#dev [data-go]').forEach(b => b.classList.toggle('on', +b.dataset.go === i));
  if (i === 0 && !S.signedIn) setTimeout(() => S.step === 0 && !S.signedIn && bubble('say.hi', [1376, 64], F(38)), F(18));
  S.moving = false;
}
const next = () => { if (S.step === 2 && !S.talk) pickTalk('direct', true); go(S.step + 1); };

// Jumping ahead (toolbar, arrow keys, ?step=) fills in the screens before it, as if they were done.
function fillBefore(i) {
  if (i > 0 && !S.signedIn) completeSignIn('google', true);
  if (i > 1) S.connected.forEach((c, n) => c || completeConnect(n, true));
  if (i > 2) { if (!S.talk) pickTalk('direct', true); if (!S.colour) pickColour($('.sw'), true); }
  if (i > 3) S.family.forEach((d, n) => d || completeInvite(n, true));
}

/* ---------- the right side: Otie, the colour disc, the card, the bubble ---------- */
function placeOtters() {
  OTTERS.forEach(k => {
    const el = $('#o_' + k), h = k === 'think' || k === 'eyes' ? 560 : 600, w = h * el.naturalWidth / el.naturalHeight;
    Object.assign(el.style, { left: 1612 - w / 2 + 'px', top: 1000 - h + 'px', height: h + 'px', width: w + 'px' });
  });
}
function otter(k) {
  if (S.otter === k) return;
  const prev = S.otter && $('#o_' + S.otter), el = k && $('#o_' + k);
  S.otter = k;
  if (prev) { // the old pose squashes out in two frames
    anim(prev, 'transform', 'translateX(0px) scale(1.06, 0.88)', { dur: F(2), ease: 'linear' });
    anim(prev, 'opacity', '0', { dur: F(2), ease: 'linear' });
  }
  if (!el) return;
  if (!prev) { // first entrance slides in from the right
    anim(el, 'transform', 'translateX(0px) scale(1, 1)', { from: 'translateX(360px) scale(1, 1)', spring: [.6, 1.8] });
    anim(el, 'opacity', '1', { from: '0', dur: F(4), ease: 'linear' });
  } else { // the new pose lands squashed and springs up
    anim(el, 'transform', 'translateX(0px) scale(1, 1)', { from: 'translateX(0px) scale(1.1, 0.84)', spring: [.45, 2.6] });
    anim(el, 'opacity', '1', { from: '0', dur: F(2), ease: 'linear' });
  }
}
function bob(k, amt) { // a small squash on each connection or invite
  if (S.otter !== k) return;
  $('#o_' + k).animate([{ transform: 'scale(1, 1)' }, { transform: `scale(${1 + amt}, ${1 - amt})` }, { transform: 'scale(1, 1)' }], { duration: F(10), easing: 'ease-in-out' });
}
const peek = $('#opeek');
function stageFor(i) {
  if (i === 0) {
    anim(peek, 'transform', 'translateY(0px)', { spring: [.55, 1.8], delay: F(10) });
    otter(null);
    if (S.disc) { S.disc = false; anim($('#disc'), 'opacity', '0', { dur: F(6), ease: EASE.exit }); }
  } else {
    anim(peek, 'transform', 'translateY(210px)', { dur: F(8), ease: EASE.exit });
    if (!S.disc) {
      S.disc = true;
      anim($('#disc'), 'transform', 'scale(1)', { from: 'scale(0.7)', spring: [.7, 1.6] });
      anim($('#disc'), 'opacity', '1', { from: '0', dur: F(8), ease: 'linear' });
    }
    otter(i === 1 ? 'mail' : i === 2 ? S.talk || 'think' : i === 4 && S.saved ? 'school' : 'phone');
  }
}
const cardRow = n => $('#r' + n).classList.add('on');

let bubbleId = 0;
function bubble(key, [x, y], hold = 0) {
  const b = $('#bubble'), t = $('#btext'), id = ++bubbleId;
  t.textContent = line(key); t.dataset.e = key;
  if (S.editing) makeEditable(t);
  b.style.left = x + 'px'; b.style.top = y + 'px'; b.style.visibility = 'visible';
  anim(b, 'transform', 'scale(1)', { from: 'scale(0.86)', spring: [.55, 3] });
  anim(b, 'opacity', '1', { from: '0', dur: F(3), ease: 'linear' });
  if (hold) setTimeout(() => id === bubbleId && bubbleOff(), hold);
}
function bubbleOff() {
  const b = $('#bubble'), id = ++bubbleId;
  if (b.style.visibility !== 'visible') return;
  anim(b, 'transform', 'scale(0.9)', { dur: F(4), ease: EASE.exit });
  anim(b, 'opacity', '0', { dur: F(4), ease: EASE.exit }).then(() => { if (id === bubbleId) b.style.visibility = 'hidden'; });
}

/* ---------- 1 · sign in ---------- */
const press = async b => { b.classList.add('press'); await sleep(F(4)); b.classList.remove('press'); };
async function signIn(btn) {
  if (S.signedIn || btn.classList.contains('busy')) return;
  await press(btn);
  btn.classList.add('busy'); $('.state', btn).textContent = line('s1.signing');
  await sleep(F(20));
  completeSignIn(btn.dataset.provider);
}
function completeSignIn(provider, quiet) {
  const btn = $(`.signin[data-provider="${provider}"]`);
  S.signedIn = true; S.email = provider === 'microsoft' ? 'maya.work@example.com' : 'maya@example.com';
  btn.classList.remove('busy'); btn.classList.add('done'); $('.state', btn).textContent = line('s1.signed');
  $('#goktxt').textContent = `${line('s1.signedas')} ${S.email}`;
  if (quiet) $('#gok').style.opacity = 1; else rise($('#gok'), F(2), 10, F(12), EASE.enter);
  $('#pemail').textContent = S.email; $('#psk').hidden = true; $('#pname').hidden = false;
  if (!S.colour) $('#pav').style.background = '#9C9790';
  if (!quiet) peek.animate([{ transform: 'translateY(0px)' }, { transform: 'translateY(-14px)' }, { transform: 'translateY(0px)' }], { duration: F(8), easing: 'ease-in-out' });
}

/* ---------- 2 · accounts ---------- */
async function connect(n) {
  const row = $$('#st2 .conn')[n];
  if (S.connected[n] || row.classList.contains('busy')) return;
  row.classList.add('busy');
  await sleep(450);
  completeConnect(n);
}
function completeConnect(n, quiet) {
  const row = $$('#st2 .conn')[n];
  S.connected[n] = true;
  row.classList.remove('busy'); row.classList.add('done');
  $('.state', row).innerHTML = CHECK_SPAN + esc(line(n === 2 ? 's2.linked' : 's2.connected'));
  cardRow(n + 1);
  if (!quiet) bob('mail', .04);
}

/* ---------- 3 · how Otie talks, your colour ---------- */
function pickTalk(k, quiet) {
  S.talk = k;
  $$('#st3 .opt').forEach(o => o.classList.toggle('sel', o.dataset.talk === k));
  $('#ptalk').textContent = $(`#st3 .opt[data-talk="${k}"] .t1`).textContent.trim();
  cardRow(4);
  if (!quiet) { otter(k); bubble('say.' + k, [1240, 236]); }
}
function pickColour(sw, quiet) {
  const first = !S.colour;
  S.colour = sw.dataset.colour;
  $$('#st3 .sw').forEach(s => s.classList.toggle('sel', s === sw));
  const fill = $('#discfill');
  fill.style.background = S.colour;
  if (first) anim(fill, 'transform', 'scale(1)', { from: 'scale(0)', delay: quiet ? 0 : F(1) });
  $('#pav').style.background = S.colour; $('#pdot').style.background = S.colour; $('#pcol').textContent = sw.dataset.name;
  cardRow(5);
}

/* ---------- 4 · family ---------- */
function completeInvite(n, quiet) {
  if (S.family[n]) return;
  S.family[n] = true;
  const row = $$('#st4 .member')[n];
  row.classList.add('done');
  $('.state', row).innerHTML = CHECK_SPAN + esc(line(n === 2 ? 's4.added' : 's4.sent'));
  cardRow(6);
  $$('#favs .fav')[n].classList.add('on');
  if (!quiet) bob('phone', .035);
}
async function sendAll() {
  await press($('#sendall'));
  for (let n = 0; n < 3; n++) if (!S.family[n]) { completeInvite(n); await sleep(F(12)); }
  await sleep(F(16));
  go(4);
}

/* ---------- 5 · school logins ---------- */
pw.addEventListener('focus', () => {
  if (S.saved) return;
  $('#pwf').classList.add('on');
  otter('eyes');
  bubble('say.eyes', [1512, 318]);
});
pw.addEventListener('blur', () => {
  $('#pwf').classList.remove('on');
  if (S.saved || S.step !== 4) return;
  bubbleOff();
  otter('phone');
});
pw.addEventListener('keydown', e => { if (e.key === 'Enter') saveVault(); });
$('#vbtn').addEventListener('mousedown', e => e.preventDefault()); // keep the password field focused, so Otie keeps his eyes covered
async function typeInto(el, text) { for (const c of text) { el.value += c; await sleep(F(2)); } }
async function saveVault() {
  if (S.saved) return;
  if (!pw.value) { pw.focus(); await typeInto(pw, 'Rainbow-2014'); await sleep(300); }
  await press($('#vbtn'));
  S.saved = true;
  $('#vbtn').classList.add('done');
  $('.state', $('#vbtn')).innerHTML = CHECK_SPAN + esc(line('s5.saved'));
  pw.blur();
  bubbleOff();
  otter('school');
  cardRow(7);
}

/* ---------- clicks and keys ---------- */
stage.addEventListener('click', e => {
  if (S.editing || S.playing) return;
  const t = e.target;
  let el;
  if ((el = t.closest('.signin'))) return void signIn(el).then(() => sleep(1000)).then(() => S.step === 0 && go(1));
  if ((el = t.closest('.conn .act'))) return void connect($$('#st2 .conn').indexOf(el.closest('.conn')));
  if ((el = t.closest('.opt'))) return void pickTalk(el.dataset.talk);
  if ((el = t.closest('.sw'))) return void pickColour(el);
  if ((el = t.closest('.member .act'))) return void completeInvite($$('#st4 .member').indexOf(el.closest('.member')));
  if (t.closest('#sendall')) return void sendAll();
  if (t.closest('#vbtn')) return void saveVault();
  if (t.closest('.next')) return void next();
  if (t.closest('#pwf')) pw.focus();
});
$('#dev').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.go) go(+b.dataset.go);
  else if (b.id === 'playbtn') location.href = '?step=1&play';
  else if (b.id === 'editbtn') setEditing(!S.editing);
  else if (b.id === 'resetbtn') location.href = '?step=1';
  else if (b.id === 'hidebtn') { $('#dev').classList.add('off'); toast('Press H to show the controls'); }
});
addEventListener('keydown', e => {
  const t = e.target;
  if (t.isContentEditable) {
    if (e.key === 'Enter') { e.preventDefault(); t.blur(); }
    if (e.key === 'Escape') { t.textContent = t.dataset.orig; t.blur(); }
    return;
  }
  if (t === pw) return;
  if ((e.key === 'Enter' || e.key === ' ') && t.matches?.('[role=button]')) { e.preventDefault(); t.click(); return; }
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const k = e.key.toLowerCase();
  if (e.key === 'ArrowRight') go(S.step + 1);
  else if (e.key === 'ArrowLeft') go(S.step - 1);
  else if (/^[1-5]$/.test(k)) go(+k - 1);
  else if (k === 'e') setEditing(!S.editing);
  else if (k === 'p') location.href = '?step=1&play';
  else if (k === 'r') location.href = '?step=1';
  else if (k === 'h') $('#dev').classList.toggle('off');
});

/* ---------- edit mode: click any text, type, Enter; serve.mjs writes it into index.html ---------- */
let toastTimer;
function toast(msg, ms = 2200) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('on');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('on'), ms);
}
function makeEditable(el) {
  if (el.classList.contains('st')) el.textContent = el.dataset.src ?? el.textContent.trim();
  el.dataset.orig = el.textContent.trim();
  el.contentEditable = 'plaintext-only';
  el.spellcheck = false;
}
function setEditing(on) {
  if (!on && document.activeElement?.isContentEditable) document.activeElement.blur(); // saves it first
  S.editing = on;
  document.body.classList.toggle('editing', on);
  $('#editbtn').classList.toggle('on', on);
  $$('#stage [data-e]').forEach(el => {
    if (on) makeEditable(el);
    else { el.removeAttribute('contenteditable'); if (el.classList.contains('st')) splitWords(el); }
  });
  $('#lines').hidden = !on;
  if (on) {
    const list = $('#lines .list'); list.innerHTML = '';
    $$('#copy [data-e]').forEach(src => {
      const row = document.createElement('div'); row.className = 'line';
      row.innerHTML = `<div class="k">${esc(src.dataset.label || src.dataset.e)}</div><div class="v"></div>`;
      const v = $('.v', row); v.dataset.e = src.dataset.e; v.textContent = src.textContent.trim(); makeEditable(v);
      list.append(row);
    });
  }
  toast(on ? 'Edit mode: click any text, type, press Enter to save. E to stop.' : 'Edit mode off');
}
document.addEventListener('focusout', e => { const el = e.target; if (el.isContentEditable && el.dataset.e) saveEdit(el); });
async function saveEdit(el) {
  const key = el.dataset.e, text = el.textContent.replace(/\s+/g, ' ').trim();
  if (!text) { el.textContent = el.dataset.orig; return; }
  if (text === el.dataset.orig) return;
  try {
    const r = await fetch('/__edit', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key, text }) });
    if (!r.ok) throw new Error(await r.text());
    // the same key can show in several places (the bubble, the Lines panel, the hidden list)
    $$(`[data-e="${key}"]`).forEach(o => { o.textContent = text; o.dataset.orig = text; if (o.classList.contains('st')) o.dataset.src = text; });
    toast('Saved to index.html');
  } catch (err) {
    el.textContent = el.dataset.orig;
    toast(/fetch/i.test(err.message) ? 'Not saved: open the page through start.cmd' : 'Not saved: ' + err.message, 4000);
  }
}

/* ---------- demo: Play runs the film's clicks ---------- */
const DEMO = [
  async () => { await signIn($('.signin')); },
  async () => { for (const n of [0, 1, 2]) { await connect(n); await sleep(350); } },
  async () => { for (const k of ['warm', 'playful', 'direct']) { pickTalk(k); await sleep(1100); } pickColour($('.sw')); await sleep(600); },
  async () => { for (let n = 0; n < 3; n++) { completeInvite(n); await sleep(F(12)); } },
  async () => { await sleep(300); await saveVault(); },
];
async function play(only) {
  S.playing = true;
  const last = only ?? DEMO.length - 1;
  for (let i = only ?? 0; i <= last; i++) {
    if (S.step !== i) { await go(i); await sleep(900); }
    await DEMO[i]();
    if (i < last) await sleep(900);
  }
  S.playing = false;
}

/* ---------- start ---------- */
(async () => {
  await document.fonts.ready;
  await Promise.all($$('img').map(i => i.decode().catch(() => {})));
  placeOtters();
  $$('.chk:empty').forEach(c => (c.innerHTML = CHECK));
  $$('.gl.v').forEach((g, i) => anim(g, 'transform', 'scaleY(1)', { from: 'scaleY(0)', dur: F(24), ease: EASE.enter, delay: F(2 + i * 3) }));
  $$('.gl.h').forEach((g, i) => anim(g, 'transform', 'scaleX(1)', { from: 'scaleX(0)', dur: F(24), ease: EASE.enter, delay: F(8 + i * 3) }));
  const q = new URLSearchParams(location.search);
  const start = Math.min(steps.length - 1, Math.max(0, (parseInt(q.get('step'), 10) || 1) - 1));
  await go(start);
  if (q.has('play')) { await sleep(900); await play(q.get('play') === 'step' ? start : undefined); }
  window.__done = true;
})();
