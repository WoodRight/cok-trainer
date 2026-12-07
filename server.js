'use strict';
/*
 * Портал обучения ЦОК "Строители Башкирии" — сервер.
 * Express + PostgreSQL. Раздаёт public/index.html (макет) и хранит все данные в БД.
 *
 * Переменные окружения:
 *   DATABASE_URL    — строка подключения к PostgreSQL (обязательно)
 *   ADMIN_PASSWORD  — пароль пользователя admin; при каждом запуске пароль admin приводится к этому значению
 *   APP_SECRET      — ключ шифрования копий паролей учеников (для колонки «Пароль» и кнопки «Письмо» в ведомости).
 *                     Если не задан — генерируется один раз и хранится в БД.
 *   PGSSL           — "0", чтобы подключаться к Postgres без TLS (база в той же закрытой сети)
 *   PORT            — порт (Render задаёт сам, по умолчанию 3000)
 *   SMTP_HOST/PORT/USER/PASS/FROM — исходящая почта (Beget). Письма с доступом ученикам.
 */
const express = require('express');
const compression = require('compression');
const cookieParser = require('cookie-parser');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const { Pool } = require('pg');
const mail = require('./scripts/mail');

const PORT = Number(process.env.PORT) || 3000;
const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) { console.error('DATABASE_URL не задан'); process.exit(1); }
const SESSION_DAYS = 30;
const COOKIE = 'cok_sid';

// PG_DRIVER=neon-ws — подключение к Neon через WebSocket (порт 443), если прямой TCP 5432 недоступен.
const pool = process.env.PG_DRIVER === 'neon-ws' ? (() => {
  const neon = require('@neondatabase/serverless');
  neon.neonConfig.webSocketConstructor = require('ws');
  return new neon.Pool({ connectionString: DATABASE_URL, max: 5, connectionTimeoutMillis: 15000 });
})() : new Pool({
  connectionString: DATABASE_URL,
  // PGSSL=0 или sslmode=disable — без TLS (Postgres в той же сети: docker-compose, внутренний домен Amvera)
  ssl: /localhost|127\.0\.0\.1/.test(DATABASE_URL) || process.env.PGSSL === '0' || /sslmode=disable/.test(DATABASE_URL) ? false : { rejectUnauthorized: false },
  max: 5,
  connectionTimeoutMillis: 15000
});
pool.on('error', e => console.error('Ошибка соединения с БД', e.message));

let ENC_KEY = null;

