import express from 'express';
import cookieParser from 'cookie-parser';
import jwt from 'jsonwebtoken';
import Database from 'better-sqlite3';
import Anthropic from '@anthropic-ai/sdk';
import crypto from 'node:crypto';

const { ANTHROPIC_API_KEY, GEMINI_API_KEY, GEMINI_MODEL = 'gemini-2.5-flash', JWT_SECRET, ADMIN_USER, SIGNUPS = 'on', DEFAULT_COUNTRY_CODE = '961', PORT = 3000, DB_PATH = './data.db', MODEL = 'claude-sonnet-5-5' } = process.env;
if ((!ANTHROPIC_API_KEY && !GEMINI_API_KEY) || !JWT_SECRET) { console.error('Set JWT_SECRET and either GEMINI_API_KEY (free) or ANTHROPIC_API_KEY.'); process.exit(1); }

const ai = ANTHROPIC_API_KEY ? new Anthropic({ apiKey: ANTHROPIC_API_KEY }) : null;
const db = new Database(DB_PATH);
db.exec(`
create table if not exists users(id integer primary key, name text unique, hash text, plan text default 'free');
create table if not exists customers(id integer primary key, user_id integer, name text, phone text);
create table if not exists appts(id integer primary key, user_id integer, customer text, date text, time text, note text);
create table if not exists usage(user_id integer, day text, n integer default 0, primary key(user_id, day));`);
for (const sql of ["alter table users add column plan text default 'free'", "alter table customers add column user_id integer", "alter table appts add column user_id integer"]) { try { db.exec(sql); } catch {} }

