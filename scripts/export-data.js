'use strict';
// Выгрузка всех данных портала в JSON-файл.
//   SRC_DATABASE_URL=... node scripts/export-data.js dump.json
const fs = require('fs');
const { makePool, TABLES } = require('./db');

(async () => {
  const out = process.argv[2] || 'dump.json';
  const pool = makePool(process.env.SRC_DATABASE_URL || process.env.DATABASE_URL);
  const dump = { exportedAt: new Date().toISOString(), tables: {} };
  for (const t of TABLES) {
    const r = await pool.query(`SELECT * FROM ${t}`);
    dump.tables[t] = r.rows.map(row => {
      const o = {};
      for (const [k, v] of Object.entries(row)) o[k] = Buffer.isBuffer(v) ? { $bytea: v.toString('base64') } : v;
      return o;
    });
    console.log(t + ': ' + r.rows.length);
  }
  fs.writeFileSync(out, JSON.stringify(dump));
  console.log('Сохранено в ' + out);
  await pool.end();
})().catch(e => { console.error('Ошибка:', e.message); process.exit(1); });
