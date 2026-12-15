'use strict';
// Забеги по подземельям: комнаты, бои, награды. Состояние забега — в памяти (в БД пишется ОДИН раз при завершении:
// канал-БД ограничен ~20 записями в минуту, поэтому по каждому удару в БД не пишем). Перезапуск бота обрывает активный забег.
const S = require('./stats');
const B = require('./balance');
const inv = require('./inventory');

function createAdventure({ store, db, config, hooks, logger, combat }) {
  const log = logger.scope('adventure');
  const runs = new Map();
  const key = uid => `char:${uid}`;
  const ttlMs = () => (store.rules().run?.ttlMin ?? 45) * 60_000;
  const slotOf = it => (it?.type === 'weapon' ? 'weapon' : it?.type === 'armor' ? 'armor' : null);

  // Рабочая копия персонажа на время забега
  function makeView(char) {
    const v = JSON.parse(JSON.stringify({ name: char.name, level: char.level || 1, xp: char.xp || 0, gold: char.gold || 0, stats: char.stats, race: char.race,
      traits: char.traits || [], learned: char.learned || [], up: char.up || {}, sp: char.sp || 0, loc: char.loc || store.startCity(), equip: char.equip || {}, inventory: char.inventory || [], ach: char.ach || [], adv: char.adv || {}, res: char.res }));
    const d = S.derive(store, v);
    v.res = S.current(v, d.max, config.regenSec * 1000); // естественная регенерация до входа (в бою её нет)
    return v;
  }
  const maxOf = v => S.derive(store, v).max;

  function addXp(view, xp) {
    const R = store.rules(), gained = []; view.xp = (view.xp || 0) + xp;
    while (view.level < (R.xp?.maxLevel ?? 50) && view.xp >= S.xpNeed(view.level, R)) { view.xp -= S.xpNeed(view.level, R); view.level++; gained.push(view.level); view.sp = (view.sp || 0) + (R.levelUp?.points ?? 3); }
    return gained;
  }
  const traitPicks = v => { const e = store.baseRace(v.race?.name)?.traitEvery || (v.race?.custom ? 0 : 0); return e ? Math.max(0, Math.floor(v.level / e) - (v.traits || []).length) : 0; };
  function grantAch(view, id, lines) {
    if ((view.ach || []).includes(id)) return;
    view.ach = [...(view.ach || []), id];
    const a = store.rules().achievements?.[id];
    lines.push(`🏆 Достижение: **${a?.name || id}**${a?.desc ? ` — ${a.desc}` : ''}`);
  }
  function levelLines(view, gained, lines) {
    for (const l of gained) lines.push(`🆙 **Уровень ${l}!** Здоровье и ресурсы выросли, +${store.rules().levelUp?.points ?? 3} очков расы.`);
    if (gained.length) lines.push('⭐ Потратить очки (навык, прокачка, характеристики): /skill → «⭐ Очки».');
    if (gained.length && traitPicks(view) > 0) lines.push('🌟 Доступна новая **черта**: /skill → «Черты».');
    if (view.level >= 5) grantAch(view, 'level_5', lines);
  }

  // Награда подземелья (однократная для tutorial)
  function applyDungeonRewards(view, id, dungeon) {
    const rw = dungeon.rewards, lines = [];
    if (!rw) return lines;
    view.adv = view.adv || {};
    if (rw.once && view.adv[id]) { lines.push('ℹ️ Награда за это подземелье уже получена раньше.'); return lines; }
    view.adv[id] = 1;
    if (rw.xp) { const g = addXp(view, rw.xp); lines.push(`⭐ Награда: +${rw.xp} опыта`); levelLines(view, g, lines); }
    if (rw.gold) { view.gold = (view.gold || 0) + rw.gold; lines.push(`💰 +${rw.gold} золота`); }
    for (const r of rw.items || []) { if (inv.add(view, r.item, r.qty || 1)) lines.push(`🎁 ${store.item(r.item)?.name || r.item} ×${r.qty || 1}`); }
    for (const itemId of rw.equipIfEmpty || []) {
      const it = store.item(itemId), slot = slotOf(it); if (!it || !slot) continue;
      view.equip = view.equip || {};
      if (!view.equip[slot]) { if (!inv.count(view, itemId)) inv.add(view, itemId, 1); view.equip[slot] = itemId; lines.push(`🧰 Экипировано: ${it.name}`); }
    }
    if (rw.achievement) grantAch(view, rw.achievement, lines);
    return lines;
  }

  async function persist(uid, view, { goldLoss = 0, loc = null } = {}) {
    const max = maxOf(view);
    const res = { hp: Math.max(1, Math.min(max.hp, view.res.hp)), mana: Math.min(max.mana, view.res.mana), stamina: Math.min(max.stamina, view.res.stamina), ts: Date.now() };
    await db.set(config.charCollection, key(uid), { level: view.level, xp: view.xp, gold: Math.max(0, (view.gold || 0) - goldLoss), inventory: inv.compact(view.inventory), equip: view.equip || {}, res, ach: view.ach || [], adv: view.adv || {}, traits: view.traits || [], sp: view.sp || 0, ...(loc ? { loc } : {}) });
  }

  // ---------- забег ----------
  const getRun = uid => { const r = runs.get(uid); if (!r) return null; if (Date.now() - r.touched > ttlMs()) { runs.delete(uid); return null; } return r; };
  const touch = r => { r.touched = Date.now(); return r; };

  // dungeonId — id из dungeons.json или готовый объект (дорога между городами: opts.travel = { dest, cost, from })
  function startRun(uid, char, dungeonId, opts = {}) {
    const custom = dungeonId && typeof dungeonId === 'object';
    const dungeon = custom ? dungeonId : store.dungeon(dungeonId); if (!dungeon) throw Object.assign(new Error('Подземелье не найдено'), { code: 'NOT_FOUND' });
    if (!custom) {
      if ((char.level || 1) < (dungeon.minLevel || 1)) throw Object.assign(new Error(`Нужен уровень ${dungeon.minLevel}`), { code: 'LEVEL' });
      const here = char.loc || store.startCity();
      if (dungeon.city && dungeon.city !== here) throw Object.assign(new Error(`Это подземелье находится в городе «${store.city(dungeon.city)?.name || dungeon.city}». Доберитесь туда: /town → Дорога.`), { code: 'CITY' });
    }
    const run = { uid, dungeonId: custom ? (dungeon.id || 'road') : dungeonId, dungeon, travel: opts.travel || null, view: makeView(char), room: -1, phase: 'intro', combat: null, entered: new Set(), acc: { xp: 0, gold: 0, items: {}, kills: 0 }, last: [], touched: Date.now(), startedAt: Date.now() };
    runs.set(uid, run);
    hooks.emit('adventure:start', { userId: uid, dungeon: run.dungeonId });
    return run;
  }

  function enterRoom(run, idx = run.room + 1) {
    const room = run.dungeon.rooms[idx], v = run.view, notes = [];
    run.room = idx; touch(run);
    if (!run.entered.has(idx)) {
      run.entered.add(idx);
      for (const g of room.give || []) {
        const it = store.item(g.item), slot = slotOf(it); if (!it) continue;
        if (g.ifNoWeapon && v.equip?.weapon) continue;
        inv.add(v, g.item, g.qty || 1); notes.push(`🎁 Найдено: ${it.name}${g.qty > 1 ? ` ×${g.qty}` : ''}`);
        if (g.equip && slot && !(v.equip || {})[slot]) { v.equip = { ...(v.equip || {}), [slot]: g.item }; notes.push(`🧰 Экипировано: ${it.name}`); }
      }
      if (room.heal) { const m = maxOf(v); v.res = { hp: Math.min(m.hp, v.res.hp + Math.ceil(m.hp * room.heal)), mana: Math.min(m.mana, v.res.mana + Math.ceil(m.mana * room.heal)), stamina: Math.min(m.stamina, v.res.stamina + Math.ceil(m.stamina * room.heal)) }; notes.push(`💤 Короткий отдых: восстановлено ${Math.round(room.heal * 100)}% ресурсов`); }
    }
    run.notes = notes;
    run.combat = combat.start(v, { enemies: room.enemies, dark: room.dark, noFlee: room.boss || room.noFlee });
    run.phase = 'fight';
    return run;
  }

  // Вызывается после каждого действия: разбирает исход боя. -> 'continue' | 'cleared' | 'complete' | 'retry' | 'fled' | 'defeat'
  function settle(run) {
    const st = run.combat, v = run.view, p = st.player;
    if (!st.over) return 'continue';
    v.res = { hp: p.hp, mana: p.mana, stamina: p.sta };
    run.last = [];
    if (st.over === 'win') {
      const rw = combat.rollRewards(st), lines = [];
      run.acc.xp += rw.xp; run.acc.gold += rw.gold; run.acc.kills += st.enemies.length;
      v.gold = (v.gold || 0) + rw.gold;
      lines.push(`⭐ +${rw.xp} опыта, 💰 +${rw.gold} золота`);
      for (const [id, q] of Object.entries(rw.items)) { if (inv.add(v, id, q)) { run.acc.items[id] = (run.acc.items[id] || 0) + q; lines.push(`🎁 ${store.item(id)?.name || id} ×${q}`); } else lines.push(`🎒 Нет места для ${store.item(id)?.name || id}`); }
      grantAch(v, 'first_blood', lines);
      levelLines(v, addXp(v, rw.xp), lines);
      run.last = lines;
      run.phase = run.room >= run.dungeon.rooms.length - 1 ? 'complete' : 'cleared';
      return run.phase;
    }
    if (st.over === 'fled') { run.phase = 'fled'; return 'fled'; }
    // поражение
    if (run.dungeon.softDefeat) {
      const m = maxOf(v); v.res = { hp: m.hp, mana: m.mana, stamina: m.stamina };
      run.last = ['💫 Вы теряете сознание… и приходите в себя в начале комнаты. Силы восстановлены (в обучении поражение ничего не стоит).'];
      run.phase = 'retry'; return 'retry';
    }
    run.phase = 'defeat'; return 'defeat';
  }

  // Завершение: запись в БД, награда подземелья. -> { lines, outcome }
  async function finish(run, outcome) {
    const v = run.view, lines = [];
    let goldLoss = 0, loc = null;
    if (outcome === 'complete' && run.travel) {
      const T = run.travel, city = store.city(T.dest);
      v.gold = Math.max(0, (v.gold || 0) - (T.cost || 0)); loc = T.dest;
      lines.push(`⚔️ Нападение отбито!`, `🏙 Вы прибыли в **${city?.icon || ''} ${city?.name || T.dest}** (дорога: −${T.cost || 0} золота).`);
      grantAch(v, 'road_fighter', lines);
      if (!(v.ach || []).includes('first_travel')) grantAch(v, 'first_travel', lines);
    } else if (outcome === 'complete') {
      lines.push(`🏁 Подземелье «${run.dungeon.name}» пройдено!`);
      lines.push(...applyDungeonRewards(v, run.dungeonId, run.dungeon));
    } else if (outcome === 'fled') lines.push('🏃 Вы сбежали из подземелья. Добыча, собранная в пройденных комнатах, остаётся с вами.');
    else if (outcome === 'left') lines.push('🚪 Вы покинули подземелье. Добыча остаётся с вами.');
    else if (outcome === 'defeat') {
      const R = store.rules().defeat || {}, m = maxOf(v);
      goldLoss = Math.floor((v.gold || 0) * (R.goldLoss ?? 0.1)); v.res = { hp: Math.ceil(m.hp * (R.hpFrac ?? 0.3)), mana: v.res.mana, stamina: v.res.stamina };
      lines.push(`☠️ Поражение. Потеряно золота: ${goldLoss}.`);
    }
    await persist(run.uid, v, { goldLoss, loc });
    runs.delete(run.uid);
    log.info(`забег ${run.dungeonId} · ${run.uid} · ${outcome} · опыт ${run.acc.xp}, золото ${run.acc.gold}`);
    hooks.emit('adventure:end', { userId: run.uid, dungeon: run.dungeonId, outcome });
    return { lines, outcome, acc: run.acc, dest: loc };
  }

  // Пропуск обучения: та же награда за прохождение и достижение, без боёв
  async function skip(uid, char, dungeonId) {
    const dungeon = store.dungeon(dungeonId);
    if (!dungeon?.tutorial) throw Object.assign(new Error('Это подземелье нельзя пропустить'), { code: 'NO_SKIP' });
    const v = makeView(char), lines = ['⏭ Обучение пропущено.', ...applyDungeonRewards(v, dungeonId, dungeon)];
    await persist(uid, v);
    hooks.emit('adventure:skip', { userId: uid, dungeon: dungeonId });
    return { lines, outcome: 'skipped' };
  }

  // Снаряжение вне боя
  async function equip(uid, char, slot, itemId) {
    const eq = { ...(char.equip || {}) };
    if (itemId) { const it = store.item(itemId); if (slotOf(it) !== slot || !inv.count({ inventory: char.inventory || [] }, itemId)) throw Object.assign(new Error('Нельзя надеть'), { code: 'BAD_ITEM' }); eq[slot] = itemId; } else delete eq[slot];
    await db.set(config.charCollection, key(uid), { equip: eq });
    return eq;
  }

  const sweep = () => { for (const [u, r] of runs) if (Date.now() - r.touched > ttlMs()) runs.delete(u); };
  setInterval(sweep, 5 * 60_000).unref();
  return { getRun, touch, startRun, enterRoom, settle, finish, skip, equip, addXp, traitPicks, makeView, maxOf, runs };
}
module.exports = createAdventure;
