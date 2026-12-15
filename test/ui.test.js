'use strict';
// Листание, настройки уведомлений, логи с id, обновление навыка, админская генерация без баланса.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const logger = require('../core/logger');
const Hooks = require('../core/hooks');
const Cache = require('../core/cache');
const B = require('../services/balance');
const pager = require('../services/pager');
const createSettings = require('../services/settings');
const createStore = require('../services/store');
const createAgent = require('../services/agent');
const createRace = require('../services/race');
const loader = require('../core/loader');

(async () => {
  // листы по 15
  const items = Array.from({ length: 40 }, (_, i) => i);
  let pg = pager.paginate(items, 0); assert.strictEqual(pg.items.length, 15); assert.strictEqual(pg.pages, 3);
  pg = pager.paginate(items, 2); assert.deepStrictEqual(pg.items, items.slice(30, 40));
  assert.strictEqual(pager.paginate(items, 99).page, 2, 'страница за пределами = последняя');
  assert.strictEqual(pager.paginate([], 5).pages, 1);

  // логи: id и подробности
  const log = logger.scope('t'); log.info('привет', { prompt: [{ role: 'user', content: 'x' }], user: { id: 1 } });
  const last = logger.tail(1)[0];
  assert(last.id > 0 && logger.get(last.id).meta.user.id === 1 && logger.get(999999) === null);

  // настройки: пустой канал = ничего не отправлять, сохранение на диск
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rpgset-'));
  const cfg = { panelChannelId: '' };
  let st = createSettings({ dir, config: cfg, logger });
  assert.strictEqual(st.channel(), ''); assert.strictEqual(st.get('notifyStart'), true);
  cfg.panelChannelId = '111'; assert.strictEqual(st.channel(), '111', 'null = брать из .env');
  st.set('channelId', ''); assert.strictEqual(st.channel(), '', 'пусто = выключено, даже если в .env задан');
  st.set('channelId', '222'); st.set('notifyStop', false);
  st = createSettings({ dir, config: cfg, logger });
  assert.strictEqual(st.channel(), '222'); assert.strictEqual(st.get('notifyStop'), false, 'настройки пережили перезапуск');

  // store.updateSkill
  const store = createStore({ dir, logger }); store.load();
  const a = store.addSkill({ name: 'Старый', description: 'd', kind: 'active', mechanic: 'speed', power: 1, cost: 2, exec: '(api) => ({ text: "x" })', authorId: '5', authorName: 'bob' });
  const u = store.updateSkill(a.id, { name: 'Новый', description: 'e', kind: 'passive', mechanic: 'darkvision', power: 1, cost: 1 });
  assert.strictEqual(u.name, 'Новый'); assert.strictEqual(u.authorId, '5'); assert(!u.exec, 'старый код убран'); assert.strictEqual(u.createdAt, a.createdAt);
  assert.strictEqual(store.updateSkill('нет', {}), null);

  // админ: навык без бюджета и кулдауна (механики и код всё равно проверяются)
  B.setLimits({ budget: 12, statMax: 10, statMin: -10, refund: 4, textMax: 500, maxCodeSkills: 2, cooldownSec: 30 });
  const hooks = new Hooks(); const cache = new Cache();
  loader.loadHooks({ hooks, hookOffs: [], db: {}, config: { charCollection: 'c' }, logger, cache, store, settings: st, client: {}, commands: new Map() }, path.join(__dirname, '..', 'hooks'));
  let script = []; const sent = [];
  const ai = { chat: async m => { sent.push(m); return { text: script.shift(), variant: 'f' }; } };
  const race = createRace({ ai, agent: createAgent({ ai, hooks, logger }), cache, hooks, store, config: {}, logger });
  script = [JSON.stringify({ skills: [{ name: 'Гнев богов', description: 'Мощь', kind: 'active', mechanic: 'flight', power: 1 }] }), JSON.stringify({ exec: "(api) => ({ text: 'гром ' + api.roll(100) })" })];
  const r1 = await race.generateSkill('Очень сильный навык, бьющий молнией');
  assert(r1.skill.cost > 4 && r1.skill.exec, 'сильный навык не обрезан бюджетом, код получен');
  assert(sent[0][1].content.includes('РЕЖИМ АДМИНА'));
  script = [JSON.stringify({ skills: [{ name: 'Хак', description: 'x', kind: 'active', mechanic: 'speed', power: 1 }] }), JSON.stringify({ exec: "(api) => process.exit()" })];
  const r2 = await race.generateSkill('навык');   // и повторно сразу: кулдауна для админа нет
  assert(!r2.skill.exec && r2.notes.some(n => n.includes('не создан')), 'опасный код админ-генерации тоже отсеивается');
  console.log('OK: ui/settings/logs/admin-skill tests passed');
  process.exit(0);
})().catch(e => { console.error('FAIL', e); process.exit(1); });