async function initDb() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users(
      id BIGSERIAL PRIMARY KEY,
      login TEXT NOT NULL,
      login_lc TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'stu',
      email TEXT NOT NULL DEFAULT '',
      access_date TEXT NOT NULL DEFAULT '',
      threshold INT NOT NULL DEFAULT 72,
      pw_hash TEXT NOT NULL,
      pw_enc TEXT NOT NULL DEFAULT '',
      progress JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS docs(
      key TEXT PRIMARY KEY,
      value JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS sessions(
      token TEXT PRIMARY KEY,
      user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      last_seen TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS files(
      id BIGSERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      mime TEXT NOT NULL,
      size INT NOT NULL,
      data BYTEA NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);

  // Ключ шифрования копий паролей
  let secret = process.env.APP_SECRET;
  if (!secret) {
    const r = await pool.query(`SELECT value FROM settings WHERE key='app_secret'`);
    if (r.rows.length) secret = r.rows[0].value;
    else {
      secret = crypto.randomBytes(32).toString('hex');
      await pool.query(`INSERT INTO settings(key,value) VALUES('app_secret',$1) ON CONFLICT (key) DO NOTHING`, [secret]);
      secret = (await pool.query(`SELECT value FROM settings WHERE key='app_secret'`)).rows[0].value;
    }
  }
  ENC_KEY = crypto.createHash('sha256').update(String(secret)).digest();

  // Начальные данные (тесты, материалы) — только при первом запуске
  const seed = JSON.parse(fs.readFileSync(path.join(__dirname, 'seed.json'), 'utf8'));
  await pool.query(`INSERT INTO docs(key,value) VALUES('tests',$1) ON CONFLICT (key) DO NOTHING`, [JSON.stringify(seed.tests)]);
  await pool.query(`INSERT INTO docs(key,value) VALUES('folders',$1) ON CONFLICT (key) DO NOTHING`, [JSON.stringify(seed.folders)]);

  // Администратор: логин всегда admin, пароль из ADMIN_PASSWORD
  const adm = await pool.query(`SELECT id FROM users WHERE role='adm' ORDER BY id LIMIT 1`);
  const envPass = process.env.ADMIN_PASSWORD;
  if (!adm.rows.length) {
    const pass = envPass || crypto.randomBytes(9).toString('base64url');
    if (!envPass) console.log('ВНИМАНИЕ: ADMIN_PASSWORD не задан, сгенерирован пароль admin: ' + pass);
    await pool.query(
      `INSERT INTO users(login,login_lc,name,role,access_date,threshold,pw_hash,progress)
       VALUES('admin','admin','Администратор','adm','2099-12-31',72,$1,$2)`,
      [bcrypt.hashSync(pass, 10), JSON.stringify(emptyProgress('—'))]);
  } else if (envPass) {
    const cur = await pool.query(`SELECT pw_hash FROM users WHERE id=$1`, [adm.rows[0].id]);
    if (!bcrypt.compareSync(envPass, cur.rows[0].pw_hash)) {
      await pool.query(`UPDATE users SET login='admin', login_lc='admin', pw_hash=$1 WHERE id=$2`, [bcrypt.hashSync(envPass, 10), adm.rows[0].id]);
      await pool.query(`DELETE FROM sessions WHERE user_id=$1`, [adm.rows[0].id]);
    }
  }
  await pool.query(`DELETE FROM sessions WHERE last_seen < now() - interval '${SESSION_DAYS} days'`);
}

function emptyProgress(eSt) {
  return { pIdx: 0, pOk: 0, pErr: 0, pAns: {}, pStarted: false, pTime: 0, eOk: 0, eErr: 0, eSt: eSt || 'Не сдавал', eStarted: false, eTime: 0, testsProgress: {}, curTest: 0 };
}

// ---------- Шифрование копии пароля ученика (видна только администратору) ----------
function enc(text) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', ENC_KEY, iv);
  const data = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
  return [iv.toString('base64'), c.getAuthTag().toString('base64'), data.toString('base64')].join('.');
}
function dec(s) {
  try {
    if (!s) return '';
    const [iv, tag, data] = s.split('.').map(x => Buffer.from(x, 'base64'));
    const d = crypto.createDecipheriv('aes-256-gcm', ENC_KEY, iv);
    d.setAuthTag(tag);
    return Buffer.concat([d.update(data), d.final()]).toString('utf8');
  } catch (e) { return ''; }
}

// ---------- Проверка и очистка данных ----------
const num = v => { v = Number(v); return Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0; };
function cleanAnsMap(o) {
  const r = {};
  if (o && typeof o === 'object' && !Array.isArray(o)) {
    let n = 0;
    for (const k of Object.keys(o)) {
      if (n++ > 5000) break;
      if (/^\d{1,5}$/.test(k) && Array.isArray(o[k])) r[k] = o[k].filter(x => Number.isInteger(x) && x >= 0 && x < 1000).slice(0, 100);
    }
  }
  return r;
}
const EST_RE = /^(Не сдавал|В процессе|—|Сдан \(\d{1,3}%\)|Не сдан \(\d{1,3}%\))$/;
function cleanProgress(p) {
  p = p && typeof p === 'object' ? p : {};
  const tp = {};
  if (p.testsProgress && typeof p.testsProgress === 'object') {
    let n = 0;
    for (const k of Object.keys(p.testsProgress)) {
      if (n++ > 500) break;
      const v = p.testsProgress[k];
      if (/^\d{1,16}$/.test(k) && v && typeof v === 'object') tp[k] = { pIdx: num(v.pIdx), pOk: num(v.pOk), pErr: num(v.pErr), pAns: cleanAnsMap(v.pAns) };
    }
  }
  return {
    pIdx: num(p.pIdx), pOk: num(p.pOk), pErr: num(p.pErr), pAns: cleanAnsMap(p.pAns),
    pStarted: !!p.pStarted, pTime: num(p.pTime),
    eOk: num(p.eOk), eErr: num(p.eErr), eSt: EST_RE.test(String(p.eSt || '')) ? String(p.eSt) : 'Не сдавал',
    eStarted: !!p.eStarted, eTime: num(p.eTime),
    testsProgress: tp, curTest: num(p.curTest)
  };
}
const str = (v, max) => String(v == null ? '' : v).slice(0, max || 100000);
function cleanTests(t) {
  if (!Array.isArray(t) || !t.length) throw new Error('Некорректный список тестов');
  return t.slice(0, 500).map(x => {
    if (!x || !Number.isFinite(Number(x.id))) throw new Error('Некорректный тест');
    const qs = Array.isArray(x.questions) ? x.questions : [];
    return {
      id: Number(x.id), name: str(x.name, 500),
      questions: qs.slice(0, 20000).map(q => ({
        t: q && q.t === 'MR' ? 'MR' : 'MC',
        q: str(q && q.q, 20000),
        o: (Array.isArray(q && q.o) ? q.o : []).slice(0, 50).map(o => str(o, 20000)),
        c: (Array.isArray(q && q.c) ? q.c : []).filter(i => Number.isInteger(i) && i >= 0 && i < 50),
        l: str(q && q.l, 20000)
      }))
    };
  });
}
function cleanFolders(f) {
  if (!Array.isArray(f)) throw new Error('Некорректный список разделов');
  return f.slice(0, 1000).map(x => ({
    id: Number(x && x.id) || 0, name: str(x && x.name, 1000),
    items: (Array.isArray(x && x.items) ? x.items : []).slice(0, 5000).map(m => ({
      id: Number(m && m.id) || 0, title: str(m && m.title, 2000), text: str(m && m.text, 500000),
      file: /^\/files\/\d+$/.test(String(m && m.file || '')) ? m.file : '',
      fname: str(m && m.fname, 500)
    }))
  }));
}

// Объект пользователя в формате макета
function toClient(row, withPass) {
  const p = Object.assign(emptyProgress(row.role === 'adm' ? '—' : 'Не сдавал'), row.progress || {});
  const u = {
    id: Number(row.id), n: row.name, l: row.login, r: row.role, m: row.email, d: row.access_date, b: row.threshold,
    pIdx: p.pIdx, pOk: p.pOk, pErr: p.pErr, pAns: p.pAns, pStarted: p.pStarted, pTime: p.pTime,
    eOk: p.eOk, eErr: p.eErr, eSt: p.eSt, eStarted: p.eStarted, eTime: p.eTime,
    testsProgress: p.testsProgress || {}, curTest: p.curTest || 0
  };
  if (withPass) u.p = dec(row.pw_enc);
  return u;
}
function isExpired(row) {
  return row.role !== 'adm' && row.access_date && new Date() > new Date(row.access_date + 'T23:59:59');
}
function fmtDate(d) { const p = String(d || '').split('-'); return p.length === 3 ? p[2] + '.' + p[1] + '.' + p[0] : d; }

// ---------- Приложение ----------
const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(compression());
app.use(cookieParser());

const ah = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

async function auth(req, res, next) {
  const tok = req.cookies[COOKIE];
  if (!tok) return res.status(401).json({ error: 'Требуется вход' });
  const r = await pool.query(
    `SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id
     WHERE s.token=$1 AND s.last_seen > now() - interval '${SESSION_DAYS} days'`, [hashTok(tok)]);
  if (!r.rows.length) return res.status(401).json({ error: 'Требуется вход' });
  const u = r.rows[0];
  if (isExpired(u)) return res.status(403).json({ error: 'Срок доступа истек ' + fmtDate(u.access_date), expired: true });
  req.user = u;
  pool.query(`UPDATE sessions SET last_seen=now() WHERE token=$1 AND last_seen < now() - interval '5 minutes'`, [hashTok(tok)]).catch(() => {});
  next();
}
const hashTok = t => crypto.createHash('sha256').update(String(t)).digest('hex');
function adminOnly(req, res, next) {
  if (!req.user || req.user.role !== 'adm') return res.status(403).json({ error: 'Доступно только администратору' });
  next();
}

async function stateFor(u) {
  const [tests, folders] = await Promise.all([
    pool.query(`SELECT value FROM docs WHERE key='tests'`),
    pool.query(`SELECT value FROM docs WHERE key='folders'`)
  ]);
  let users;
  if (u.role === 'adm') users = (await pool.query(`SELECT * FROM users ORDER BY id`)).rows.map(x => toClient(x, true));
  else users = [toClient(u, false)];
  return { me: { id: Number(u.id) }, users, tests: tests.rows[0].value, folders: folders.rows[0].value };
}

const json = express.json({ limit: '30mb' });

let dbReady = false, dbError = '', readyWaiters = [];
app.get('/healthz', (req, res) => dbReady ? res.send('ok') : res.status(503).send('db: ' + (dbError || 'starting')));
// Пока БД инициализируется (холодный старт), запросы ждут до 25 с, а не получают ошибку.
app.use((req, res, next) => {
  if (dbReady) return next();
  const t = setTimeout(() => { readyWaiters = readyWaiters.filter(f => f !== go); res.status(503).json({ error: 'Сервер запускается, обновите страницу через несколько секунд' }); }, 25000);
  const go = () => { clearTimeout(t); next(); };
  readyWaiters.push(go);
});

// Простое ограничение попыток входа
const attempts = new Map();
function tooMany(ip) {
  const now = Date.now(), a = (attempts.get(ip) || []).filter(t => now - t < 10 * 60 * 1000);
  attempts.set(ip, a);
  return a.length >= 20;
}

app.post('/api/login', json, ah(async (req, res) => {
  const ip = req.ip;
  if (tooMany(ip)) return res.status(429).json({ error: 'Слишком много попыток входа. Попробуйте через 10 минут' });
  const login = String((req.body && req.body.login) || '').trim().toLowerCase();
  const pass = String((req.body && req.body.password) || '').trim();
  const r = await pool.query(`SELECT * FROM users WHERE login_lc=$1`, [login]);
  const u = r.rows[0];
  if (!u || !bcrypt.compareSync(pass, u.pw_hash)) {
    attempts.get(ip).push(Date.now());
    return res.status(401).json({ error: 'Неверный логин или пароль' });
  }
  if (isExpired(u)) return res.status(403).json({ error: 'Срок доступа истек ' + fmtDate(u.access_date) });
  const tok = crypto.randomBytes(32).toString('hex');
  await pool.query(`INSERT INTO sessions(token,user_id) VALUES($1,$2)`, [hashTok(tok), u.id]);
  res.cookie(COOKIE, tok, { httpOnly: true, sameSite: 'lax', secure: req.secure, maxAge: SESSION_DAYS * 864e5, path: '/' });
  res.json(await stateFor(u));
}));

app.post('/api/logout', ah(async (req, res) => {
  const tok = req.cookies[COOKIE];
  if (tok) await pool.query(`DELETE FROM sessions WHERE token=$1`, [hashTok(tok)]);
  res.clearCookie(COOKIE, { path: '/' });
  res.json({ ok: true });
}));

// Проверка сессии при открытии страницы: без входа отвечает 200 {auth:false}, чтобы не засорять консоль браузера
app.get('/api/state', ah(async (req, res, next) => {
  const send = res.status.bind(res);
  res.status = code => { if (code === 401 || code === 403) { res.status = send; return { json: b => res.json({ auth: false, error: code === 403 ? b.error : '' }) }; } return send(code); };
  next();
}), ah(auth), ah(async (req, res) => res.json(await stateFor(req.user))));
app.get('/favicon.ico', (req, res) => res.status(204).end());

// Прогресс текущего пользователя (PUT из приложения, POST — из sendBeacon при закрытии вкладки)
const saveProgress = ah(async (req, res) => {
  const p = cleanProgress(req.body);
  await pool.query(`UPDATE users SET progress=$1 WHERE id=$2`, [JSON.stringify(p), req.user.id]);
  res.json({ ok: true });
});
app.put('/api/me/progress', json, ah(auth), saveProgress);
app.post('/api/me/progress', express.json({ limit: '30mb', type: () => true }), ah(auth), saveProgress);

// ---------- Администратор ----------
app.get('/api/admin/users', ah(auth), adminOnly, ah(async (req, res) => {
  res.json({ users: (await pool.query(`SELECT * FROM users ORDER BY id`)).rows.map(x => toClient(x, true)) });
}));

app.post('/api/admin/users', json, ah(auth), adminOnly, ah(async (req, res) => {
  const b = req.body || {};
  const n = str(b.n, 500).trim(), l = str(b.l, 200).trim(), p = str(b.p, 200).trim();
  if (!n || !l) return res.status(400).json({ error: 'Заполните поля ФИО и Логин' });
  const d = /^\d{4}-\d{2}-\d{2}$/.test(String(b.d || '')) ? b.d : '';
  const thr = Math.min(100, Math.max(1, num(b.b) || 72));
  try {
    const r = await pool.query(
      `INSERT INTO users(login,login_lc,name,role,email,access_date,threshold,pw_hash,pw_enc,progress)
       VALUES($1,$2,$3,'stu',$4,$5,$6,$7,$8,$9) RETURNING *`,
      [l, l.toLowerCase(), n, str(b.m, 500).trim(), d, thr, bcrypt.hashSync(p, 10), enc(p), JSON.stringify(emptyProgress())]);
    res.json({ user: toClient(r.rows[0], true) });
  } catch (e) {
    if (e.code === '23505') return res.status(409).json({ error: 'Пользователь с логином «' + l + '» уже существует' });
    throw e;
  }
}));

app.patch('/api/admin/users/:id', json, ah(auth), adminOnly, ah(async (req, res) => {
  const b = req.body || {}, id = Number(req.params.id);
  if ('d' in b) {
    const d = /^\d{4}-\d{2}-\d{2}$/.test(String(b.d || '')) ? b.d : '';
    await pool.query(`UPDATE users SET access_date=$1 WHERE id=$2 AND role<>'adm'`, [d, id]);
  }
  if ('b' in b) await pool.query(`UPDATE users SET threshold=$1 WHERE id=$2`, [Math.min(100, Math.max(1, num(b.b) || 72)), id]);
  res.json({ ok: true });
}));

app.delete('/api/admin/users/:id', ah(auth), adminOnly, ah(async (req, res) => {
  await pool.query(`DELETE FROM users WHERE id=$1 AND role<>'adm'`, [Number(req.params.id)]);
  res.json({ ok: true });
}));

// Рассылка писем с доступом (администратор)
const mailHits = new Map();
function mailTooMany(key, limit, windowMs) {
  const now = Date.now();
  const a = (mailHits.get(key) || []).filter(t => now - t < windowMs);
  mailHits.set(key, a);
  if (a.length >= limit) return true;
  a.push(now);
  return false;
}

async function loadMailTemplate() {
  try {
    const r = await pool.query(`SELECT value FROM settings WHERE key='mail_template'`);
    if (!r.rows.length) return mail.defaultTemplate();
    const raw = r.rows[0].value;
    const obj = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return mail.normalizeTemplate(obj);
  } catch (e) {
    return mail.defaultTemplate();
  }
}

app.get('/api/admin/mail-template', ah(auth), adminOnly, ah(async (req, res) => {
  const t = await loadMailTemplate();
  res.json({ subject: t.subject, body: t.body, defaults: mail.defaultTemplate() });
}));

app.put('/api/admin/mail-template', json, ah(auth), adminOnly, ah(async (req, res) => {
  let t;
  try { t = mail.parseTemplateInput(req.body); } catch (e) { return res.status(400).json({ error: e.message }); }
  await pool.query(
    `INSERT INTO settings(key,value) VALUES('mail_template',$1)
     ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value`,
    [JSON.stringify(t)]);
  res.json({ ok: true, subject: t.subject, body: t.body });
}));

app.post('/api/admin/users/send-email-all', ah(auth), adminOnly, ah(async (req, res) => {
  if (!mail.mailConfigured()) return res.status(503).json({ error: 'Почта сервера не настроена' });
  if (mailTooMany('bulk:' + req.user.id, 3, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'Слишком много рассылок. Попробуйте через 10 минут' });
  }
  const tpl = await loadMailTemplate();
  const rows = (await pool.query(`SELECT * FROM users WHERE role<>'adm' ORDER BY id`)).rows
    .filter(r => mail.isEmail(r.email));
  let sent = 0, failed = 0;
  const errors = [];
  for (const row of rows) {
    const u = toClient(row, true);
    try {
      await mail.sendAccessMail(u, tpl);
      sent++;
    } catch (e) {
      failed++;
      if (errors.length < 5) errors.push((u.m || '') + ': ' + (e && e.message ? e.message : 'ошибка'));
    }
    if (rows.indexOf(row) < rows.length - 1) await mail.sleep(350);
  }
  res.json({ ok: failed === 0, sent, failed, errors });
}));

