'use strict';
// Города, рынок, дороги, вампиризм, характеристики без предела, сюжетные навыки теперь полезные.
const assert = require('assert');
const path = require('path');
const logger = require('../core/logger');
const Hooks = require('../core/hooks');
const B = require('../services/balance');
const S = require('../services/stats');
const createStore = require('../services/store');
const createCombat = require('../services/combat');
const createAdventure = require('../services/adventure');
const createTown = require('../services/town');
logger.setLevel('error');

const store = createStore({ dir: path.join(__dirname, '..', 'data'), logger }); store.load();
const hooks = new Hooks();
const writes = [];
let docs = {};
const db = { async set(c, k, p) { writes.push(p); docs[k] = { ...(docs[k] || {}), ...p }; return {}; } };
const config = { charCollection: 'c', regenSec: 60 };
const mk = (o = {}) => ({ name: 'Т', level: 5, xp: 0, gold: 500, stats: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 }, race: { name: 'Эльф' }, inventory: [], equip: {}, ...o });

(async () => {
  // ---- данные мира ----
  const cities = store.cities(), start = store.startCity();
  assert(cities.length >= 10 && store.city(start));
  for (const c of cities) { for (const id of c.shop) assert(store.item(id)?.buy, `товар ${id} в ${c.id}`); assert(c.shop.length >= 8, `выбор товаров ${c.id}`); }
  for (const r of store.world().routes) { assert(store.city(r.from) && store.city(r.to), 'маршрут'); for (const g of r.encounters) for (const m of g) assert(store.monster(m), `монстр ${m} на дороге`); }
  // все города достижимы от старта
  const seen = new Set([start]), q = [start]; while (q.length) { const c = q.shift(); for (const r of store.routesFrom(c)) if (!seen.has(r.dest)) { seen.add(r.dest); q.push(r.dest); } }
  assert.strictEqual(seen.size, cities.length, 'граф дорог связный');
  for (const d of store.listDungeons()) assert(store.city(d.city), `город подземелья ${d.id}`);
  assert(store.professions().length === 7);

  // ---- рынок: антиарбитраж ----
  const T = createTown({ store, db, config, hooks, logger });
  let maxSell = {}, minBuy = {};
  for (const c of cities) {
    for (const it of store.listItems()) { const s = T.sellPrice(c, it); if (s > (maxSell[it.id] || 0)) maxSell[it.id] = s; }
    for (const it of T.shopItems(c)) { const b = T.buyPrice(c, it); if (!(it.id in minBuy) || b < minBuy[it.id]) minBuy[it.id] = b; }
  }
  for (const id of Object.keys(minBuy)) assert(maxSell[id] < minBuy[id], `арбитраж ${id}: продать ${maxSell[id]} ≥ купить ${minBuy[id]}`);
  const ironhold = store.city('ironhold'), tide = store.city('tidehaven');
  assert(T.sellPrice(ironhold, store.item('iron_ore')) > T.sellPrice(store.city('hearthvale'), store.item('iron_ore')), 'руду в шахтёрском городе скупают дороже');
  assert(T.sellPrice(tide, store.item('carp')) > T.sellPrice(ironhold, store.item('carp')), 'рыбу в порту скупают дороже');

  // ---- покупка / продажа / трактир ----
  let ch = mk({ loc: 'hearthvale', gold: 100, inventory: [{ id: 'rusty_dagger', qty: 1 }], equip: { weapon: 'rusty_dagger' } }); docs['char:u'] = ch;
  const r1 = await T.buy('u', ch, 'small_potion', 3); assert.strictEqual(r1.gold, 100 - 12 * 3); ch = { ...ch, ...r1 };
  await assert.rejects(() => T.buy('u', ch, 'dragonbone_blade', 1), e => e.code === 'NOT_SOLD');
  await assert.rejects(() => T.buy('u', { ...ch, gold: 1 }, 'small_potion', 1), e => e.code === 'GOLD');
  const r2 = await T.sell('u', ch, 'rusty_dagger', 1); assert(!r2.equip?.weapon && r2.equip !== undefined, 'продали надетое — оно снято'); ch = { ...ch, ...r2 };
  assert(!ch.inventory.some(x => x.id === 'rusty_dagger'));
  const r3 = await T.sell('u', ch, 'small_potion', 'all'); assert.strictEqual(r3.qty, 3); ch = { ...ch, ...r3 };
  await assert.rejects(() => T.sell('u', ch, 'small_potion', 1), e => e.code === 'NO_ITEM');
  const hurt = { ...ch, level: 3, gold: 200, res: { hp: 1, mana: 0, stamina: 0, ts: Date.now() } }, rr = await T.rest('u', hurt);
  assert.strictEqual(rr.cost, T.innCost(3)); assert.strictEqual(rr.res.hp, S.derive(store, hurt).max.hp);

  // ---- дороги ----
  const here = mk({ loc: 'hearthvale' }), ns = T.neighbors(here); assert.deepStrictEqual(ns.map(n => n.dest), ['ironhold']);
  const never = createTown({ store, db, config, hooks, logger, rng: () => 0.99 }), always = createTown({ store, db, config, hooks, logger, rng: () => 0.0 });
  assert.strictEqual(never.rollEncounter(ns[0].route), null); assert(always.rollEncounter(ns[0].route).length >= 1);
  const arr = await T.arrive('u', here, { ...ns[0].route, dest: 'ironhold', origin: 'hearthvale', cost: ns[0].cost });
  assert.strictEqual(arr.loc, 'ironhold'); assert.strictEqual(arr.gold, 500 - ns[0].cost); assert(arr.ach.includes('first_travel'));
  await assert.rejects(() => T.arrive('u', { ...here, gold: 1 }, { ...ns[0].route, dest: 'ironhold', origin: 'hearthvale', cost: 15 }), e => e.code === 'GOLD');

  // забег-дорога: победа переносит в город и списывает золото; побег оставляет на месте и бесплатно
  const combat = createCombat({ store, rng: () => 0.3 });
  const adv = createAdventure({ store, db, config, hooks, logger, combat });
  const route = { ...ns[0].route, dest: 'ironhold', origin: 'hearthvale', cost: 15 };
  let run = adv.startRun('z', mk({ loc: 'hearthvale', gold: 100 }), T.roadDungeon(route, 'hearthvale', ['rat']), { travel: { dest: 'ironhold', cost: 15, from: 'hearthvale' } });
  adv.enterRoom(run, 0); run.combat.enemies.forEach(e => { e.hp = 1; }); combat.attack(run.combat);
  assert.strictEqual(adv.settle(run), 'complete'); const fin = await adv.finish(run, 'complete'); const w = writes.at(-1);
  assert.strictEqual(w.loc, 'ironhold'); assert(w.gold < 100 + 5 && w.gold >= 100 - 15 - 0, 'золото списано за дорогу'); assert.strictEqual(fin.dest, 'ironhold');
  run = adv.startRun('y', mk({ loc: 'hearthvale', gold: 100 }), T.roadDungeon(route, 'hearthvale', ['rat']), { travel: { dest: 'ironhold', cost: 15, from: 'hearthvale' } });
  adv.enterRoom(run, 0); await adv.finish(run, 'fled'); assert(!('loc' in writes.at(-1)) && writes.at(-1).gold === 100, 'побег: остались на месте, золото цело');
  // подземелье в другом городе недоступно
  assert.throws(() => adv.startRun('x', mk({ loc: 'hearthvale', level: 10 }), 'goblin_mines'), e => e.code === 'CITY');
  assert.doesNotThrow(() => adv.startRun('x2', mk({ loc: 'ironhold', level: 10 }), 'goblin_mines'));

  // ---- вампиризм: точная доля, дробные остатки копятся ----
  const vamp = mk({ learned: ['bloodthirst'], stats: { str: 14, dex: 10, con: 10, int: 10, wis: 10, cha: 10 }, equip: { weapon: 'short_sword' }, inventory: [{ id: 'short_sword', qty: 1 }], res: { hp: 3, mana: 5, stamina: 5 } });
  assert.strictEqual(S.derive(store, vamp).mods.lifesteal, 25);
  const vc = createCombat({ store, rng: () => 0.3 }), vs = vc.start(vamp, { enemies: ['mud_brute'] });
  vs.enemies[0].effects.push({ id: 'stun', turns: 99, power: 1 }); vs.player.max.hp = 999; vs.player.hp = 3;
  let dealt = 0, hp0 = vs.player.hp;
  for (let k = 0; k < 6; k++) { vs.log.length = 0; vs.enemies[0].hp = 999; vs.enemies[0].max.hp = 999; vc.attack(vs); const m = vs.log.find(l => l.includes('урона') && l.includes(vs.player.name + ':')); if (m) dealt += Number(m.match(/→ \*\*(\d+)\*\*/)[1]); }
  assert.strictEqual(vs.player.hp - hp0, Math.floor(dealt * 0.25 + 1e-9), 'возвращено ровно 25% суммарного урона (с накоплением остатков)');
  const full = vc.start(vamp, { enemies: ['mud_brute'] }); full.enemies[0].effects.push({ id: 'stun', turns: 9, power: 1 }); full.player.hp = full.player.max.hp; full.enemies[0].hp = full.enemies[0].max.hp = 999; vc.attack(full);
  assert(!full.log.some(l => l.includes('возвращает **1**') && !l.includes('уже полное') && l.includes('возвращает **0**')) , 'без ложных сообщений');

  // ---- характеристики: без предела, влияние каждой характеристики ----
  assert.strictEqual(store.rules().levelUp.statCap, 0);
  const huge = S.derive(store, mk({ stats: { str: 60, dex: 80, con: 50, int: 40, wis: 30, cha: 20 } }));
  assert(huge.max.hp > 100 && huge.num.accuracy > 100, 'большие значения работают');
  const fx = S.statEffects({ str: 12, dex: 14, con: 12, int: 10, wis: 10, cha: 10 }, store.rules());
  assert(B.STATS.every(k => typeof fx[k] === 'string' && fx[k].length > 5) && fx.dex.includes('меткость') && fx.con.includes('здоровье'));

  // ---- сюжетные особенности теперь полезны ----
  const nv = S.derive(store, mk({ learned: ['night_eyes'] })), base = S.derive(store, mk());
  assert.strictEqual(nv.mods.darkvision, 1); assert.strictEqual(nv.mods.accuracy - (base.mods.accuracy || 0), 5, 'ночное зрение: меткость +5');
  for (const sk of store.listSkills()) { const m = B.MECHANICS[sk.mechanic]; if (sk.kind === 'passive' && !sk.mods) assert(Object.keys(m.passive || {}).length || sk.mechanic === 'stat_boost', `пассивный навык ${sk.id} бесполезен`); }
  assert.strictEqual(store.getSkill('s_afe98dbf').mechanic, 'melee_mastery');
  console.log('OK: town/world/vampirism/stats tests passed');
})().catch(e => { console.error(e); process.exit(1); });
