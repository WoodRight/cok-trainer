'use strict';
const nodemailer = require('nodemailer');

const SITE_URL = process.env.SITE_URL || 'https://exam.nokufa.ru';
const SUBJECT = 'Доступ к порталу обучения ЦОК Строители Башкирии';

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

function buildAccessMail(u) {
  const login = String(u.login || u.l || '').replace(/\r|\n/g, '');
  const password = String(u.password || u.p || '').replace(/\r|\n/g, '');
  const until = fmtDate(u.accessDate || u.d);
  const body = 'Логин: ' + login + '\nПароль: ' + password + '\nТестирование открыто до: ' + until + '\n\n' + SITE_URL;
  return {
    from: process.env.SMTP_FROM || 'ЦОК Строители Башкирии <info@nokufa.ru>',
    to: String(u.email || u.m || '').trim(),
    subject: SUBJECT,
    text: body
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

async function sendAccessMail(u) {
  if (!mailConfigured()) throw new Error('SMTP не настроен');
  const msg = buildAccessMail(u);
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
  SITE_URL, SUBJECT, mailConfigured, isEmail, fmtDate, buildAccessMail, verifySmtp, sendAccessMail, sleep
};