app.post('/api/admin/users/:id/send-email', ah(auth), adminOnly, ah(async (req, res) => {
  if (!mail.mailConfigured()) return res.status(503).json({ error: 'Почта сервера не настроена' });
  if (mailTooMany('one:' + req.user.id, 20, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'Слишком много писем. Попробуйте через 10 минут' });
  }
  const id = Number(req.params.id);
  const r = await pool.query(`SELECT * FROM users WHERE id=$1 AND role<>'adm'`, [id]);
  if (!r.rows.length) return res.status(404).json({ error: 'Пользователь не найден' });
  const u = toClient(r.rows[0], true);
  if (!mail.isEmail(u.m)) return res.status(400).json({ error: 'Нет почты' });
  try {
    await mail.sendAccessMail(u, await loadMailTemplate());
  } catch (e) {
    return res.status(502).json({ error: 'Не удалось отправить письмо' });
  }
  res.json({ ok: true });
}));

app.put('/api/admin/tests', json, ah(auth), adminOnly, ah(async (req, res) => {
  let t;
  try { t = cleanTests(req.body && req.body.tests); } catch (e) { return res.status(400).json({ error: e.message }); }
  await pool.query(`UPDATE docs SET value=$1, updated_at=now() WHERE key='tests'`, [JSON.stringify(t)]);
  res.json({ ok: true });
}));

