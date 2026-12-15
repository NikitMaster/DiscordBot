'use strict';
// Тест ИИ-слоя против мок-сервера (OpenAI-совместимого).
const assert = require('assert');
const http = require('http');
const logger = require('../core/logger');
const Hooks = require('../core/hooks');
const createAi = require('../services/ai');

(async () => {
  const K1 = 'key-one-aaaaaa', K2 = 'key-two-bbbbbb';
  const rules = new Map();   // "auth|model" -> { status, retryAfter, msg }
  const seen = [];           // заголовки Authorization
  const srv = http.createServer((req, res) => {
    let b = ''; req.on('data', d => b += d); req.on('end', () => {
      const body = JSON.parse(b); const auth = req.headers.authorization || '';
      seen.push({ path: req.url, auth });
      const rule = rules.get(`${auth.replace('Bearer ', '')}|${body.model}`) || rules.get(`*|${body.model}`) || rules.get('*|*');
      const hdr = { 'Content-Type': 'application/json' };
      if (rule && rule.status !== 200) {
        if (rule.retryAfter) hdr['Retry-After'] = String(rule.retryAfter);
        res.writeHead(rule.status, hdr);
        return res.end(JSON.stringify({ error: { message: rule.msg || 'err' } }));
      }
      res.writeHead(200, hdr);
      res.end(JSON.stringify({ choices: [{ message: { content: `ok from ${body.model}` } }], usage: { total_tokens: 3 } }));
    });
  });
  await new Promise(r => srv.listen(0, r));
  const base = `http://127.0.0.1:${srv.address().port}`;

  const config = { providersError: null, providers: {
    gemini: { endpoint: base + '/g', keys: [K1, K2], models: ['m1', 'm2'] },
    local: { endpoint: base + '/local', keys: [], models: ['l1'] },
  } };
  const events = []; const hooks = new Hooks(); hooks.on('*', (p, e) => events.push(e));
  const ai = createAi({ config, hooks, logger, retryDelayMs: 0 });
  const st = () => Object.fromEntries(ai.status().map(r => [r.id, r.state]));

  await ai.init();
  assert.strictEqual(ai.status().length, 5);
  assert(ai.status().every(r => r.state === 'ok'), 'после старта все живы');
  assert(seen.filter(s => s.path.startsWith('/local')).every(s => s.auth === ''), 'у локальной нет Authorization');

  let r = await ai.chat([{ role: 'user', content: 'hi' }]);
  assert.strictEqual(r.variant, 'gemini/m1#k1');

  rules.set(`${K1}|m1`, { status: 429, retryAfter: 1, msg: `limit for ${K1}` });
  r = await ai.chat([{ role: 'user', content: 'hi' }]);
  assert.strictEqual(r.variant, 'gemini/m1#k2', 'при лимите идёт следующий ключ той же модели');
  assert(events.includes('ai:switched'));
  assert.strictEqual(st()['gemini/m1#k1'], 'down');
  assert(!JSON.stringify(ai.status()).includes(K1), 'ключ не светится в статусе');

  rules.set(`${K2}|m1`, { status: 429 });
  r = await ai.chat([{ role: 'user', content: 'hi' }]);
  assert.strictEqual(r.variant, 'gemini/m2#k1', 'ключи модели кончились -> следующая модель');

  rules.set('*|m2', { status: 401, msg: 'API key not valid' });
  r = await ai.chat([{ role: 'user', content: 'hi' }]);
  assert.strictEqual(r.variant, 'local/l1#nokey', 'Gemini лёг -> локальная');
  assert(events.includes('provider:down'));

  rules.set('*|l1', { status: 400, msg: 'bad prompt' });          // 400 — вина запроса, не провайдера
  await assert.rejects(ai.chat([{ role: 'user', content: 'x' }]), e => e.kind === 'bad_request');
  assert.strictEqual(st()['local/l1#nokey'], 'ok', 'bad_request не убивает вариант');

  rules.set('*|l1', { status: 500 });
  await assert.rejects(ai.chat([{ role: 'user', content: 'x' }]), e => e.code === 'AI_UNAVAILABLE');
  assert(events.includes('ai:unavailable'));

  // восстановление после паузы: K1 на m1 был с Retry-After 1с; чиним всё
  rules.clear();
  await new Promise(r => setTimeout(r, 1100));
  r = await ai.chat([{ role: 'user', content: 'hi' }]);
  assert.strictEqual(r.variant, 'gemini/m1#k1', 'после паузы ключ снова первый');

  // пустой PROVIDERS не ломает
  const ai2 = createAi({ config: { providers: {}, providersError: null }, hooks: new Hooks(), logger });
  await ai2.init(); await assert.rejects(ai2.chat([]), e => e.code === 'AI_UNAVAILABLE');

  // парсер PROVIDERS
  const cfg = require('../core/config');
  process.env.PROVIDERS = '{"g":{"endpoint":"http://x/","keys":["a"],"models":["m"]},"bad":{"models":[]}}';
  assert.deepStrictEqual(Object.keys(cfg.providers), ['g']); assert(cfg.providersError.includes('bad'));
  assert.strictEqual(cfg.providers.g.endpoint, 'http://x');
  process.env.PROVIDERS = '{oops'; assert.deepStrictEqual(cfg.providers, {}); assert(cfg.providersError);

  console.log('OK: ai tests passed');
  process.exit(0);
})().catch(e => { console.error('FAIL', e); process.exit(1); });