// Optional trial login created at startup (useful on free hosting without a shell)
if (process.env.DEMO_USER && process.env.DEMO_PASSWORD) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = salt + ':' + crypto.scryptSync(process.env.DEMO_PASSWORD, salt, 64).toString('hex');
  db.prepare('insert into users(name,hash,plan) values(?,?,?) on conflict(name) do update set hash=excluded.hash, plan=excluded.plan').run(process.env.DEMO_USER, hash, 'pro');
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
const FILES = {"/index.html": "<!DOCTYPE html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\">\n<title>Core | Vantix Core</title>\n<meta name=\"viewport\" content=\"width=device-width, initial-scale=1, viewport-fit=cover\">\n<meta name=\"theme-color\" content=\"#0b0f14\">\n<link rel=\"manifest\" href=\"manifest.webmanifest\">\n<link rel=\"icon\" href=\"icon.svg\" type=\"image/svg+xml\">\n<link rel=\"apple-touch-icon\" href=\"icon.svg\">\n<meta name=\"apple-mobile-web-app-capable\" content=\"yes\">\n<link rel=\"stylesheet\" href=\"style.css\">\n</head>\n<body>\n<main class=\"wrap\" id=\"auth\" hidden>\n  <div class=\"top\"><div class=\"logo\">Vantix Core</div></div>\n  <h1 id=\"ah\"></h1>\n  <form id=\"lf\"><input id=\"ln\" autocomplete=\"username\"><input id=\"lp\" type=\"password\" autocomplete=\"current-password\"><button class=\"go\" id=\"ab\"></button><p id=\"le\" class=\"empty\"></p><button type=\"button\" class=\"link\" id=\"sw\"></button><button type=\"button\" class=\"link\" id=\"lg1\"></button></form>\n</main>\n<main class=\"wrap\" id=\"app\" hidden>\n  <header class=\"top\"><div class=\"logo\">Vantix Core</div>\n    <button class=\"ico\" id=\"menu\" aria-label=\"Menu\"><svg id=\"i-menu\" viewBox=\"0 0 24 24\"><path d=\"M4 7h16M4 12h16M4 17h16\"/></svg><svg id=\"i-x\" viewBox=\"0 0 24 24\" hidden><path d=\"M6 6l12 12M18 6L6 18\"/></svg></button></header>\n  <section id=\"chat\">\n    <div id=\"log\" aria-live=\"polite\"></div>\n    <div id=\"chips\"></div>\n    <div class=\"bar\"><textarea id=\"in\" rows=\"1\"></textarea>\n      <button class=\"ico\" id=\"mic\" aria-label=\"Speak\" hidden><svg viewBox=\"0 0 24 24\"><rect x=\"9\" y=\"3\" width=\"6\" height=\"11\" rx=\"3\"/><path d=\"M5 11a7 7 0 0 0 14 0M12 18v3\"/></svg></button>\n      <button class=\"ico go\" id=\"send\" aria-label=\"Send\"><svg viewBox=\"0 0 24 24\"><path d=\"M12 19V5M5 12l7-7 7 7\"/></svg></button></div>\n  </section>\n  <section id=\"panel\" hidden>\n    <p id=\"plan\" class=\"note\"></p>\n    <h2 id=\"h-a\"></h2><ul id=\"appts\"></ul>\n    <h2 id=\"h-c\"></h2><ul id=\"cust\"></ul>\n    <div class=\"row\"><input id=\"cn\"><input id=\"cp\"><button id=\"ca\"></button></div>\n    <h2 id=\"h-s\"></h2>\n    <label class=\"note\"><input type=\"checkbox\" id=\"web\" style=\"width:auto\"> <span id=\"webl\"></span></label>\n    <p><button class=\"link\" id=\"lang\"></button></p>\n    <section id=\"adm\" hidden><h2 id=\"h-adm\"></h2><ul id=\"users\"></ul></section>\n    <p><button class=\"link\" id=\"out\"></button></p>\n  </section>\n</main>\n<script src=\"app.js\"></script>\n</body>\n</html>\n", "/style.css": ":root{--bg:#0b0f14;--panel:#11161d;--raise:#1c232c;--ink:#e8e6df;--muted:#9aa3ad;--line:#2a323d;--gold:#c9a227;color-scheme:dark}\n*{box-sizing:border-box}\nhtml,body{height:100%}\nbody{margin:0;background:var(--bg);color:var(--ink);font:400 1rem/1.55 system-ui,-apple-system,\"Segoe UI\",Roboto,Arial,sans-serif;padding:env(safe-area-inset-top) 0 env(safe-area-inset-bottom)}\n.wrap{max-width:720px;margin:0 auto;padding:0 1rem .75rem}\n#app{height:100dvh;display:flex;flex-direction:column;padding-bottom:.75rem}\n#chat,#panel{flex:1;min-height:0;display:flex;flex-direction:column}\n#panel{overflow-y:auto}\n.top{display:flex;justify-content:space-between;align-items:center;padding:.9rem 0}\n.logo{font-weight:700;font-size:1.15rem;letter-spacing:.01em;border-bottom:2px solid var(--gold);padding-bottom:1px}\nh1{font-size:1.6rem;font-weight:700;margin:1rem 0}\nh2{font-size:1rem;font-weight:600;color:var(--muted);margin:1.6rem 0 .5rem}\n#log{flex:1;min-height:0;overflow-y:auto;display:flex;flex-direction:column;gap:.7rem;padding:.25rem 0 .75rem}\n.b{max-width:90%;padding:.6rem .9rem;white-space:pre-wrap;overflow-wrap:anywhere;border-radius:14px}\n.me{align-self:flex-end;background:var(--raise);border-end-end-radius:4px}\n.ai{align-self:flex-start;background:var(--panel);border:1px solid var(--line);border-end-start-radius:4px}\n.act{display:flex;flex-wrap:wrap;gap:.5rem;margin-top:.6rem;align-items:center}\n.tel{display:inline-block;color:var(--gold);border:1px solid var(--gold);border-radius:999px;padding:.3rem .8rem;font-size:.9rem;text-decoration:none}\n.empty,.note{color:var(--muted)}.note{font-size:.9rem;margin:.2rem 0}\nbutton{font:inherit;color:var(--ink);background:transparent;border:1px solid var(--line);border-radius:10px;padding:.45rem .8rem;cursor:pointer}\nbutton.go{background:var(--gold);border-color:var(--gold);color:#0b0f14;font-weight:600}\n.link{border:0;background:none;color:var(--gold);padding:.3rem 0;text-decoration:underline}\n.ico{width:2.6rem;height:2.6rem;padding:0;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;flex:none}\n.ico svg{width:20px;height:20px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}\n.bar{display:flex;gap:.5rem;align-items:flex-end;border:1px solid var(--line);background:var(--panel);border-radius:26px;padding:.35rem .4rem .35rem 1rem}\n.bar textarea{flex:1;border:0;background:transparent;padding:.55rem 0;resize:none;max-height:7rem}\n.bar .ico{border:0}\n.rec{background:#b3382c!important;color:#fff!important}\n#chips{display:flex;flex-direction:column;gap:.5rem;margin:0 0 .6rem}\n#chips button{text-align:start;color:var(--muted);border-radius:12px}\ntextarea,input{font:inherit;color:var(--ink);background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:.6rem;width:100%}\ntextarea:focus,input:focus{outline:2px solid var(--gold);outline-offset:1px}\n.bar textarea:focus{outline:0}\nbutton:focus-visible,.tel:focus-visible{outline:2px solid var(--gold);outline-offset:2px}\n#lf{display:grid;gap:.6rem;max-width:22rem}\n.row{display:flex;gap:.5rem;margin-top:.8rem}\nul{list-style:none;margin:0;padding:0}\nli{display:flex;justify-content:space-between;gap:1rem;align-items:center;padding:.6rem 0;border-top:1px solid var(--line)}\nli small{display:block;color:var(--muted)}\n.tw{overflow-x:auto;margin:.4rem 0}table{border-collapse:collapse;font-size:.9rem}th,td{border:1px solid var(--line);padding:.3rem .55rem;text-align:start}th{background:var(--raise)}\n", "/app.js": "const $ = s => document.querySelector(s);\nconst el = (t, c, x) => { const e = document.createElement(t); if (c) e.className = c; if (x != null) e.textContent = x; return e; };\nconst L = {\n  en: {\n    dir: 'ltr', sr: 'en-US', other: 'العربية', signin: 'Sign in', signup: 'Create account', h1in: 'Sign in to Core', h1up: 'Create your Core account',\n    name: 'Name', pass: 'Password (8+ characters)', swUp: 'New here? Create an account', swIn: 'Have an account? Sign in', out: 'Sign out',\n    ph: 'Ask Core anything about your work', send: 'Send', speak: 'Speak', stop: 'Stop', appts: 'Appointments', cust: 'Customers',\n    noAppt: 'No appointments yet. Ask Core to book one.', noCust: 'No customers yet.', noPhone: 'No phone', add: 'Add', rm: 'Remove',\n    cn: 'Customer name', cp: 'Phone, e.g. 03 123456', web: 'Search the web for current information', work: 'Working on it…',\n    hello: 'Hello, I’m Core. Ask me about management, accounting, engineering, surveying, interiors, IT or documents, or tell me to book an appointment, call a customer, or message them on WhatsApp.',\n    copy: 'Copy reply', copied: 'Copied', failed: 'Copy failed', call: 'Call ', missing: 'No phone saved for ', admin: 'Admin: users and plans',\n    plans: { free: 'Free', pro: 'Pro', business: 'Business' }, line: (p, u, l) => `${p} plan · ${u}/${l} questions today`,\n    ex: ['Our project is 8% over budget. What should I do?', 'Book a site visit for tomorrow at 10', 'Create a table of monthly cash flow for a 6-month project'], settings: 'Settings'\n  },\n  ar: {\n    dir: 'rtl', sr: 'ar-LB', other: 'English', signin: 'تسجيل الدخول', signup: 'إنشاء حساب', h1in: 'تسجيل الدخول إلى كور', h1up: 'أنشئ حسابك في كور',\n    name: 'الاسم', pass: 'كلمة المرور (8 أحرف على الأقل)', swUp: 'جديد هنا؟ أنشئ حسابًا', swIn: 'لديك حساب؟ سجّل الدخول', out: 'تسجيل الخروج',\n    ph: 'اسأل كور عن أي شيء في عملك', send: 'إرسال', speak: 'تحدّث', stop: 'إيقاف', appts: 'المواعيد', cust: 'العملاء',\n    noAppt: 'لا توجد مواعيد بعد. اطلب من كور حجز موعد.', noCust: 'لا يوجد عملاء بعد.', noPhone: 'بلا رقم', add: 'إضافة', rm: 'حذف',\n    cn: 'اسم العميل', cp: 'الهاتف، مثال: 03 123456', web: 'ابحث في الإنترنت عن معلومات حديثة', work: 'جارٍ العمل…',\n    hello: 'مرحبًا، أنا كور. اسألني عن الإدارة والمحاسبة والهندسة والمساحة والديكور والتقنية والمستندات، أو اطلب مني حجز موعد أو الاتصال بعميل أو مراسلته على واتساب.',\n    copy: 'نسخ الرد', copied: 'تم النسخ', failed: 'تعذّر النسخ', call: 'اتصال بـ ', missing: 'لا يوجد رقم محفوظ لـ ', admin: 'الإدارة: المستخدمون والخطط',\n    plans: { free: 'المجانية', pro: 'برو', business: 'الأعمال' }, line: (p, u, l) => `الخطة ${p} · ${u} من ${l} أسئلة اليوم`,\n    ex: ['مشروعنا تجاوز الميزانية بنسبة 8٪، ماذا أفعل؟', 'احجز زيارة موقع غدًا الساعة 10', 'أنشئ جدول التدفق النقدي الشهري لمشروع مدته 6 أشهر'], settings: 'الإعدادات'\n  }\n};\nlet lang = 'en'; try { lang = localStorage.getItem('lang') || ((navigator.language || '').startsWith('ar') ? 'ar' : 'en'); } catch { }\nlet mode = 'Auto', hist = [], busy = false, signup = false, me = null, rec = null;\nconst T = () => L[lang];\n\nasync function api(path, opt = {}) {\n  const r = await fetch('/api/' + path, { method: opt.method || 'GET', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: opt.body ? JSON.stringify(opt.body) : undefined });\n  if (r.status === 401 && !['login', 'signup'].includes(path)) { show(false); throw new Error('auth'); }\n  const j = await r.json().catch(() => ({}));\n  if (!r.ok) throw new Error(j.error || 'Something went wrong.');\n  return j;\n}\nfunction bubble(who, text) { const b = el('div', 'b ' + who, text); $('#log').appendChild(b); $('#log').scrollTop = 1e9; return b; }\nfunction fmt(b, text) {\n  b.textContent = ''; const lines = text.split('\\n'); let buf = [];\n  const isRow = l => /^\\s*\\|.*\\|\\s*$/.test(l);\n  const flush = () => { if (buf.length) { b.appendChild(el('div', null, buf.join('\\n'))); buf = []; } };\n  for (let i = 0; i < lines.length;) {\n    if (isRow(lines[i])) {\n      flush(); const rows = []; while (i < lines.length && isRow(lines[i])) rows.push(lines[i++]);\n      const cells = r => r.trim().replace(/^\\||\\|$/g, '').split('|').map(c => c.trim());\n      const wrap = el('div', 'tw'), t = el('table');\n      rows.filter(r => !/^\\s*\\|[\\s:|-]+\\|\\s*$/.test(r)).forEach((r, j) => { const tr = el('tr'); cells(r).forEach(c => tr.appendChild(el(j ? 'td' : 'th', null, c))); t.appendChild(tr); });\n      wrap.appendChild(t); b.appendChild(wrap);\n    } else buf.push(lines[i++]);\n  }\n  flush();\n}\n\nfunction applyLang() {\n  const t = T(); document.documentElement.lang = lang; document.documentElement.dir = t.dir;\n  const set = (s, x) => { const e = $(s); if (e) e.textContent = x; };\n  const ph = (s, x) => { const e = $(s); if (e) e.placeholder = x; };\n  set('#lg1', t.other); set('#lang', t.other); set('#out', t.out);\n  set('#ah', signup ? t.h1up : t.h1in); set('#ab', signup ? t.signup : t.signin); set('#sw', signup ? t.swIn : t.swUp);\n  ph('#ln', t.name); ph('#lp', t.pass); ph('#in', t.ph); ph('#cn', t.cn); ph('#cp', t.cp);\n  set('#webl', t.web); set('#h-a', t.appts); set('#h-c', t.cust); set('#ca', t.add); set('#h-adm', t.admin); set('#h-s', t.settings);\n  planLine(); renderChips(); if (me && !$('#panel').hidden) refresh();\n  if (!$('#log').children.length) bubble('ai', t.hello);\n}\nfunction renderChips() {\n  const c = $('#chips'); c.textContent = '';\n  if ($('#log').querySelector('.me')) return;\n  T().ex.forEach(x => { const b = el('button', null, x); b.onclick = () => { $('#in').value = x; $('#in').focus(); }; c.appendChild(b); });\n}\nfunction planLine(used, limit) {\n  if (!me) return; if (used != null) { me.used = used; me.limits.chats = limit; }\n  $('#plan').textContent = T().line(T().plans[me.plan] || me.plan, me.used, me.limits.chats);\n}\nfunction toggleLang() { lang = lang === 'en' ? 'ar' : 'en'; try { localStorage.setItem('lang', lang); } catch { } $('#log').textContent = ''; if (rec) rec.lang = T().sr; applyLang(); }\n$('#lg1').onclick = toggleLang; $('#lang').onclick = toggleLang;\n$('#menu').onclick = () => { const open = $('#panel').hidden; $('#panel').hidden = !open; $('#chat').hidden = open; $('#i-menu').hidden = open; $('#i-x').hidden = !open; if (open) refresh(); };\n\nfunction show(inApp) { $('#auth').hidden = inApp; $('#app').hidden = !inApp; if (inApp) start(); }\nasync function start() {\n  me = await api('me'); $('#panel').hidden = true; $('#chat').hidden = false; $('#i-menu').hidden = false; $('#i-x').hidden = true; applyLang();\n  $('#adm').hidden = !me.admin; if (me.admin) loadUsers();\n}\nasync function refresh() {\n  const d = await api('data'), t = T();\n  const a = $('#appts'); a.textContent = '';\n  if (!d.appts.length) a.appendChild(el('li', 'empty', t.noAppt));\n  d.appts.forEach(p => {\n    const li = el('li'), x = el('div'); x.appendChild(el('b', null, p.customer)); x.appendChild(el('small', null, [p.date, p.time, p.note].filter(Boolean).join(' · ')));\n    const rm = el('button', null, t.rm); rm.onclick = async () => { await api('appts/' + p.id, { method: 'DELETE' }); refresh(); };\n    li.append(x, rm); a.appendChild(li);\n  });\n  const c = $('#cust'); c.textContent = '';\n  if (!d.customers.length) c.appendChild(el('li', 'empty', t.noCust));\n  d.customers.forEach(p => {\n    const li = el('li'), x = el('div'); x.appendChild(el('b', null, p.name)); x.appendChild(el('small', null, p.phone || t.noPhone));\n    const rm = el('button', null, t.rm); rm.onclick = async () => { await api('customers/' + p.id, { method: 'DELETE' }); refresh(); };\n    li.append(x, rm); c.appendChild(li);\n  });\n}\nasync function loadUsers() {\n  const { users } = await api('admin/users'), u = $('#users'); u.textContent = '';\n  users.forEach(x => {\n    const li = el('li'); li.appendChild(el('b', null, x.name));\n    const g = el('div', 'hb');\n    ['free', 'pro', 'business'].forEach(p => { const b = el('button', null, p); b.setAttribute('aria-pressed', String(x.plan === p)); b.style.background = x.plan === p ? 'var(--mark)' : ''; b.style.color = x.plan === p ? '#14202b' : ''; b.onclick = async () => { await api('admin/plan', { method: 'POST', body: { name: x.name, plan: p } }); loadUsers(); }; g.appendChild(b); });\n    li.appendChild(g); u.appendChild(li);\n  });\n}\n\nasync function send(text) {\n  text = text.trim(); if (!text || busy) return; busy = true; $('#send').disabled = true; $('#in').value = '';\n  bubble('me', text); $('#chips').textContent = ''; const w = bubble('ai', T().work), t = T();\n  try {\n    const r = await api('chat', { method: 'POST', body: { text, mode, history: hist, web: $('#web').checked } });\n    w.dataset.raw = r.reply; fmt(w, r.reply);\n    const box = el('div', 'act');\n    r.done.forEach(x => box.appendChild(el('span', 'empty', x)));\n    r.calls.forEach(c => { if (c.phone) { const a = el('a', 'tel', t.call + c.name); a.href = 'tel:' + c.phone; box.appendChild(a); } else box.appendChild(el('span', 'empty', t.missing + c.missing)); });\n    r.links.forEach(l => { const a = el('a', 'tel', l.label); a.href = l.url; a.target = '_blank'; a.rel = 'noopener noreferrer'; box.appendChild(a); });\n    r.sources.forEach(s => { const a = el('a', 'tel', s.title || s.url); a.href = s.url; a.target = '_blank'; a.rel = 'noopener noreferrer'; box.appendChild(a); });\n    if (box.children.length) w.appendChild(box);\n    hist.push({ user: text, core: r.reply }); planLine(r.used, r.limit); if (r.done.length) refresh();\n  } catch (e) { if (e.message !== 'auth') w.textContent = e.message; }\n  finally { busy = false; $('#send').disabled = false; $('#log').scrollTop = 1e9; }\n}\n$('#send').onclick = () => send($('#in').value);\n$('#in').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send($('#in').value); } });\n$('#ca').onclick = async () => { const n = $('#cn').value.trim(); if (!n) return; try { await api('customers', { method: 'POST', body: { name: n, phone: $('#cp').value.trim() } }); $('#cn').value = ''; $('#cp').value = ''; refresh(); } catch (e) { alert(e.message); } };\n$('#out').onclick = async () => { await api('logout', { method: 'POST' }).catch(() => { }); me = null; $('#log').textContent = ''; show(false); applyLang(); };\n$('#sw').onclick = () => { signup = !signup; $('#le').textContent = ''; applyLang(); };\n$('#lf').onsubmit = async e => {\n  e.preventDefault(); $('#le').textContent = '';\n  try { await api(signup ? 'signup' : 'login', { method: 'POST', body: { name: $('#ln').value.trim(), password: $('#lp').value } }); $('#lp').value = ''; show(true); }\n  catch (err) { $('#le').textContent = err.message; }\n};\n\nconst SR = window.SpeechRecognition || window.webkitSpeechRecognition;\nif (SR) {\n  const m = $('#mic'); m.hidden = false; let on = false; rec = null;\n  m.onclick = () => {\n    if (on) { rec.stop(); return; }\n    rec = new SR(); rec.lang = T().sr; rec.interimResults = false;\n    rec.onresult = e => { $('#in').value = ($('#in').value + ' ' + e.results[0][0].transcript).trim(); };\n    rec.onend = () => { on = false; rec = null; m.classList.remove('rec'); };\n    on = true; m.classList.add('rec'); try { rec.start(); } catch { }\n  };\n}\napplyLang();\napi('me').then(() => show(true)).catch(() => show(false));\nif ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');\n", "/manifest.webmanifest": "{\"name\":\"Vantix Core Assistant\",\"short_name\":\"Core\",\"start_url\":\"/\",\"display\":\"standalone\",\"background_color\":\"#0b0f14\",\"theme_color\":\"#0b0f14\",\"icons\":[{\"src\":\"icon.svg\",\"sizes\":\"any\",\"type\":\"image/svg+xml\",\"purpose\":\"any\"}]}\n", "/sw.js": "const C = 'core-v3', SHELL = ['/', '/style.css', '/app.js', '/icon.svg'];\nself.addEventListener('install', e => e.waitUntil(caches.open(C).then(c => c.addAll(SHELL))));\nself.addEventListener('activate', e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x !== C).map(x => caches.delete(x))))));\nself.addEventListener('fetch', e => {\n  const u = new URL(e.request.url);\n  if (e.request.method !== 'GET' || u.pathname.startsWith('/api/')) return;\n  e.respondWith(fetch(e.request).catch(() => caches.match(e.request)));\n});\n", "/icon.svg": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 512 512\"><rect width=\"512\" height=\"512\" rx=\"96\" fill=\"#0b0f14\"/><polygon points=\"96,120 188,120 256,300 324,120 416,120 292,420 220,420\" fill=\"#e8e6df\"/><polygon points=\"256,150 296,200 256,250 216,200\" fill=\"#c9a227\"/></svg>\n"};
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
  startSession(res, u); res.json({ name: u.name });
});
function startSession(res, u) {
  const tok = jwt.sign({ id: u.id, name: u.name }, JWT_SECRET, { expiresIn: '30d' });
  res.cookie('tok', tok, { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: 30 * 864e5 });
}
const signups = new Map();
app.post('/api/signup', (req, res) => {
  if (SIGNUPS === 'off') return res.status(403).json({ error: 'Sign-ups are closed for now.' });
  const ip = req.ip, now = Date.now();
  const t = (signups.get(ip) || []).filter(x => now - x < 3600e3);
  if (t.length >= 5) return res.status(429).json({ error: 'Too many sign-ups from this connection. Try again later.' });
  const name = s(req.body?.name, 30).trim(), password = String(req.body?.password || '');
  if (name.length < 3) return res.status(400).json({ error: 'Name needs at least 3 characters.' });
  if (password.length < 8) return res.status(400).json({ error: 'Password needs at least 8 characters.' });
  if (db.prepare('select 1 from users where lower(name)=lower(?)').get(name)) return res.status(409).json({ error: 'That name is taken.' });
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = salt + ':' + crypto.scryptSync(password, salt, 64).toString('hex');
  const r = db.prepare('insert into users(name,hash,plan) values(?,?,?)').run(name, hash, 'free');
  t.push(now); signups.set(ip, t);
  startSession(res, { id: r.lastInsertRowid, name }); res.json({ name });
});
app.post('/api/logout', (_q, res) => { res.clearCookie('tok'); res.json({ ok: true }); });
function auth(req, res, next) {
  try { req.user = jwt.verify(req.cookies.tok, JWT_SECRET); next(); }
  catch { res.status(401).json({ error: 'Please sign in.' }); }
}

