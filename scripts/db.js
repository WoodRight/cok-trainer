'use strict';
// Подключение к Postgres для скриптов переноса.
// PG_DRIVER=neon-ws — через WebSocket-драйвер Neon (если прямой TCP к Neon не проходит);
// нужен `npm i --no-save @neondatabase/serverless ws`.
function makePool(url) {
  if (!url) throw new Error('Не задана строка подключения');
  if (process.env.PG_DRIVER === 'neon-ws') {
    const neon = require('@neondatabase/serverless');
    neon.neonConfig.webSocketConstructor = require('ws');
    return new neon.Pool({ connectionString: url });
  }
  const { Pool } = require('pg');
  const noSsl = /localhost|127\.0\.0\.1|@db:/.test(url) || /sslmode=disable/.test(url) || process.env.PGSSL === '0';
  return new Pool({ connectionString: url, ssl: noSsl ? false : { rejectUnauthorized: false }, max: 2 });
}
module.exports = { makePool, TABLES: ['settings', 'docs', 'users', 'files', 'sessions'] };
