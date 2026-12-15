'use strict';
// Тест ядра без Discord: хуки, кэш, загрузчик хуков, БД-клиент против мок-сервера.
const assert = require('assert');
const http = require('http');
const path = require('path');
const config = require('../core/config');
const logger = require('../core/logger');
const Cache = require('../core/cache');
const Hooks = require('../core/hooks');
const loader = require('../core/loader');
const createDb = require('../services/db');

(async () => {
  // --- хуки ---
  const h = new Hooks(); const seen = [];
  h.on('a', () => { seen.push('late'); }, { priority: 200 });
  h.on('a', () => { seen.push('early'); }, { priority: 1 });
  h.on('*', (_, e) => { seen.push('*' + e); });
  h.on('boom', () => { throw new Error('x'); });
  h.on('stop', () => ({ cancel: true })); h.on('stop', () => seen.push('never'));
  await h.emit('a'); assert.deepStrictEqual(seen, ['early', 'late', '*a']);
  const r = await h.emit('boom'); assert.strictEqual(r.errors.length, 1);
  assert.strictEqual((await h.emit('stop')).cancelled, true); assert(!seen.includes('never'));

  // --- кэш ---
  const c = new Cache({ ttlMs: 30, max: 2 });
  c.set('a', 1); c.set('b', 2); c.set('c', 3);
  assert.strictEqual(c.get('a'), undefined); assert.strictEqual(c.get('c'), 3);
  await new Promise(r => setTimeout(r, 40)); assert.strictEqual(c.get('c'), undefined);

  // --- мок БД ---
  const store = new Map(); let fails = 1; let blockInsertKey = null;
  const srv = http.createServer((req, res) => {
    let body = ''; req.on('data', d => body += d); req.on('end', () => {
      const u = new URL(req.url, 'http://x'); const send = (code, o) => { res.writeHead(code); res.end(JSON.stringify(o)); };
      if (u.pathname === '/health') return send(200, { ok: true });
      if (u.pathname === '/api/insert' && fails-- > 0) return send(500, { ok: false, error: 'tg down' }); // 1 сбой для проверки повторов
      const b = body ? JSON.parse(body) : {};
      if (u.pathname === '/api/insert' && blockInsertKey === b.key) { blockInsertKey = null; return send(400, { ok: false, error: 'blocked' }); }
      if (u.pathname === '/api/insert') { store.set(b.key, b.data); return send(200, { ok: true, mid: 1, key: b.key }); }
      if (u.pathname === '/api/update') { store.set(b.key, { ...store.get(b.key), ...b.patch }); return send(200, { ok: true, mid: 1 }); }
      if (u.pathname === '/api/remove') return send(200, { ok: store.delete(b.key) });
      if (u.pathname === '/api/find') { const q = u.searchParams.get('q'); return send(200, { ok: true, docs: [...store].filter(([k]) => k.includes(q)).map(([key, data]) => ({ mid: 1, key, data })) }); }
      send(404, { ok: false, error: 'not found' });
    });
  });
  await new Promise(r => srv.listen(0, r));
  process.env.DB_API_URL = `http://127.0.0.1:${srv.address().port}`;

  const events = []; const hk = new Hooks(); hk.on('*', (_, e) => events.push(e));
  const db = createDb({ config, cache: new Cache(), hooks: hk, logger });
  await db.set('characters', 'char:1', { name: 'Ivan' });          // insert с повтором после 500
  await db.set('characters', 'char:1', { form: 'wolf' });          // update (слияние)
  const d1 = (await db.get('characters', 'char:1')).data;
  assert.strictEqual(d1.name, 'Ivan'); assert.strictEqual(d1.form, 'wolf'); assert.strictEqual(d1._v, 2);
  assert.deepStrictEqual((await db.history('characters', 'char:1')).map(h => h.v), [1]);   // снимок v1
  for (let n = 0; n < 4; n++) await db.set('characters', 'char:1', { n });                  // v3..v6
  assert.deepStrictEqual((await db.history('characters', 'char:1')).map(h => h.v), [5, 4, 3]); // хранятся 3 последних
  await assert.rejects(db.set('characters', 'char:1', { x: 1 }, { expectVersion: 2 }), e => e.code === 'CONFLICT');
  await db.set('characters', 'char:1', { only: 1 }, { replace: true });                     // v7, полная замена
  const d7 = (await db.get('characters', 'char:1')).data; assert(!('name' in d7) && d7.only === 1 && d7._v === 7);
  await db.rollback('characters', 'char:1', 5);                                             // v8 = копия v5
  const d8 = (await db.get('characters', 'char:1')).data; assert.strictEqual(d8.name, 'Ivan'); assert.strictEqual(d8._v, 8);
  blockInsertKey = 'char:1';                                                                // замена упадёт -> откат
  await assert.rejects(db.set('characters', 'char:1', { z: 1 }, { replace: true }));
  const dr = (await db.get('characters', 'char:1')).data; assert.strictEqual(dr._v, 8); assert.strictEqual(dr.name, 'Ivan');
  assert(events.includes('db:rollback'));
  await assert.rejects(db.set('characters', 'char:2', { big: 'x'.repeat(5000) }), /слишком большой/);
  assert.strictEqual((await db.ping()).ok, true);
  await db.remove('characters', 'char:1'); assert.strictEqualx;
  assert(events.includes('db:up') && events.includes('db:write'));
  srv.close();
  assert.strictEqual((await db.ping()).ok, false); assert(events.includes('db:down'));

  // --- загрузчик хуков ---
  const ctx = { client: {}, config, logger, cache: new Cache(), hooks: new Hooks(), db, commands: new Map(), hookOffs: [] };
  assert.strictEqual(loader.loadHooks(ctx, path.join(__dirname, '..', 'hooks')), 8);
  const n1 = ctx.hooks.count(); loader.loadHooks(ctx, path.join(__dirname, '..', 'hooks'));
  assert.strictEqual(ctx.hooks.count(), n1, 'reload не должен дублировать слушателей');
  console.log('OK: all core tests passed');
  process.exit(0);
})().catch(e => { console.error('FAIL', e); process.exit(1); });
