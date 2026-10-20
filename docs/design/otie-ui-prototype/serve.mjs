// Local server for the Otie onboarding prototype. No dependencies.
//   node serve.mjs [--open]      http://localhost:4321  (PORT=... to change)
// Serves this folder, reloads the page when a file changes (CSS swaps in place), and takes text edits
// made in the page (edit mode) and writes them into index.html. Every edit is logged to edits.jsonl.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { exec } from 'node:child_process';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 4321;
const URL_ = `http://localhost:${PORT}/`;
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
const LIVE = `<script>(()=>{const es=new EventSource('/__events');es.onmessage=e=>{if(e.data==='css'){document.querySelectorAll('link[rel=stylesheet]').forEach(l=>{if(l.href.startsWith(location.origin)){const u=new URL(l.href);u.searchParams.set('v',Date.now());l.href=u}})}else location.reload()}})()</script>`;

const clients = new Set();
let quietUntil = 0; // edits from the page rewrite index.html; the page already shows them, so skip that reload
const broadcast = msg => clients.forEach(res => res.write(`data: ${msg}\n\n`));
const escHtml = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const open = () => exec(`start "" "${URL_}"`);

function saveEdit(key, text) {
  if (!/^[\w.-]+$/.test(key)) throw new Error('bad key');
  if (typeof text !== 'string' || !text.trim() || text.length > 500) throw new Error('bad text');
  const file = path.join(ROOT, 'index.html');
  const src = fs.readFileSync(file, 'utf8');
  const re = new RegExp(`(<([a-z0-9]+)\\b[^>]*\\sdata-e="${key.replace(/\./g, '\\.')}"[^>]*>)([^<]*)(</\\2>)`, 'g');
  const hits = [...src.matchAll(re)];
  if (hits.length !== 1) throw new Error(hits.length ? `"${key}" is used twice in index.html` : `"${key}" not found in index.html, or it has markup inside`);
  const old = hits[0][3], next = escHtml(text.trim());
  if (old === next) return 'unchanged';
  quietUntil = Date.now() + 1500;
  fs.writeFileSync(file, src.replace(re, (m, openTag, tag, body, close) => openTag + next + close));
  fs.appendFileSync(path.join(ROOT, 'edits.jsonl'), JSON.stringify({ at: new Date().toISOString(), key, old, new: next }) + '\n');
  return 'saved';
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, URL_);
  if (url.pathname === '/__events') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
    res.write(': hi\n\n'); clients.add(res); req.on('close', () => clients.delete(res));
    return;
  }
  if (url.pathname === '/__edit' && req.method === 'POST') {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 1e5) req.destroy(); });
    req.on('end', () => {
      try { const { key, text } = JSON.parse(body); const r = saveEdit(key, text); res.writeHead(200, { 'content-type': 'text/plain' }); res.end(r); console.log(`edit ${key}: ${r}`); }
      catch (e) { res.writeHead(400, { 'content-type': 'text/plain' }); res.end(e.message); }
    });
    return;
  }
  const file = path.resolve(ROOT, '.' + decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname));
  const rel = path.relative(ROOT, file);
  if (rel.startsWith('..') || path.isAbsolute(rel)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { 'content-type': 'text/plain' }); return res.end('not found'); }
    const type = TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream';
    if (type.startsWith('text/html')) data = data.toString('utf8').replace('</body>', LIVE + '</body>');
    res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' });
    res.end(data);
  });
});

let timer;
fs.watch(ROOT, { recursive: true }, (ev, name) => {
  if (!name || /(^|[\\/])(\.git|qa)([\\/]|$)|edits\.jsonl$/.test(name)) return;
  if (name.endsWith('index.html') && Date.now() < quietUntil) return;
  clearTimeout(timer);
  timer = setTimeout(() => broadcast(name.endsWith('.css') ? 'css' : 'reload'), 80);
});

server.on('error', e => {
  if (e.code === 'EADDRINUSE') { console.log(`Already running at ${URL_}`); if (process.argv.includes('--open')) open(); process.exit(0); }
  throw e;
});
server.listen(PORT, '127.0.0.1', () => {
  console.log(`Otie onboarding: ${URL_}  (close this window to stop)`);
  if (process.argv.includes('--open')) open();
});