// Сброс прогресса всех пользователей по тесту (при замене/сбросе вопросов теста)
app.post('/api/admin/tests/:id/reset-progress', ah(auth), adminOnly, ah(async (req, res) => {
  const tid = String(Number(req.params.id));
  const rows = (await pool.query(`SELECT id, progress FROM users`)).rows;
  for (const r of rows) {
    const p = cleanProgress(r.progress);
    p.pIdx = 0; p.pAns = {}; p.pOk = 0; p.pErr = 0;
    if (p.testsProgress[tid]) p.testsProgress[tid] = { pIdx: 0, pOk: 0, pErr: 0, pAns: {} };
    await pool.query(`UPDATE users SET progress=$1 WHERE id=$2`, [JSON.stringify(p), r.id]);
  }
  res.json({ ok: true });
}));

// Удаление одного вопроса: вопросы теста и ответы всех пользователей сдвигаются
app.post('/api/admin/tests/:id/remove-question', json, ah(auth), adminOnly, ah(async (req, res) => {
  const tid = Number(req.params.id), idx = Number(req.body && req.body.index);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const doc = (await client.query(`SELECT value FROM docs WHERE key='tests' FOR UPDATE`)).rows[0].value;
    const t = doc.find(x => Number(x.id) === tid);
    if (!t || !Number.isInteger(idx) || idx < 0 || idx >= (t.questions || []).length) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Вопрос не найден' });
    }
    t.questions.splice(idx, 1);
    await client.query(`UPDATE docs SET value=$1, updated_at=now() WHERE key='tests'`, [JSON.stringify(doc)]);
    const shift = a => { const r = {}; for (const k of Object.keys(a || {})) { const i = Number(k); if (i < idx) r[i] = a[k]; else if (i > idx) r[i - 1] = a[k]; } return r; };
    const fix = o => { o.pAns = shift(o.pAns); o.pOk = 0; o.pErr = 0;
      for (const k of Object.keys(o.pAns)) { const q = t.questions[Number(k)]; if (!q) continue;
        const a = o.pAns[k], c = q.c || []; if (a.length === c.length && a.every(x => c.indexOf(x) !== -1)) o.pOk++; else o.pErr++; }
      if (o.pIdx >= t.questions.length) o.pIdx = Math.max(0, t.questions.length - 1); };
    const rows = (await client.query(`SELECT id, progress FROM users`)).rows;
    for (const r of rows) {
      const p = cleanProgress(r.progress);
      const key = String(tid);
      if (p.testsProgress[key]) fix(p.testsProgress[key]);
      if ((p.curTest || doc[0].id) === tid) fix(p);
      await client.query(`UPDATE users SET progress=$1 WHERE id=$2`, [JSON.stringify(p), r.id]);
    }
    await client.query('COMMIT');
    res.json({ questions: t.questions });
  } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; } finally { client.release(); }
}));

