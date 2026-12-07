'use strict';
const nodemailer = require('nodemailer');

const SITE_URL = process.env.SITE_URL || 'https://exam.nokufa.ru';
const DEFAULT_SUBJECT = 'Доступ к порталу обучения ЦОК Строители Башкирии';
const DEFAULT_BODY = 'Логин: {логин}\nПароль: {пароль}\nТестирование открыто до: {срок}\n\n{ссылка}';
const SUBJECT_MAX = 200;
const BODY_MAX = 20000;
const SUBJECT = DEFAULT_SUBJECT;

function smtpAuth() {
  return {
    user: process.env.SMTP_USER || 'info@nokufa.ru',
    pass: process.env.SMTP_PASS || ''
  };
}

function transportOpts(port) {
  const host = process.env.SMTP_HOST || 'smtp.beget.com';
  const auth = smtpAuth();
  if (Number(port) === 2525) {
    return { host, port: 2525, secure: false, requireTLS: true, auth };
  }
  return { host, port: 465, secure: true, auth };
}

function portOrder() {
  const preferred = Number(process.env.SMTP_PORT) || 465;
  return preferred === 2525 ? [2525, 465] : [465, 2525];
}

function mailConfigured() {
  return !!(smtpAuth().pass && smtpAuth().user);
}

function fmtDate(d) {
  const p = String(d || '').split('-');
  return p.length === 3 ? p[2] + '.' + p[1] + '.' + p[0] : (d || '—');
}

function isEmail(s) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(s || '').trim());
}

function defaultTemplate() {
  return { subject: DEFAULT_SUBJECT, body: DEFAULT_BODY };
}

function oneLine(s) {
  return String(s == null ? '' : s).replace(/[\r\n]+/g, ' ');
}

function cleanBody(s) {
  return String(s == null ? '' : s).replace(/\r\n/g, '\n').replace(/\r/g, '\n')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
}

function normalizeTemplate(t) {
  t = t && typeof t === 'object' ? t : {};
  let subject = oneLine(t.subject).trim();
  let body = cleanBody(t.body);
  if (subject.length > SUBJECT_MAX) subject = subject.slice(0, SUBJECT_MAX).trim();
  if (body.length > BODY_MAX) body = body.slice(0, BODY_MAX);
  if (!subject) subject = DEFAULT_SUBJECT;
  if (!body.trim()) body = DEFAULT_BODY;
  return { subject, body };
}

function parseTemplateInput(t) {
  t = t && typeof t === 'object' ? t : {};
  const subject = oneLine(t.subject).trim();
  const body = cleanBody(t.body);
  if (!subject) throw new Error('Укажите тему письма');
  if (!body.trim()) throw new Error('Укажите текст письма');
  return normalizeTemplate({ subject, body });
}

function placeholderValues(u) {
  u = u || {};
  return {
    'фио': oneLine(u.n || u.name || '').trim(),
    'логин': oneLine(u.l || u.login || '').trim(),
    'пароль': oneLine(u.p || u.password || '').trim(),
    'срок': fmtDate(u.d || u.accessDate),
    'ссылка': SITE_URL
  };
}

function renderTemplate(text, u) {
  const map = placeholderValues(u);
  return String(text == null ? '' : text).replace(/\{([^}]+)\}/g, (all, name) => {
    const key = String(name).trim().toLowerCase();
    return Object.prototype.hasOwnProperty.call(map, key) ? map[key] : all;
  });
}

function buildAccessMail(u, tpl) {
  tpl = normalizeTemplate(tpl);
  const subject = oneLine(renderTemplate(tpl.subject, u)).trim() || DEFAULT_SUBJECT;
  const text = renderTemplate(tpl.body, u);
  return {
    from: process.env.SMTP_FROM || 'ЦОК Строители Башкирии <info@nokufa.ru>',
    to: String(u.email || u.m || '').trim(),
    subject,
    text
  };
}

async function verifySmtp() {
  if (!mailConfigured()) throw new Error('SMTP не настроен');
  let lastErr;
  for (const port of portOrder()) {
    const t = nodemailer.createTransport(transportOpts(port));
    try {
      await t.verify();
      return { ok: true, port: port };
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error('SMTP недоступен');
}

async function sendAccessMail(u, tpl) {
  if (!mailConfigured()) throw new Error('SMTP не настроен');
  const msg = buildAccessMail(u, tpl);
  if (!isEmail(msg.to)) throw new Error('Нет почты');
  let lastErr;
  for (const port of portOrder()) {
    const t = nodemailer.createTransport(transportOpts(port));
    try {
      const info = await t.sendMail(msg);
      return { ok: true, port: port, messageId: info && info.messageId };
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error('Не удалось отправить письмо');
}

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

module.exports = {
  SITE_URL, SUBJECT, DEFAULT_SUBJECT, DEFAULT_BODY, SUBJECT_MAX, BODY_MAX,
  mailConfigured, isEmail, fmtDate, defaultTemplate, normalizeTemplate, parseTemplateInput,
  renderTemplate, placeholderValues, buildAccessMail, verifySmtp, sendAccessMail, sleep
};
