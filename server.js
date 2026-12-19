import express from 'express';
import cookieParser from 'cookie-parser';
import jwt from 'jsonwebtoken';
import Database from 'better-sqlite3';
import Anthropic from '@anthropic-ai/sdk';
import crypto from 'node:crypto';

const { ANTHROPIC_API_KEY, GEMINI_API_KEY, GEMINI_MODEL = 'gemini-2.5-flash', JWT_SECRET, PORT = 3000, DB_PATH = './data.db', MODEL = 'claude-sonnet-5-5' } = process.env;
if ((!ANTHROPIC_API_KEY && !GEMINI_API_KEY) || !JWT_SECRET) { console.error('Set JWT_SECRET and either GEMINI_API_KEY (free) or ANTHROPIC_API_KEY.'); process.exit(1); }

const ai = ANTHROPIC_API_KEY ? new Anthropic({ apiKey: ANTHROPIC_API_KEY }) : null;
const db = new Database(DB_PATH);
db.exec(`
create table if not exists users(id integer primary key, name text unique, hash text);
create table if not exists customers(id integer primary key, name text, phone text);
create table if not exists appts(id integer primary key, customer text, date text, time text, note text);`);

// Optional trial login created at startup (useful on free hosting without a shell)
if (process.env.DEMO_USER && process.env.DEMO_PASSWORD) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = salt + ':' + crypto.scryptSync(process.env.DEMO_PASSWORD, salt, 64).toString('hex');
  db.prepare('insert or replace into users(name,hash) values(?,?)').run(process.env.DEMO_USER, hash);
}
// Daily cap on assistant questions, to protect your Claude bill
let capDay = '', capCount = 0;
function underCap() {
  const d = new Date().toISOString().slice(0, 10);
  if (d !== capDay) { capDay = d; capCount = 0; }
  return ++capCount <= (+process.env.DAILY_CHAT_LIMIT || 100);
}

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '100kb' }));
app.use(cookieParser());
// ---------- app screens (embedded so only two files are needed) ----------
const FILES = {"/index.html": "<!DOCTYPE html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\">\n<title>Core | Vantix Core</title>\n<meta name=\"viewport\" content=\"width=device-width, initial-scale=1, viewport-fit=cover\">\n<meta name=\"theme-color\" content=\"#14202b\">\n<link rel=\"manifest\" href=\"manifest.webmanifest\">\n<link rel=\"icon\" href=\"icon.svg\" type=\"image/svg+xml\">\n<link rel=\"apple-touch-icon\" href=\"icon.svg\">\n<meta name=\"apple-mobile-web-app-capable\" content=\"yes\">\n<link rel=\"stylesheet\" href=\"style.css\">\n</head>\n<body>\n<main class=\"wrap\" id=\"login\" hidden>\n  <div class=\"logo\">Vantix<span>Core</span></div>\n  <h1>Sign in to Core</h1>\n  <form id=\"lf\"><input id=\"ln\" placeholder=\"Name\" autocomplete=\"username\" aria-label=\"Name\"><input id=\"lp\" type=\"password\" placeholder=\"Password\" autocomplete=\"current-password\" aria-label=\"Password\"><button class=\"go\">Sign in</button><p id=\"le\" class=\"empty\"></p></form>\n</main>\n<main class=\"wrap\" id=\"app\" hidden>\n  <header><div class=\"logo\">Vantix<span>Core</span></div><button id=\"out\">Sign out</button></header>\n  <div class=\"chips\" id=\"modes\" role=\"group\" aria-label=\"Focus\"></div>\n  <div id=\"log\" aria-live=\"polite\"></div>\n  <div class=\"chips\" id=\"chips\"></div>\n  <label class=\"note\"><input type=\"checkbox\" id=\"web\" style=\"width:auto\"> Search the web for current information</label>\n  <div class=\"row\"><textarea id=\"in\" rows=\"2\" placeholder=\"Ask Core anything about your work\"></textarea>\n    <div class=\"col\"><button class=\"go\" id=\"send\">Send</button><button id=\"mic\" hidden>Speak</button></div></div>\n  <h2>Appointments</h2><ul id=\"appts\"></ul>\n  <h2>Customers</h2><ul id=\"cust\"></ul>\n  <div class=\"row\" style=\"margin-top:.8rem\"><input id=\"cn\" placeholder=\"Customer name\" aria-label=\"Customer name\"><input id=\"cp\" placeholder=\"Phone, e.g. +201234567890\" aria-label=\"Phone\"><button id=\"ca\">Add</button></div>\n</main>\n<script src=\"app.js\"></script>\n</body>\n</html>\n", "/style.css": ":root{--paper:#ecebe6;--panel:#f7f6f2;--ink:#14202b;--muted:#4b5864;--line:#c9c7be;--mark:#f2b705;color-scheme:light}\n@media (prefers-color-scheme:dark){:root{--paper:#10181f;--panel:#17222b;--ink:#ecebe6;--muted:#a3adb6;--line:#2b3844;color-scheme:dark}}\n*{box-sizing:border-box}\nbody{margin:0;background:var(--paper);color:var(--ink);font:400 1rem/1.55 system-ui,-apple-system,\"Segoe UI\",Arial,sans-serif;padding:env(safe-area-inset-top) 0 env(safe-area-inset-bottom)}\n.wrap{max-width:760px;margin:0 auto;padding:0 1rem 3rem}\nheader{display:flex;justify-content:space-between;align-items:center;padding:1rem 0}\n.logo{font-weight:900;font-size:1.2rem}.logo span{background:var(--mark);color:#14202b;padding:0 .3em;margin-left:.15em}\nh1{font-weight:900;font-size:1.8rem;margin:1rem 0}h2{font-size:1.2rem;margin:2rem 0 .6rem}\n#log{background:var(--panel);border:1px solid var(--line);min-height:240px;max-height:55vh;overflow-y:auto;padding:1rem;display:flex;flex-direction:column;gap:.75rem}\n.b{max-width:92%;padding:.6rem .85rem;white-space:pre-wrap;overflow-wrap:anywhere}\n.me{align-self:flex-end;background:var(--ink);color:var(--paper)}\n.ai{align-self:flex-start;border-left:4px solid var(--mark);background:var(--paper)}\n.act{display:flex;flex-wrap:wrap;gap:.5rem;margin-top:.6rem;align-items:center}\nbutton,.tel{font:700 .9rem inherit;font-family:inherit;cursor:pointer;border:2px solid var(--ink);background:transparent;color:var(--ink);padding:.45rem .8rem;text-decoration:none;display:inline-block}\nbutton.go,#modes button[aria-pressed=\"true\"]{background:var(--mark);border-color:var(--mark);color:#14202b}\nbutton:focus-visible,input:focus-visible,textarea:focus-visible,.tel:focus-visible{outline:3px solid var(--mark);outline-offset:2px}\n.chips{display:flex;flex-wrap:wrap;gap:.5rem;margin:.8rem 0}.chips button{font-weight:500;border-color:var(--line)}#modes button{font-weight:700}\n.row{display:flex;gap:.5rem}.col{display:flex;flex-direction:column;gap:.4rem}\ntextarea,input{font:inherit;color:var(--ink);background:var(--panel);border:2px solid var(--line);padding:.6rem;width:100%}\n#lf{display:grid;gap:.6rem;max-width:22rem}\nul{list-style:none;margin:0;padding:0}li{display:flex;justify-content:space-between;gap:1rem;align-items:center;padding:.6rem 0;border-top:1px solid var(--line)}\nli small{display:block;color:var(--muted)}.empty,.note{color:var(--muted)}.note{display:block;margin:0 0 .6rem;font-size:.9rem}\n.tw{overflow-x:auto;margin:.4rem 0}table{border-collapse:collapse;font-size:.9rem}th,td{border:1px solid var(--line);padding:.3rem .55rem;text-align:left}th{background:var(--panel)}\n.rec{background:#c0392b!important;border-color:#c0392b!important;color:#fff!important}\n", "/app.js": "const $ = s => document.querySelector(s);\nconst el = (t, c, x) => { const e = document.createElement(t); if (c) e.className = c; if (x != null) e.textContent = x; return e; };\nconst MODES = {\n  Auto: ['Our project is 8% over budget. What should I do?', 'Create a table of monthly cash flow for a 6-month project', 'How do I bill a client in stages and handle retention?'],\n  Office: ['Book a site visit for tomorrow at 10', 'Draft a quote reminder text for a customer'],\n  Management: ['Make a 12-week schedule for a 2-floor villa', 'Create a weekly site progress report template'],\n  Engineering: ['How much concrete for a 6 x 8 m slab, 15 cm thick?'],\n  Surveying: ['Explain how to compute cut and fill from two cross-sections'],\n  Interiors: ['Write a client brief for a kitchen renovation'],\n  Accounting: ['Build a quote for a 120 m2 villa finishing job', 'How do I calculate profit margin on a project?'],\n  IT: ['Write a backup plan for 5 computers'],\n  Documents: ['Write a project proposal for a 3-floor office building']\n};\nlet mode = 'Auto', hist = [], busy = false;\n\nasync function api(path, opt = {}) {\n  const r = await fetch('/api/' + path, { method: opt.method || 'GET', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: opt.body ? JSON.stringify(opt.body) : undefined });\n  if (r.status === 401 && path !== 'login') { show(false); throw new Error('auth'); }\n  const j = await r.json().catch(() => ({}));\n  if (!r.ok) throw new Error(j.error || 'Something went wrong.');\n  return j;\n}\nfunction show(inApp) { $('#login').hidden = inApp; $('#app').hidden = !inApp; if (inApp) refresh(); }\nfunction bubble(who, text) { const b = el('div', 'b ' + who, text); $('#log').appendChild(b); $('#log').scrollTop = 1e9; return b; }\n\nfunction fmt(b, text) {\n  b.textContent = ''; const lines = text.split('\\n'); let buf = [];\n  const isRow = l => /^\\s*\\|.*\\|\\s*$/.test(l);\n  const flush = () => { if (buf.length) { b.appendChild(el('div', null, buf.join('\\n'))); buf = []; } };\n  for (let i = 0; i < lines.length;) {\n    if (isRow(lines[i])) {\n      flush(); const rows = []; while (i < lines.length && isRow(lines[i])) rows.push(lines[i++]);\n      const cells = r => r.trim().replace(/^\\||\\|$/g, '').split('|').map(c => c.trim());\n      const wrap = el('div', 'tw'), t = el('table');\n      rows.filter(r => !/^\\s*\\|[\\s:|-]+\\|\\s*$/.test(r)).forEach((r, j) => { const tr = el('tr'); cells(r).forEach(c => tr.appendChild(el(j ? 'td' : 'th', null, c))); t.appendChild(tr); });\n      wrap.appendChild(t); b.appendChild(wrap);\n    } else buf.push(lines[i++]);\n  }\n  flush();\n}\n\nasync function refresh() {\n  const d = await api('data');\n  const a = $('#appts'); a.textContent = '';\n  if (!d.appts.length) a.appendChild(el('li', 'empty', 'No appointments yet. Ask Core to book one.'));\n  d.appts.forEach(p => {\n    const li = el('li'), x = el('div'); x.appendChild(el('b', null, p.customer)); x.appendChild(el('small', null, [p.date, p.time, p.note].filter(Boolean).join(' · ')));\n    const rm = el('button', null, 'Remove'); rm.onclick = async () => { await api('appts/' + p.id, { method: 'DELETE' }); refresh(); };\n    li.append(x, rm); a.appendChild(li);\n  });\n  const c = $('#cust'); c.textContent = '';\n  if (!d.customers.length) c.appendChild(el('li', 'empty', 'No customers yet.'));\n  d.customers.forEach(p => {\n    const li = el('li'), x = el('div'); x.appendChild(el('b', null, p.name)); x.appendChild(el('small', null, p.phone || 'No phone'));\n    const rm = el('button', null, 'Remove'); rm.onclick = async () => { await api('customers/' + p.id, { method: 'DELETE' }); refresh(); };\n    li.append(x, rm); c.appendChild(li);\n  });\n}\n\nasync function send(text) {\n  text = text.trim(); if (!text || busy) return; busy = true; $('#send').disabled = true; $('#in').value = '';\n  bubble('me', text); const w = bubble('ai', 'Working on it…');\n  try {\n    const r = await api('chat', { method: 'POST', body: { text, mode, history: hist, web: $('#web').checked } });\n    w.dataset.raw = r.reply; fmt(w, r.reply);\n    const box = el('div', 'act');\n    r.done.forEach(t => box.appendChild(el('span', 'empty', t)));\n    r.calls.forEach(c => { if (c.phone) { const a = el('a', 'tel', 'Call ' + c.name); a.href = 'tel:' + c.phone; box.appendChild(a); } else box.appendChild(el('span', 'empty', 'No phone saved for ' + c.missing + '. Add one below.')); });\n    r.sources.forEach(s => { const a = el('a', 'tel', s.title || s.url); a.href = s.url; a.target = '_blank'; a.rel = 'noopener noreferrer'; box.appendChild(a); });\n    const cp = el('button', null, 'Copy reply'); cp.onclick = async () => { try { await navigator.clipboard.writeText(r.reply); cp.textContent = 'Copied'; } catch { cp.textContent = 'Copy failed'; } };\n    box.appendChild(cp); w.appendChild(box);\n    hist.push({ user: text, core: r.reply }); if (r.done.length) refresh();\n  } catch (e) { if (e.message !== 'auth') w.textContent = e.message; }\n  finally { busy = false; $('#send').disabled = false; $('#log').scrollTop = 1e9; }\n}\n\nfunction setMode(m) {\n  mode = m; [...$('#modes').children].forEach(b => b.setAttribute('aria-pressed', String(b.textContent === m)));\n  const c = $('#chips'); c.textContent = '';\n  MODES[m].forEach(t => { const b = el('button', null, t); b.onclick = () => { $('#in').value = t; $('#in').focus(); }; c.appendChild(b); });\n}\nObject.keys(MODES).forEach(m => { const b = el('button', null, m); b.onclick = () => setMode(m); $('#modes').appendChild(b); });\nsetMode('Auto');\n\n$('#send').onclick = () => send($('#in').value);\n$('#in').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send($('#in').value); } });\n$('#ca').onclick = async () => { const n = $('#cn').value.trim(); if (!n) return; await api('customers', { method: 'POST', body: { name: n, phone: $('#cp').value.trim() } }); $('#cn').value = ''; $('#cp').value = ''; refresh(); };\n$('#out').onclick = async () => { await api('logout', { method: 'POST' }).catch(() => {}); show(false); };\n$('#lf').onsubmit = async e => {\n  e.preventDefault(); $('#le').textContent = '';\n  try { await api('login', { method: 'POST', body: { name: $('#ln').value.trim(), password: $('#lp').value } }); $('#lp').value = ''; show(true); }\n  catch (err) { $('#le').textContent = err.message; }\n};\n\n// Voice input (Chrome, Edge, Safari)\nconst SR = window.SpeechRecognition || window.webkitSpeechRecognition;\nif (SR) {\n  const m = $('#mic'), rec = new SR(); m.hidden = false; rec.interimResults = false; let on = false;\n  rec.onresult = e => { $('#in').value = ($('#in').value + ' ' + e.results[0][0].transcript).trim(); };\n  rec.onend = () => { on = false; m.textContent = 'Speak'; m.classList.remove('rec'); };\n  m.onclick = () => { if (on) { rec.stop(); return; } on = true; m.textContent = 'Stop'; m.classList.add('rec'); try { rec.start(); } catch { } };\n}\n\nbubble('ai', 'Hello, I’m Core. Ask me about management, accounting, engineering, surveying, interiors, IT or documents, or tell me to book an appointment or call a customer.');\napi('me').then(() => show(true)).catch(() => show(false));\nif ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');\n", "/manifest.webmanifest": "{\"name\":\"Vantix Core Assistant\",\"short_name\":\"Core\",\"start_url\":\"/\",\"display\":\"standalone\",\"background_color\":\"#14202b\",\"theme_color\":\"#14202b\",\"icons\":[{\"src\":\"icon.svg\",\"sizes\":\"any\",\"type\":\"image/svg+xml\",\"purpose\":\"any\"}]}\n", "/sw.js": "const C = 'core-v1', SHELL = ['/', '/style.css', '/app.js', '/icon.svg'];\nself.addEventListener('install', e => e.waitUntil(caches.open(C).then(c => c.addAll(SHELL))));\nself.addEventListener('activate', e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x !== C).map(x => caches.delete(x))))));\nself.addEventListener('fetch', e => {\n  const u = new URL(e.request.url);\n  if (e.request.method !== 'GET' || u.pathname.startsWith('/api/')) return;\n  e.respondWith(fetch(e.request).catch(() => caches.match(e.request)));\n});\n", "/icon.svg": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 512 512\"><rect width=\"512\" height=\"512\" rx=\"96\" fill=\"#14202b\"/><polygon points=\"96,120 188,120 256,300 324,120 416,120 292,420 220,420\" fill=\"#ecebe6\"/><polygon points=\"256,150 296,200 256,250 216,200\" fill=\"#f2b705\"/></svg>\n"};
const TYPES = {"/index.html": "text/html; charset=utf-8", "/style.css": "text/css; charset=utf-8", "/app.js": "application/javascript; charset=utf-8", "/manifest.webmanifest": "application/manifest+json", "/sw.js": "application/javascript; charset=utf-8", "/icon.svg": "image/svg+xml"};
app.use((req, res, next) => {
  if (req.method !== 'GET') return next();
  const p = req.path === '/' ? '/index.html' : req.path;
  if (!FILES[p]) return next();
  res.set('Content-Type', TYPES[p]); res.send(FILES[p]);
});