app.put('/api/admin/folders', json, ah(auth), adminOnly, ah(async (req, res) => {
  let f;
  try { f = cleanFolders(req.body && req.body.folders); } catch (e) { return res.status(400).json({ error: e.message }); }
  await pool.query(`UPDATE docs SET value=$1, updated_at=now() WHERE key='folders'`, [JSON.stringify(f)]);
  // Удаляем файлы, на которые больше не ссылается ни один материал (старше часа — чтобы не задеть только что загруженные)
  const used = [];
  f.forEach(x => x.items.forEach(m => { if (m.file) used.push(Number(m.file.split('/').pop())); }));
  await pool.query(`DELETE FROM files WHERE NOT (id = ANY($1::bigint[])) AND created_at < now() - interval '1 hour'`, [used]);
  res.json({ ok: true });
}));

app.post('/api/admin/files', ah(auth), adminOnly, express.raw({ type: () => true, limit: '50mb' }), ah(async (req, res) => {
  const name = str(req.query.name, 500) || 'file';
  const mime = str(req.headers['content-type'], 200) || 'application/octet-stream';
  if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: 'Пустой файл' });
  const r = await pool.query(`INSERT INTO files(name,mime,size,data) VALUES($1,$2,$3,$4) RETURNING id`, [name, mime, req.body.length, req.body]);
  res.json({ url: '/files/' + r.rows[0].id });
}));

