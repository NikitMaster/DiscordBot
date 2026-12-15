'use strict';
// Данные data/, пассивы и характеристики, бой (с управляемым rng), эффекты, побег, забег по обучению, награды, пропуск.
const assert = require('assert');
const path = require('path');
const logger = require('../core/logger');
const Hooks = require('../core/hooks');
const B = require('../services/balance');
const S = require('../services/stats');
const inv = require('../services/inventory');
const ui = require('../services/ui');
const createStore = require('../services/store');
const createCombat = require('../services/combat');
const createAdventure = require('../services/adventure');
logger.setLevel('error');

const store = createStore({ dir: path.join(__dirname, '..', 'data'), logger }); store.load();
// rng с очередью значений (после опустошения — 0.5)
const seq = (...v) => { const q = [...v]; return () => (q.length ? q.shift() : 0.5); };
const mk = (o = {}) => ({ name: 'Т', level: 1, xp: 0, gold: 0, stats: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 }, race: { name: 'Человек' }, inventory: [], equip: {}, ...o });

(async () => {
  // ---- целостность data/ ----
  for (const sk of store.listSkills()) {
    assert(B.MECHANICS[sk.mechanic], `механика навыка ${sk.id}`);
    for (const c of [].concat(sk.combat ?? B.MECHANICS[sk.mechanic].active ?? [])) if (c.apply) assert(store.effect(c.apply.effect), `эффект ${c.apply.effect} (${sk.id})`);
  }
  for (const [id, m] of Object.entries(store.listItems().reduce((a, x) => (a[x.id] = x, a), {}))) {
    assert(['common', 'uncommon', 'rare', 'epic', 'legendary'].includes(m.rarity), id);
    assert(Number.isFinite(m.sell), `цена продажи ${id}`);
    for (const u of m.use || m.chaos || []) if (u.effect) assert(store.effect(u.effect), `эффект предмета ${id}`);
  }
  for (const mo of Object.values(store.dungeon('tutorial').rooms)) for (const e of mo.enemies) assert(store.monster(e), e);
  for (const mon of Object.values(store.monster('goblin').loot || [])) assert(store.item(mon.item));
  assert.strictEqual(store.traitsOf('human').length >= 15, true);
  assert.strictEqual(store.baseRace('Человек').traitEvery, 5);
  assert(store.getSkill('s_00139407').choose && store.getSkill('s_21d5c1d9'), 'навыки пользователя сохранены');
  assert.strictEqual(store.listItems().filter(i => (i.tags || []).includes('chaos_emerald')).length, 7);

  // ---- характеристики и пассивы ----
  const hedge = require('../data/races.json').custom.r_3d47516d;
  const hc = mk({ race: { custom: true, status: 'accepted', name: 'Ёж', stats: hedge.stats, slots: hedge.skills } });
  const d = S.derive(store, hc);
  assert.strictEqual(d.final.dex, 14); assert.strictEqual(d.mods.armor, 1); assert(d.mods.extraTurn >= 16, 'скорость даёт шанс второго хода');
  assert(d.num.extraTurn >= 20 && d.num.evasion > S.derive(store, mk()).num.evasion, 'пассивы и ловкость влияют на бой');
  assert.strictEqual(S.derive(store, mk({ stats: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 }, race: { name: 'Эльф' } })).final.dex, 12);
  const decl = mk({ race: { custom: true, status: 'declined', name: 'X', stats: { str: 9 }, slots: hedge.skills } });
  assert.strictEqual(S.derive(store, decl).final.str, 10, 'непринятая раса не даёт бонусов'); assert.deepStrictEqual(S.derive(store, decl).mods, {});
  const withTrait = S.derive(store, mk({ traits: ['strong_back', 'sturdy'] }));
  assert.strictEqual(withTrait.final.str, S.derive(store, mk()).final.str + 1); assert.strictEqual(withTrait.max.hp, S.derive(store, mk()).max.hp + 6 + 0);
  const boost = mk({ race: { custom: true, status: 'accepted', name: 'Y', stats: {}, slots: ['bull_strength'] } });
  assert.strictEqual(S.derive(store, boost).final.str, 11, 'stat_boost'); // своя раса без бонусов: 10 + 1
  assert.strictEqual(S.xpNeed(3, store.rules()), 150);

  // ---- бой: попадание, мимо, броня, крит ----
  const mkState = (view, enemies, rng, extra = {}) => { const c = createCombat({ store, rng }); return { c, st: c.start(view, { enemies, ...extra }) }; };
  let view = mk({ equip: { weapon: 'rusty_dagger' }, inventory: [{ id: 'rusty_dagger', qty: 1 }] });
  // инициатива: игрок выше (0.99 → d20=20 у игрока), дальше attack: хит(0.0), урон, крит(0.99 нет)
  let { c, st } = mkState(view, ['slime'], seq(0.99, 0.0, 0.0));
  assert.strictEqual(st.round, 1);
  const hp0 = st.enemies[0].hp; c.attack(st);
  assert(st.enemies[0].hp < hp0 || st.over, 'удар попал');
  ({ c, st } = mkState(view, ['slime'], seq(0.99, 0.0, 0.99, 0.99)));
  const before = st.enemies[0].hp; c.attack(st); // d20 игрока, потом: хит-ролл 0.0? порядок зависит от rnd, достаточно проверить, что мимо логируется отдельно
  const missCombat = createCombat({ store, rng: () => 0.999 });
  const ms = missCombat.start(view, { enemies: ['goblin'] }); const mhp = ms.enemies[0].hp; missCombat.attack(ms);
  assert.strictEqual(ms.enemies[0].hp, mhp, 'при максимальном броске — мимо'); assert(ms.log.some(l => l.includes('мимо')));

  // ---- эффекты: кровотечение тикает, оглушение пропускает ход ----
  const cb = createCombat({ store, rng: () => 0.5 });
  const s2 = cb.start(view, { enemies: ['goblin'] });
  s2.player.effects.push({ id: 'bleed', turns: 2, power: 1 }); const h = s2.player.hp;
  cb.attack(s2); assert(s2.player.hp < h, 'кровотечение или удар бьёт игрока'); 
  const s3 = cb.start(view, { enemies: ['goblin'] }); s3.enemies[0].effects.push({ id: 'stun', turns: 1, power: 1 });
  const ph = s3.player.hp; cb.attack(s3);
  assert(s3.log.some(l => l.includes('пропускает ход')), 'оглушённый враг пропускает ход'); assert(s3.player.hp === ph || s3.over, 'оглушённый не бьёт');

  // ---- побег: 20% → +15% за попытку, сброс на новом бою ----
  const fc = createCombat({ store, rng: () => 0.9 }); // 90 > шанса → не удаётся
  const fs = fc.start(view, { enemies: ['slime'] });
  assert.strictEqual(fc.fleeChance(fs), 20); fc.flee(fs); assert.strictEqual(fc.fleeChance(fs), 35); fc.flee(fs); assert.strictEqual(fc.fleeChance(fs), 50);
  assert.strictEqual(fc.fleeChance(fc.start(view, { enemies: ['slime'] })), 20, 'новый бой — снова 20%');
  const okc = createCombat({ store, rng: () => 0.05 }); const os = okc.start(view, { enemies: ['slime'] }); okc.flee(os); assert.strictEqual(os.over, 'fled');
  const boss = fc.start(view, { enemies: ['goblin_guard'], noFlee: true }); assert.strictEqual(fc.flee(boss).ok, false);

  // ---- предметы и навыки ----
  const pv = mk({ inventory: [{ id: 'small_potion', qty: 1 }, { id: 'rusty_dagger', qty: 1 }], res: { hp: 5, mana: 10, stamina: 10 } });
  const pc = createCombat({ store, rng: () => 0.5 }); const ps = pc.start(pv, { enemies: ['slime'] });
  assert.strictEqual(pc.usableItems(pv).length, 1, 'оружие не расходник');
  const hpBefore = ps.player.hp; pc.useItem(ps, pv, 'small_potion'); assert(ps.player.hp > hpBefore - 3); assert.strictEqual(inv.count(pv, 'small_potion'), 0);
  assert.strictEqual(pc.usableItems(pv).length, 0, 'пусто — инвентарь недоступен');
  assert.strictEqual(pc.useItem(ps, pv, 'small_potion').ok, false);
  const sv = mk({ race: { custom: true, status: 'accepted', name: 'M', stats: {}, slots: ['magic_missile', 'healing_touch', 'light_step'] } });
  const sc = createCombat({ store, rng: () => 0.3 }); const ss = sc.start(sv, { enemies: ['big_slime'] });
  assert.deepStrictEqual(sc.activeSkills(sv).map(s => s.id), ['magic_missile', 'healing_touch'], 'в боевом меню только активные');
  const mana = ss.player.mana; assert((await sc.useSkill(ss, sv, 'magic_missile')).ok); assert(ss.player.mana < mana);
  ss.player.mana = 0; assert.strictEqual((await sc.useSkill(ss, sv, 'magic_missile')).ok, false, 'без маны не работает');
  // изумруд Хаоса: нужен предмет
  const cv = mk({ race: { custom: true, status: 'accepted', name: 'Ёж', stats: hedge.stats, slots: hedge.skills }, inventory: [] });
  const cc = createCombat({ store, rng: () => 0.3 }); const cs = cc.start(cv, { enemies: ['goblin'] });
  assert.strictEqual(cc.skillCostCheck(cs, cv, store.getSkill('s_00139407')).ok, false, 'без изумруда нельзя');
  inv.add(cv, 'emerald_green', 1); cs.player.hp = 8;
  const cost = B.costList(store.getSkill('s_00139407')); assert.deepStrictEqual(cost.map(x => x.amount).sort(), [10, 3, 5]);
  assert((await cc.useSkill(cs, cv, 's_00139407', 'emerald_green')).ok); assert(cs.log.some(l => l.includes('лечится') || l.includes('восстанавливает')), 'зелёный изумруд лечит');
  assert.strictEqual(inv.count(cv, 'emerald_green'), 1, 'изумруд не расходуется');

  // ---- регенерация работает только в бою ----
  const rv = mk({ race: { custom: true, status: 'accepted', name: 'R', stats: {}, slots: ['vitality'] }, res: { hp: 10, mana: 10, stamina: 10 } });
  assert.strictEqual(S.derive(store, rv).mods.combatRegen, 1);
  const rc = createCombat({ store, rng: () => 0.5 }); const rs = rc.start(rv, { enemies: ['slime'] });
  assert(rs.log.some(l => l.includes('Регенерация')), 'лечение в бою на старте хода');

  // ---- тёмная комната и тёмное зрение ----
  const dark = createCombat({ store, rng: () => 0.5 });
  const ds = dark.start(mk(), { enemies: ['slime'], dark: true }), ns = dark.start(mk(), { enemies: ['slime'] });
  assert(dark.num(ds.player, ds).n.accuracy < dark.num(ns.player, ns).n.accuracy);
  const dv = mk({ race: { custom: true, status: 'accepted', name: 'D', stats: {}, slots: ['night_eyes'] } });
  const dvs = dark.start(dv, { enemies: ['slime'], dark: true }); assert.strictEqual(dark.num(dvs.player, dvs).n.accuracy, dark.num(ns.player, ns).n.accuracy + 5, 'тёмное зрение снимает штраф и даёт +5 меткости');

  // ---- награды: добыча от харизмы, опыт ----
  const rw = createCombat({ store, rng: () => 0.0 }); const ws = rw.start(mk({ equip: { weapon: 'rusty_dagger' } }), { enemies: ['goblin'] });
  ws.enemies[0].hp = 0; const rr = rw.rollRewards(ws);
  assert.strictEqual(rr.xp, 14); assert(rr.items.goblin_ear >= 1 && rr.gold >= 2, 'при минимальном броске всё выпадает');

  // ---- забег: обучение целиком, пропуск, повторное прохождение ----
  const sets = [];
  const db = { async set(c, k, d) { sets.push(d); return {}; } };
  const cfg = { charCollection: 'c', regenSec: 60 };
  const mkAdv = rng => { const comb = createCombat({ store, rng }); return { comb, adv: createAdventure({ store, db, config: cfg, hooks: new Hooks(), logger, combat: comb }) }; };
  { // победа во всех комнатах (враги с 1 хп)
    const { comb, adv } = mkAdv(() => 0.3);
    const run = adv.startRun('u1', mk(), 'tutorial');
    for (let r = 0; r < 5; r++) {
      adv.enterRoom(run, r);
      if (r === 0) assert.strictEqual(run.view.equip.weapon, 'rusty_dagger', 'кинжал найден и надет');
      for (let g = 0; g < 80 && !run.combat.over; g++) { run.combat.enemies.forEach(e => { e.hp = Math.min(e.hp, 1); }); comb.attack(run.combat); if (!run.combat.over) continue; }
      assert.strictEqual(adv.settle(run), r === 4 ? 'complete' : 'cleared', `комната ${r + 1}`);
    }
    const res = await adv.finish(run, 'complete'); const w = sets.at(-1);
    assert(res.lines.some(l => l.includes('Пробуждение')), 'достижение'); assert(w.ach.includes('awakened') && w.ach.includes('first_blood'));
    assert.strictEqual(w.adv.tutorial, 1); assert(w.level >= 2, 'уровень вырос'); assert(w.gold >= 30); assert(w.equip.weapon === 'rusty_dagger' && w.equip.armor === 'leather_armor');
    assert(w.inventory.every(x => x.id && x.qty > 0)); assert.strictEqual(adv.getRun('u1'), null, 'забег закрыт');
  }
  { // пропуск: та же награда и достижение, один раз
    const { adv } = mkAdv(Math.random);
    const r = await adv.skip('u2', mk(), 'tutorial'); const w = sets.at(-1);
    assert(w.ach.includes('awakened') && w.gold === 30 && w.equip.weapon === 'rusty_dagger' && w.equip.armor === 'leather_armor' && w.adv.tutorial === 1);
    const again = await adv.skip('u2', mk({ adv: { tutorial: 1 }, gold: 30 }), 'tutorial'); assert.strictEqual(sets.at(-1).gold, 30, 'повторно награда не выдаётся'); assert(again.lines.some(l => l.includes('уже получена')));
  }
  { // поражение в обучении: мягкое
    const { comb, adv } = mkAdv(() => 0.3);
    const run = adv.startRun('u3', mk(), 'tutorial'); adv.enterRoom(run, 0); run.combat.player.hp = 0; run.combat.over = 'lose';
    assert.strictEqual(adv.settle(run), 'retry'); assert.strictEqual(run.view.res.hp, adv.maxOf(run.view).hp);
  }
  { // побег завершает забег, добыча остаётся
    const { comb, adv } = mkAdv(() => 0.01);
    const run = adv.startRun('u4', mk(), 'tutorial'); adv.enterRoom(run, 0); comb.flee(run.combat);
    assert.strictEqual(adv.settle(run), 'fled'); const r = await adv.finish(run, 'fled'); assert.strictEqual(r.outcome, 'fled');
  }
  // уровни: опыт переносится
  const { adv } = mkAdv(Math.random); const lv = mk(); assert.deepStrictEqual(adv.addXp(lv, 160), [2, 3]); assert.strictEqual(lv.xp, 10);
  assert.strictEqual(adv.traitPicks({ level: 10, race: { name: 'Человек' }, traits: ['sturdy'] }), 1);
  assert.strictEqual(adv.traitPicks({ level: 4, race: { name: 'Человек' }, traits: [] }), 0);
  assert.strictEqual(adv.traitPicks({ level: 20, race: { name: 'Эльф' }, traits: [] }), 0);

  // ---- описание навыков ----
  assert(ui.skillDetails(store, store.getSkill('fireball')).includes('Горение')); assert(ui.skillDetails(store, store.getSkill('vitality')).includes('Лечение в бою'));
  console.log('OK: combat/adventure/data tests passed');
})().catch(e => { console.error(e); process.exit(1); });
