'use strict';
// Загрузка данных из JSON-файла (export-data.js) в новую базу.
// Схему создаёт сам сервер: сначала один раз запустите приложение на новой базе, потом импорт, потом перезапуск приложения.
//   DATABASE_URL=... node scripts/import-data.js dump.json
// ВНИМАНИЕ: все текущие данные в целевой базе заменяются данными из файла.
const fs = require('fs');
const { makePool, TABLES } = require('./db');

(async () => {
  const file = process.argv[2] || 'dump.json';
  const dump = JSON.parse(fs.readFileSync(file, 'utf8'));
  const pool = makePool(process.env.DST_DATABASE_URL || process.env.DATABASE_URL);
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query(`TRUNCATE ${TABLES.join(', ')} RESTART IDENTITY CASCADE`);
    for (const t of TABLES) {
      const rows = dump.tables[t] || [];
      for (const row of rows) {
        const cols = Object.keys(row);
        const vals = cols.map(k => {
          const v = row[k];
          if (v && typeof v === 'object' && v.$bytea !== undefined) return Buffer.from(v.$bytea, 'base64');
          if (v !== null && typeof v === 'object') return JSON.stringify(v); // jsonb
          return v;
        });
        await c.query(`INSERT INTO ${t}(${cols.join(',')}) VALUES(${cols.map((_, i) => '$' + (i + 1)).join(',')})`, vals);
      }
      console.log(t + ': ' + rows.length);
    }
    for (const t of ['users', 'files']) {
      await c.query(`SELECT setval(pg_get_serial_sequence('${t}','id'), GREATEST((SELECT COALESCE(MAX(id),0) FROM ${t}),1), (SELECT COUNT(*)>0 FROM ${t}))`);
    }
    await c.query('COMMIT');
    console.log('Готово. Перезапустите приложение, чтобы оно подхватило ключ шифрования из перенесённых данных.');
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally { c.release(); await pool.end(); }
})().catch(e => { console.error('Ошибка:', e.message); process.exit(1); });
