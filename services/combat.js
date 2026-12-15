'use strict';
// Боевой движок. Чистая логика без Discord: состояние боя — обычный объект, rng подменяется в тестах.
// Все числа берутся из data/ (rules.json, mechanics.json, effects.json, items.json, monsters.json) и из характеристик бойцов.
//   СИЛА → урон оружием «str»; ЛОВКОСТЬ → меткость, уклонение, инициатива, шанс второго хода, крит, урон оружием «dex»;
//   ТЕЛОСЛОЖЕНИЕ → здоровье, выносливость, природная защита; ИНТЕЛЛЕКТ → мана и урон магией;
//   МУДРОСТЬ → шанс крита и сопротивление эффектам; ХАРИЗМА → шанс добычи (у монстров — боевой дух: бегут при низком здоровье).
const B = require('./balance');
const S = require('./stats');
const inv = require('./inventory');

function createCombat({ store, rng = Math.random }) {
  const rules = () => store.rules();
  const rnd = (a, b) => a + Math.floor(rng() * (b - a + 1));
  const chance = p => rng() * 100 < p;
  const pick = list => list[Math.floor(rng() * list.length)];

  // ---------- бойцы ----------
  function playerFighter(view) {
    const d = S.derive(store, view); // естественной регенерации в бою нет: ресурсы берём как есть
    return { side: 'player', name: view.name, level: view.level || 1, stats: d.final, mods: d.mods, max: d.max, gear: d.gear,
      hp: Math.min(d.max.hp, view.res?.hp ?? d.max.hp), mana: Math.min(d.max.mana, view.res?.mana ?? d.max.mana), sta: Math.min(d.max.stamina, view.res?.stamina ?? d.max.stamina),
      effects: [], icon: '🧑' };
  }
  function monsterFighter(id) {
    const def = store.monster(id); if (!def) throw new Error(`Монстр «${id}» не найден в data/monsters.json`);
    const stats = { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10, ...def.stats };
    const hp = Math.max(1, (def.hpBase || 8) + 2 * B.mod(stats.con) + 2 * ((def.level || 1) - 1));
    return { side: 'enemy', id, name: def.name, icon: def.icon || '👾', level: def.level || 1, stats, mods: { armor: def.armor || 0, ...(def.mods || {}) }, def,
      max: { hp, mana: 0, stamina: 0 }, hp, mana: 0, sta: 0, effects: [], gear: { weapon: null, armorDef: 0 }, boss: !!def.boss };
  }

  // ---------- эффекты ----------
  const eff = id => store.effect(id);
  function effMods(f) { // базовые бонусы + бонусы действующих эффектов
    const m = { ...f.mods };
    for (const e of f.effects) S.addMods(m, eff(e.id)?.mods, e.power || 1);
    return m;
  }
  const num = (f, state) => {
    const m = effMods(f), n = S.numbers(f.stats, f.level, m, rules(), f.gear.armorDef);
    if (state?.dark && f.side === 'player' && !m.darkvision) n.accuracy -= rules().hit?.darkPenalty ?? 15;
    return { m, n };
  };
  function addEffect(f, id, turns, power = 1) {
    const def = eff(id); if (!def) return false;
    const t = turns || def.turns || 2, ex = f.effects.find(e => e.id === id);
    if (ex) { ex.turns = Math.max(ex.turns, t); ex.power = Math.max(ex.power || 1, power); } else f.effects.push({ id, turns: t, power });
    return true;
  }
  const hasSkip = f => f.effects.some(e => eff(e.id)?.skipTurn);
  const effText = f => f.effects.map(e => `${eff(e.id)?.icon || '•'} ${eff(e.id)?.name || e.id} (${e.turns})`);

  // Попытка наложить негативный эффект: мудрость цели снижает шанс
  function tryApply(state, from, to, ap, log) {
    if (!ap) return;
    const def = eff(ap.effect); if (!def) return;
    let p = ap.chance ?? 100;
    if (def.kind === 'debuff' && to !== from) p = p * (1 - num(to, state).n.effectResist / 100);
    if (chance(p)) { addEffect(to, ap.effect, ap.turns, ap.power || 1); log.push(`${def.icon} ${to.name}: **${def.name}**`); }
  }

  function tickEffects(state, f, log) { // в начале хода бойца: урон/лечение за ход, затем −1 к длительности
    for (const e of f.effects) {
      const d = eff(e.id), hp = d?.tick?.hp;
      if (hp) {
        const v = hp * (e.power || 1);
        f.hp = Math.min(f.max.hp, f.hp + v);
        log.push(`${d.icon} ${f.name} ${v < 0 ? `теряет ${-v} здоровья (${d.name})` : `восстанавливает ${v} здоровья (${d.name})`}`);
      }
    }
    f.effects.forEach(e => { e.turns--; });
    const gone = f.effects.filter(e => e.turns <= 0);
    f.effects = f.effects.filter(e => e.turns > 0);
    for (const e of gone) log.push(`▫️ ${f.name}: эффект «${eff(e.id)?.name || e.id}» закончился`);
  }

  // ---------- урон ----------
  // spec: { min, max, statMod, school: physical|magic, mult, flat }
  function strike(state, att, def, spec, log, label) {
    const A = num(att, state), D = num(def, state);
    const hit = S.clamp(A.n.accuracy - D.n.evasion, rules().hit?.min ?? 10, rules().hit?.max ?? 95);
    if (!chance(hit)) { log.push(`💨 ${att.name}: ${label} — **мимо**`); return { hit: false, dmg: 0 }; }
    let d = rnd(spec.min, spec.max) + (spec.statMod || 0) + (spec.flat || 0) + (A.m.dmgFlat || 0);
    d *= (1 + (A.m.dmgMul || 0)) * (spec.mult || 1);
    const crit = chance(A.n.crit);
    if (crit) d *= rules().crit?.mult ?? 2;
    if (spec.school !== 'magic') d *= 1 - S.clamp(D.n.armor * 0.08, 0, 0.6); // броня снижает физический урон на 8% за очко (до 60%)
    d *= 1 - D.n.resist / 100;
    d = Math.max(1, Math.round(d));
    def.hp = Math.max(0, def.hp - d);
    log.push(`${crit ? '💥' : '🗡️'} ${att.name}: ${label} → **${d}** урона${crit ? ' (КРИТ!)' : ''} · ${def.name} ${def.hp}/${def.max.hp}`);
    if (A.m.lifesteal && d > 0) { // вампиризм: точная доля урона, дробные остатки копятся между ударами
      att.lsAcc = (att.lsAcc || 0) + d * A.m.lifesteal / 100;
      const h = Math.floor(att.lsAcc); att.lsAcc -= h;
      const before = att.hp; att.hp = Math.min(att.max.hp, att.hp + h);
      log.push(h > 0 ? `🩸 ${att.name} возвращает **${att.hp - before}** здоровья (${A.m.lifesteal}% от ${d})${att.hp - before < h ? ' — здоровье уже полное' : ''}` : `🩸 ${att.name}: вампиризм копится (${A.m.lifesteal}% от ${d} = ${(att.lsAcc).toFixed(2)})`);
    }
    return { hit: true, dmg: d, crit };
  }

  const firstAlive = state => state.enemies.find(e => e.hp > 0 && !e.fled) || null;
  const alive = state => state.enemies.filter(e => e.hp > 0 && !e.fled);

  // ---------- применение спецификаций (навыки, предметы, изумруды) ----------
  // Типы: damage, heal, restore, effect, cleanse. power — ступень силы навыка.
  function applySpecs(state, actor, specs, { power = 1, name = 'эффект' } = {}) {
    const log = [], target = firstAlive(state);
    for (const sp of [].concat(specs || [])) {
      if (sp.type === 'damage') {
        if (!target) continue;
        const A = num(actor, state);
        const w = actor.gear.weapon;
        const statKey = sp.stat || (sp.weapon && w ? w.stat : null);
        let statMod = statKey ? B.mod(actor.stats[statKey]) : 0;
        if (sp.school === 'magic') statMod += A.m.magicPower || 0;
        const spec = sp.weapon ? { min: (w?.min || 1), max: (w?.max || 2), statMod, school: sp.school, flat: (sp.perPower || 0) * power + (sp.base || 0) }
          : { min: (sp.base || 0) + (sp.perPower || 0) * power, max: (sp.base || 0) + (sp.perPower || 0) * power + (sp.spread ?? 2), statMod, school: sp.school || 'physical' };
        for (let h = 0; h < (sp.hits || 1) && target.hp > 0; h++) {
          const r = strike(state, actor, target, spec, log, name);
          if (r.hit) { if (sp.apply) tryApply(state, actor, target, sp.apply, log); if (sp.drain && r.dmg) { const hh = Math.max(1, Math.round(r.dmg * sp.drain)), b = actor.hp; actor.hp = Math.min(actor.max.hp, actor.hp + hh); log.push(`🩸 ${actor.name} возвращает **${actor.hp - b}** здоровья (${Math.round(sp.drain * 100)}% от ${r.dmg})`); } }
        }
      } else if (sp.type === 'heal') {
        const v = Math.max(1, Math.round((sp.base || 0) + (sp.perPower || 0) * power + (sp.stat ? Math.max(0, B.mod(actor.stats[sp.stat])) : 0)));
        const before = actor.hp; actor.hp = Math.min(actor.max.hp, actor.hp + v);
        log.push(`💚 ${actor.name} лечится на **${actor.hp - before}** (${actor.hp}/${actor.max.hp})`);
      } else if (sp.type === 'restore') {
        const parts = [];
        if (sp.hp) { const b = actor.hp; actor.hp = Math.min(actor.max.hp, actor.hp + sp.hp); parts.push(`${actor.hp - b} здоровья`); }
        if (sp.mana) { const b = actor.mana; actor.mana = Math.min(actor.max.mana, actor.mana + sp.mana); parts.push(`${actor.mana - b} маны`); }
        if (sp.stamina) { const b = actor.sta; actor.sta = Math.min(actor.max.stamina, actor.sta + sp.stamina); parts.push(`${actor.sta - b} выносливости`); }
        log.push(`💠 ${actor.name} восстанавливает ${parts.join(', ')}`);
      } else if (sp.type === 'effect') {
        const to = sp.target === 'enemy' ? target : actor;
        if (to) tryApply(state, actor, to, { effect: sp.effect, chance: sp.chance ?? 100, turns: sp.turns, power: sp.power || 1 }, log);
      } else if (sp.type === 'cleanse') {
        const list = actor.effects.filter(e => eff(e.id)?.kind === 'debuff' && (sp.effects === 'all' || [].concat(sp.effects || []).includes(e.id)));
        actor.effects = actor.effects.filter(e => !list.includes(e));
        log.push(list.length ? `✨ ${actor.name} избавляется от: ${list.map(e => eff(e.id)?.name).join(', ')}` : `✨ ${actor.name}: снимать нечего`);
      }
    }
    return log;
  }

  // ---------- победа / поражение ----------
  function checkEnd(state) {
    if (state.player.hp <= 0) { state.over = 'lose'; state.log.push(`☠️ **${state.player.name} падает без сил…**`); return true; }
    for (const e of state.enemies) if (e.hp <= 0 && !e.dead) { e.dead = true; state.log.push(`✅ ${e.icon} ${e.name} повержен`); }
    if (!alive(state).length) { state.over = 'win'; return true; }
    return false;
  }

  function rollRewards(state) {
    const R = rules(), p = state.player, m = effMods(p), cha = B.mod(p.stats.cha);
    const lootMul = Math.min(R.loot?.cap ?? 2, 1 + ((R.loot?.perCha ?? 3) * cha + (m.loot || 0)) / 100);
    let xp = 0, gold = 0; const items = {};
    for (const e of state.enemies) {
      const fled = e.fled, d = e.def;
      xp += Math.round((d.xp || 0) * (fled ? 0.5 : 1));
      if (fled) continue;
      gold += rnd(...(d.gold || [0, 0]));
      for (const l of d.loot || []) if (chance(Math.min(100, l.chance * lootMul))) items[l.item] = (items[l.item] || 0) + rnd(l.min || 1, l.max || 1);
    }
    xp = Math.round(xp * (1 + (m.xpBonus || 0) / 100)); gold = Math.round(gold * (1 + (m.goldBonus || 0) / 100));
    return { xp, gold, items };
  }

  // ---------- ход врагов ----------
  function enemyAct(state, e, log) {
    const d = e.def, atk = pick((d.attacks || []).flatMap(a => Array(Math.max(1, Math.round((a.weight || 1) / 5))).fill(a)));
    if (!atk) return;
    const p = state.player, A = num(e, state);
    const statMod = atk.school === 'magic' ? B.mod(e.stats[atk.stat || 'int']) : B.mod(e.stats[atk.stat || 'str']);
    const r = strike(state, e, p, { min: atk.min, max: atk.max, statMod, school: atk.school || 'physical' }, log, `${atk.name} (${atk.text || 'атакует'})`);
    if (r.hit && atk.apply) tryApply(state, e, p, atk.apply, log);
  }
  function enemyPhase(state) {
    for (const e of alive(state)) {
      const log = state.log, skip = hasSkip(e); // оглушение проверяем до списания длительности
      tickEffects(state, e, log);
      if (e.hp <= 0) { checkEnd(state); if (state.over) return; continue; }
      const m = state.morale; // боевой дух: слабый духом враг бежит при низком здоровье
      if (!e.boss && e.hp < e.max.hp * (rules().morale?.hpFrac ?? 0.25) && chance(Math.max(0, (rules().morale?.base ?? 10) - e.stats.cha) * (rules().morale?.perChaMissing ?? 3))) {
        e.fled = true; log.push(`🏃 ${e.icon} ${e.name} в панике убегает!`); if (!alive(state).length) { state.over = 'win'; return; } continue;
      }
      if (skip) { log.push(`💫 ${e.icon} ${e.name} пропускает ход`); continue; }
      enemyAct(state, e, log);
      if (state.player.hp <= 0) { checkEnd(state); return; }
      if (chance(num(e, state).n.extraTurn)) { log.push(`⚡ ${e.icon} ${e.name} действует ещё раз!`); enemyAct(state, e, log); if (state.player.hp <= 0) { checkEnd(state); return; } }
    }
    state.round++;
  }

  // Начало хода игрока: эффекты, лечение в бою (только здесь и только в бою), пропуск хода при оглушении
  function beginPlayerTurn(state) {
    for (let guard = 0; guard < 20 && !state.over; guard++) {
      const p = state.player, log = state.log, skip = hasSkip(p);
      tickEffects(state, p, log);
      const cr = effMods(p).combatRegen;
      if (cr && p.hp > 0) { const v = cr * (rules().combatRegenHp ?? 2), b = p.hp; p.hp = Math.min(p.max.hp, p.hp + v); if (p.hp > b) log.push(`💚 Регенерация: ${p.name} +${p.hp - b} здоровья`); }
      if (checkEnd(state)) return;
      state.extraUsed = false;
      if (!skip) return;
      log.push(`💫 ${p.name} оглушён и пропускает ход`);
      enemyPhase(state); if (state.over) return;
    }
  }

  // Завершение действия игрока: победа, второй ход, ход врагов
  function afterPlayerAction(state) {
    if (checkEnd(state)) return;
    const n = num(state.player, state).n;
    if (!state.extraUsed && chance(n.extraTurn)) { state.extraUsed = true; state.log.push(`⚡ **Второй ход!** ${state.player.name} успевает действовать снова`); return; }
    enemyPhase(state);
    if (!state.over) beginPlayerTurn(state);
  }

  // ---------- публичный интерфейс ----------
  function start(view, enc) {
    const player = playerFighter(view);
    const state = { player, enemies: (enc.enemies || []).map(monsterFighter), dark: !!enc.dark, noFlee: !!enc.noFlee, round: 1, log: [], over: null, fleeFails: 0, extraUsed: false, kills: 0 };
    const names = state.enemies.map(e => `${e.icon} ${e.name}`).join(', ');
    state.log.push(`⚔️ Бой: ${names}`);
    const pi = num(player, state).n.initiative + rnd(1, 20), ei = Math.max(...state.enemies.map(e => num(e, state).n.initiative + rnd(1, 20)));
    if (ei > pi) { state.log.push('⚠️ Враги успевают первыми!'); enemyPhase(state); if (state.over) return state; }
    beginPlayerTurn(state);
    return state;
  }

  function attack(state) {
    const p = state.player, w = p.gear.weapon || { min: 1, max: 2, stat: 'str', name: 'Кулаки' };
    const t = firstAlive(state); if (!t) return { ok: false, error: 'Нет цели' };
    const m = effMods(p);
    strike(state, p, t, { min: w.min, max: w.max, statMod: B.mod(p.stats[w.stat || 'str']), school: 'physical' }, state.log, `удар (${w.name})`);
    afterPlayerAction(state);
    return { ok: true };
  }

  // Активные навыки персонажа: [{ skill, costs:[{resource,amount}], spec, ok, why }]
  function skillCostCheck(state, view, skill) {
    const p = state.player, costs = B.costList(skill);
    for (const c of costs) {
      const have = c.resource === 'hp' ? p.hp - 1 : c.resource === 'mana' ? p.mana : p.sta; // здоровьем нельзя убить себя
      if (have < c.amount) return { ok: false, why: `не хватает ${B.RES_LABEL[c.resource]} (нужно ${c.amount}, есть ${Math.max(0, have)})`, costs };
    }
    if (skill.choose?.tag && !choices(view, skill).length) return { ok: false, why: `нужен предмет: ${skill.choose.label || skill.choose.tag}`, costs };
    return { ok: true, costs };
  }
  const choices = (view, skill) => (view.inventory || []).filter(x => x.id && (store.item(x.id)?.tags || []).includes(skill.choose?.tag));
  const activeSkills = view => S.owned(store, view).filter(s => s.kind === 'active');
  const specOf = skill => skill.combat ?? B.MECHANICS[skill.mechanic]?.active ?? [];

  async function useSkill(state, view, skillId, choiceItemId, runExec) {
    const sk = activeSkills(view).find(s => s.id === skillId); if (!sk) return { ok: false, error: 'Навык недоступен' };
    const chk = skillCostCheck(state, view, sk); if (!chk.ok) return { ok: false, error: chk.why };
    let specs = specOf(sk), item = null;
    if (sk.choose?.tag) {
      item = choices(view, sk).find(x => x.id === choiceItemId); if (!item) return { ok: false, error: 'Выберите предмет' };
      specs = store.item(item.id)?.chaos || [];
    }
    const p = state.player;
    for (const c of chk.costs) { if (c.resource === 'hp') p.hp -= c.amount; else if (c.resource === 'mana') p.mana -= c.amount; else p.sta -= c.amount; }
    state.log.push(`✨ **${sk.name}**${item ? ` · ${store.item(item.id).name}` : ''}${chk.costs.length ? ` (−${chk.costs.map(c => `${c.amount} ${B.RES_LABEL[c.resource]}`).join(', ')})` : ''}`);
    if (runExec && sk.exec) { try { const r = await runExec(sk); if (r?.ok && r.text) state.log.push(`💬 ${r.text}`); } catch { /* текст — только для красоты */ } }
    state.log.push(...applySpecs(state, p, specs, { power: sk.power || 1, name: sk.name }));
    afterPlayerAction(state);
    return { ok: true };
  }

  const usableItems = view => (view.inventory || []).filter(x => x.id && store.item(x.id)?.type === 'consumable' && store.item(x.id).use?.length && (x.qty || 1) > 0);
  function useItem(state, view, itemId) {
    const it = store.item(itemId); if (!it || it.type !== 'consumable') return { ok: false, error: 'Этот предмет нельзя использовать' };
    if (!inv.take(view, itemId, 1)) return { ok: false, error: 'Предмета нет в инвентаре' };
    state.log.push(`🎒 ${state.player.name} использует **${it.name}**`);
    state.log.push(...applySpecs(state, state.player, it.use, { name: it.name }));
    afterPlayerAction(state);
    return { ok: true };
  }

  const fleeChance = state => Math.min(rules().flee?.max ?? 95, (rules().flee?.start ?? 20) + state.fleeFails * (rules().flee?.step ?? 15));
  function flee(state) {
    if (state.noFlee) return { ok: false, error: 'Отсюда не сбежать!' };
    const c = fleeChance(state);
    if (chance(c)) { state.over = 'fled'; state.log.push(`🏃 Побег удался (шанс был ${c}%)`); return { ok: true, fled: true }; }
    state.fleeFails++; state.log.push(`🏃 Побег не удался (шанс был ${c}%) — теперь ${fleeChance(state)}%`);
    afterPlayerAction(state);
    return { ok: true, fled: false };
  }

  return { start, attack, useSkill, useItem, flee, activeSkills, skillCostCheck, usableItems, choices, rollRewards, fleeChance, effText, effMods, num, specOf, applySpecs, alive, firstAlive, monsterFighter, playerFighter };
}
module.exports = createCombat;