// ---------- login ----------
const tries = new Map();
function checkPassword(pw, stored) {
  const [salt, h] = stored.split(':');
  const test = crypto.scryptSync(pw, salt, 64);
  return crypto.timingSafeEqual(test, Buffer.from(h, 'hex'));
}
app.post('/api/login', (req, res) => {
  const ip = req.ip, now = Date.now();
  const t = (tries.get(ip) || []).filter(x => now - x < 15 * 60e3);
  if (t.length >= 10) return res.status(429).json({ error: 'Too many attempts. Try again in 15 minutes.' });
  const { name, password } = req.body || {};
  const u = db.prepare('select * from users where name=?').get(String(name || ''));
  if (!u || !checkPassword(String(password || ''), u.hash)) { t.push(now); tries.set(ip, t); return res.status(401).json({ error: 'Wrong name or password.' }); }
  const tok = jwt.sign({ id: u.id, name: u.name }, JWT_SECRET, { expiresIn: '30d' });
  res.cookie('tok', tok, { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: 30 * 864e5 });
  res.json({ name: u.name });
});
app.post('/api/logout', (_q, res) => { res.clearCookie('tok'); res.json({ ok: true }); });
function auth(req, res, next) {
  try { req.user = jwt.verify(req.cookies.tok, JWT_SECRET); next(); }
  catch { res.status(401).json({ error: 'Please sign in.' }); }
}
app.get('/api/me', auth, (req, res) => res.json({ name: req.user.name }));