app.get('/files/:id', ah(auth), ah(async (req, res) => {
  const r = await pool.query(`SELECT name,mime,data FROM files WHERE id=$1`, [Number(req.params.id)]);
  if (!r.rows.length) return res.status(404).send('Файл не найден');
  const f = r.rows[0];
  res.setHeader('Content-Type', f.mime);
  res.setHeader('Content-Disposition', "attachment; filename*=UTF-8''" + encodeURIComponent(f.name));
  res.send(f.data);
}));

app.get(['/', '/index.html'], (req, res) => {
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.use('/api', (req, res) => res.status(404).json({ error: 'Не найдено' }));
app.use((err, req, res, next) => {
  console.error(err);
  if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Слишком большой объём данных' });
  res.status(500).json({ error: 'Ошибка сервера' });
});

// Сначала слушаем порт (платформа ждёт открытого порта), затем инициализируем БД с повторами.
app.listen(PORT, () => console.log('ЦОК портал запущен на порту ' + PORT));
(async function startDb(attempt = 1) {
  try {
    await initDb();
    dbReady = true; dbError = '';
    readyWaiters.splice(0).forEach(f => f());
    console.log('БД готова');
  } catch (e) {
    dbError = (e && (e.code || e.message)) ? String(e.code || '') + ' ' + String(e.message || '').replace(/postgres(ql)?:\/\/\S+/g, '[url]') : 'error';
    console.error('Ошибка инициализации БД (попытка ' + attempt + ')', dbError);
    setTimeout(() => startDb(attempt + 1), Math.min(30000, 2000 * attempt));
  }
})();