// ---------- plans, accounts and data ----------
const PLANS = { free: { chats: 5, customers: 10 }, pro: { chats: 100, customers: 1000 }, business: { chats: 300, customers: 10000 } };
const s = (v, n = 200) => String(v ?? '').slice(0, n);
const dayKey = () => new Date().toISOString().slice(0, 10);
function info(req) {
  const u = db.prepare('select id,name,plan from users where id=?').get(req.user.id);
  if (!u) return null;
  const admin = !!ADMIN_USER && u.name === ADMIN_USER;
  const plan = admin ? 'business' : (PLANS[u.plan] ? u.plan : 'free');
  const used = db.prepare('select n from usage where user_id=? and day=?').get(u.id, dayKey())?.n || 0;
  return { id: u.id, name: u.name, admin, plan, limits: PLANS[plan], used };
}
function phoneDigits(p) {
  let d = String(p || '').replace(/[^\d+]/g, ''); if (!d) return '';
  if (d.startsWith('+')) return d.replace(/\D/g, '');
  d = d.replace(/\D/g, '');
  if (d.startsWith('00')) return d.slice(2);
  if (d.startsWith('0')) return DEFAULT_COUNTRY_CODE + d.slice(1);
  return d.length <= 8 ? DEFAULT_COUNTRY_CODE + d : d;
}
app.get('/api/me', auth, (req, res) => {
  const me = info(req); if (!me) return res.status(401).json({ error: 'Please sign in.' });
  res.json({ name: me.name, plan: me.plan, limits: me.limits, used: me.used, admin: me.admin });
});
app.get('/api/data', auth, (req, res) => res.json({
  customers: db.prepare('select id,name,phone from customers where user_id=? order by name').all(req.user.id),
  appts: db.prepare('select id,customer,date,time,note from appts where user_id=? order by date,time').all(req.user.id)
}));
app.post('/api/customers', auth, (req, res) => {
  const me = info(req); if (!me) return res.status(401).json({ error: 'Please sign in.' });
  const { name, phone } = req.body || {};
  if (!s(name)) return res.status(400).json({ error: 'Name required.' });
  if (db.prepare('select count(*) c from customers where user_id=?').get(me.id).c >= me.limits.customers) return res.status(403).json({ error: 'Customer limit reached for your plan. Upgrade for more.' });
  db.prepare('insert into customers(user_id,name,phone) values(?,?,?)').run(me.id, s(name), s(phone, 40)); res.json({ ok: true });
});
app.delete('/api/customers/:id', auth, (req, res) => { db.prepare('delete from customers where id=? and user_id=?').run(+req.params.id, req.user.id); res.json({ ok: true }); });
app.delete('/api/appts/:id', auth, (req, res) => { db.prepare('delete from appts where id=? and user_id=?').run(+req.params.id, req.user.id); res.json({ ok: true }); });
// admin: list users and change plans (only the user named in ADMIN_USER)
app.get('/api/admin/users', auth, (req, res) => {
  const me = info(req); if (!me?.admin) return res.status(403).json({ error: 'Admins only.' });
  res.json({ users: db.prepare('select name,plan from users order by id desc limit 200').all() });
});
app.post('/api/admin/plan', auth, (req, res) => {
  const me = info(req); if (!me?.admin) return res.status(403).json({ error: 'Admins only.' });
  const { name, plan } = req.body || {};
  if (!PLANS[plan]) return res.status(400).json({ error: 'Unknown plan.' });
  db.prepare('update users set plan=? where name=?').run(plan, s(name)); res.json({ ok: true });
});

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
You cannot place phone calls yourself. For "call X", reply briefly and add a call action; the app shows a tap-to-call button. To ask or tell a saved customer something, write a short natural message in the language that person would read (Arabic for Lebanese contacts unless told otherwise) and add a whatsapp action with that message (use sms only if the user says text or SMS); the app opens it ready to send. To book, add an appointment action with date YYYY-MM-DD and time HH:MM (24h); if the date or customer is missing, ask instead. Reply in the language the user wrote in.
Return ONLY JSON: {"reply":"text","sources":[{"title":"","url":""}],"actions":[{"type":"appointment","customer":"","date":"","time":"","note":""},{"type":"call","customer":""},{"type":"whatsapp","customer":"","message":""},{"type":"sms","customer":"","message":""},{"type":"customer","name":"","phone":""}]}. If you used web search, list pages in sources; otherwise leave it empty.`;

function findCustomer(uid, name) {
  const n = s(name).toLowerCase(); if (!n) return null;
  return db.prepare('select * from customers where user_id=?').all(uid).find(c => c.name.toLowerCase() === n || c.name.toLowerCase().includes(n) || n.includes(c.name.toLowerCase()));
}

app.post('/api/chat', auth, async (req, res) => {
  const me = info(req);
  if (!me) return res.status(401).json({ error: 'Please sign in.' });
  if (me.used >= me.limits.chats) return res.status(429).json({ error: `You reached today's limit for the ${me.plan} plan (${me.limits.chats} questions). Upgrade for more.` });
  if (!underCap()) return res.status(429).json({ error: 'The service is busy today. Please try again tomorrow.' });
  try {
    const { text, mode, history = [], web } = req.body || {};
    if (!s(text, 4000)) return res.status(400).json({ error: 'Empty message.' });
    db.prepare('insert into usage(user_id,day,n) values(?,?,1) on conflict(user_id,day) do update set n=n+1').run(me.id, dayKey());
    const customers = db.prepare('select name,phone from customers where user_id=?').all(me.id);
    const appts = db.prepare('select customer,date,time,note from appts where user_id=?').all(me.id);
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
    const done = [], calls = [], links = [];
    for (const a of Array.isArray(out.actions) ? out.actions : []) {
      if (a.type === 'appointment' && s(a.customer) && /^\d{4}-\d{2}-\d{2}$/.test(s(a.date))) {
        db.prepare('insert into appts(user_id,customer,date,time,note) values(?,?,?,?,?)').run(me.id, s(a.customer), s(a.date), s(a.time, 5), s(a.note)); done.push('Appointment saved.');
      } else if (a.type === 'customer' && s(a.name) && !findCustomer(me.id, a.name)) {
        if (db.prepare('select count(*) c from customers where user_id=?').get(me.id).c >= me.limits.customers) done.push('Customer limit reached for your plan.');
        else { db.prepare('insert into customers(user_id,name,phone) values(?,?,?)').run(me.id, s(a.name), s(a.phone, 40)); done.push('Customer saved.'); }
      } else if (['call', 'whatsapp', 'sms'].includes(a.type)) {
        const c = findCustomer(me.id, a.customer), d = c && phoneDigits(c.phone);
        if (!d) { calls.push({ missing: s(a.customer) }); continue; }
        if (a.type === 'call') calls.push({ name: c.name, phone: '+' + d });
        else {
          const msg = encodeURIComponent(s(a.message, 1000));
          links.push(a.type === 'whatsapp' ? { label: 'WhatsApp ' + c.name, url: `https://wa.me/${d}?text=${msg}` } : { label: 'Text ' + c.name, url: `sms:+${d}?body=${msg}` });
        }
      }
    }
    const sources = (Array.isArray(out.sources) ? out.sources : []).filter(x => /^https?:\/\//.test(x?.url)).slice(0, 5).map(x => ({ title: s(x.title, 80), url: x.url }));
    res.json({ reply: String(out.reply || 'Done.'), sources, done, calls, links, used: me.used + 1, limit: me.limits.chats });
  } catch (e) {
    console.error(e); res.status(500).json({ error: 'Core could not answer. Try again in a moment.' });
  }
});

app.listen(PORT, () => console.log('Vantix Core app running on port ' + PORT));