// ---------- data ----------
const s = (v, n = 200) => String(v ?? '').slice(0, n);
app.get('/api/data', auth, (_q, res) => res.json({
  customers: db.prepare('select * from customers order by name').all(),
  appts: db.prepare('select * from appts order by date,time').all()
}));
app.post('/api/customers', auth, (req, res) => {
  const { name, phone } = req.body || {};
  if (!s(name)) return res.status(400).json({ error: 'Name required.' });
  db.prepare('insert into customers(name,phone) values(?,?)').run(s(name), s(phone, 40)); res.json({ ok: true });
});
app.delete('/api/customers/:id', auth, (req, res) => { db.prepare('delete from customers where id=?').run(+req.params.id); res.json({ ok: true }); });
app.delete('/api/appts/:id', auth, (req, res) => { db.prepare('delete from appts where id=?').run(+req.params.id); res.json({ ok: true }); });

// ---------- Core assistant ----------
const HINT = {
  Auto: 'any work topic. Work out which expertise applies and combine management and accounting when needed',
  Office: 'scheduling, customers, emails and text messages',
  Management: 'project management: planning, scheduling, cost control, risk, quality, safety, subcontractors, reporting',
  Engineering: 'civil and structural calculations, quantities and code questions. A licensed engineer must verify any design before it is built',
  Surveying: 'land surveying, levelling, coordinates, areas, cut and fill',
  Interiors: 'interior design, finishes, layouts, palettes and client briefs',
  Accounting: 'quotes, invoices, job costing, cash flow. Not tax or legal advice',
  IT: 'computer, network, backup and software troubleshooting for a small engineering office',
  Documents: 'proposals, reports, contract outlines and professional emails. Contracts need review by a lawyer'
};
const SYSTEM = (mode, today) => `You are Core, the assistant of Vantix Core, a company doing surveying, engineering, construction and interior fit-out. Today is ${today}. Be practical, polite and as brief as the task allows. You help with any work task, not only scheduling. Current focus: ${HINT[mode] || HINT.Auto}. The focus is a hint, not a limit: do what the user actually asks.
For calculations show the formula, units and assumptions, and give the final figure clearly.
Work like an experienced construction project manager: break work into phases (survey, design, permits, procurement, construction, fit-out, handover); give schedules with durations, dependencies and the critical path; control cost with a budget, 5 to 10 percent contingency and variance tracking; keep a risk register (cause, impact, likelihood, response); cover site safety, quality inspections, subcontractor and change-order control, and client communication.
Also work like an experienced construction accountant and cost controller: job costing by project (materials, labor, subcontractors, equipment, allocated overhead); estimates from quantities, unit rates, overhead and profit; margin is profit divided by price, markup is profit divided by cost, never mix them; progress billing, advances and retention (typically 5 to 10 percent); percentage-of-completion revenue with over and under billing in a work-in-progress schedule; cash flow forecasts that account for payment timing gaps; receivables aging; budget versus actual variance; change-order pricing; equipment depreciation; break-even analysis.
Show arithmetic step by step and double-check it. Use the user's currency and ask if unknown. Never invent figures: state assumptions or ask. Tax, payroll law, accounting standards, building codes and permits differ by country: give the general principle and say a local professional must confirm. If a question touches both management and accounting, answer both.
Use the saved customers and appointments only when the command is about them. When asked to create a table, make it about what the user describes; if its purpose or columns are unclear, ask one short question instead of guessing. Write tables as pipe tables with a header row and use no other markdown symbols.
You cannot place phone calls yourself. For "call X", reply briefly and add a call action; the app shows a tap-to-call button. To book, add an appointment action with date YYYY-MM-DD and time HH:MM (24h); if the date or customer is missing, ask instead. Reply in the language the user wrote in.
Return ONLY JSON: {"reply":"text","sources":[{"title":"","url":""}],"actions":[{"type":"appointment","customer":"","date":"","time":"","note":""},{"type":"call","customer":""},{"type":"customer","name":"","phone":""}]}. If you used web search, list pages in sources; otherwise leave it empty.`;

function findCustomer(name) {
  const n = s(name).toLowerCase(); if (!n) return null;
  return db.prepare('select * from customers').all().find(c => c.name.toLowerCase() === n || c.name.toLowerCase().includes(n) || n.includes(c.name.toLowerCase()));
}

app.post('/api/chat', auth, async (req, res) => {
  if (!underCap()) return res.status(429).json({ error: 'Daily trial limit reached. Please try again tomorrow.' });
  try {
    const { text, mode, history = [], web } = req.body || {};
    if (!s(text, 4000)) return res.status(400).json({ error: 'Empty message.' });
    const customers = db.prepare('select name,phone from customers').all();
    const appts = db.prepare('select customer,date,time,note from appts').all();
    const today = new Date().toISOString().slice(0, 10);
    const content = `Customers: ${JSON.stringify(customers)}\nAppointments: ${JSON.stringify(appts)}\nConversation so far: ${JSON.stringify(history.slice(-8))}\nNew command: ${JSON.stringify(s(text, 4000))}`;
    let raw;
    if (GEMINI_API_KEY) {
      // Free option: Google Gemini (used when GEMINI_API_KEY is set)
      const gr = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': GEMINI_API_KEY },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: SYSTEM(String(mode), today) }] },
          contents: [{ role: 'user', parts: [{ text: content }] }],
          ...(web ? { tools: [{ google_search: {} }] } : { generationConfig: { responseMimeType: 'application/json' } })
        })
      });
      const gj = await gr.json();
      if (!gr.ok) throw new Error(gj.error?.message || 'Gemini error');
      raw = (gj.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('');
    } else {
      const r = await ai.messages.create({
        model: MODEL, max_tokens: 2500, system: SYSTEM(String(mode), today),
        messages: [{ role: 'user', content }],
        ...(web ? { tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: 3 }] } : {})
      });
      raw = r.content.filter(b => b.type === 'text').map(b => b.text).join('');
    }
    let out; try { out = JSON.parse(raw.match(/\{[\s\S]*\}/)[0]); } catch { out = { reply: raw, actions: [], sources: [] }; }
    const done = [], calls = [];
    for (const a of Array.isArray(out.actions) ? out.actions : []) {
      if (a.type === 'appointment' && s(a.customer) && /^\d{4}-\d{2}-\d{2}$/.test(s(a.date))) {
        db.prepare('insert into appts(customer,date,time,note) values(?,?,?,?)').run(s(a.customer), s(a.date), s(a.time, 5), s(a.note)); done.push('Appointment saved.');
      } else if (a.type === 'customer' && s(a.name) && !findCustomer(a.name)) {
        db.prepare('insert into customers(name,phone) values(?,?)').run(s(a.name), s(a.phone, 40)); done.push('Customer saved.');
      } else if (a.type === 'call') {
        const c = findCustomer(a.customer); const ph = c && String(c.phone).replace(/[^\d+]/g, '');
        calls.push(ph ? { name: c.name, phone: ph } : { missing: s(a.customer) });
      }
    }
    const sources = (Array.isArray(out.sources) ? out.sources : []).filter(x => /^https?:\/\//.test(x?.url)).slice(0, 5).map(x => ({ title: s(x.title, 80), url: x.url }));
    res.json({ reply: String(out.reply || 'Done.'), sources, done, calls });
  } catch (e) {
    console.error(e); res.status(500).json({ error: 'Core could not answer. Try again in a moment.' });
  }
});

app.listen(PORT, () => console.log('Vantix Core app running on port ' + PORT));
