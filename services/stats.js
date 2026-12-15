'use strict';
// Итоговые характеристики, боевые показатели и ресурсы персонажа (здоровье, мана, выносливость).
// Источники бонусов: раса + пассивные навыки (механики из data/mechanics.json) + черты (data/traits.json) + снаряжение (data/items.json).
const B = require('./balance');

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const DEF = { hp: { base: 25, perCon: 3, perLevel: 4 }, mana: { base: 10, perInt: 2, perLevel: 1 }, stamina: { base: 10, perCon: 2, perLevel: 1 },
  hit: { base: 75, perDex: 3, perLevel: 1, min: 10, max: 95 }, evasion: { perDex: 2 }, crit: { base: 5, cap: 50 }, extraTurn: { perDex: 2, cap: 40 } };
const R = r => ({ ...DEF, ...(r || {}) });

function addMods(into, mods, times = 1) { for (const [k, v] of Object.entries(mods || {})) into[k] = (into[k] || 0) + v * times; }

// Слоты расы работают у стандартных рас и у принятых своих рас
const slotsOk = c => !c.race?.custom || c.race.status === 'accepted';
// Все навыки персонажа: слоты расы + выученные за очки (c.learned). power = базовая ступень + прокачка (c.up[id])
function owned(store, c) {
  const out = [], seen = new Set(), ids = [...(slotsOk(c) ? c.race?.slots || [] : []), ...(c.learned || [])];
  for (const id of ids) {
    if (!id || seen.has(id)) continue; seen.add(id);
    const sk = store.getSkill(id); if (!sk) continue;
    const up = (c.up || {})[id] || 0;
    out.push({ ...sk, power: (sk.power || 1) + up, up, learned: (c.learned || []).includes(id) });
  }
  return out;
}

// Собирает бонусы от пассивных навыков, черт и снаряжения. -> { mods, stats, sources: [{kind, name, mods, stats}] }
function collect(store, c) {
  const mods = {}, stats = {}, sources = [];
  const push = (kind, name, m, st) => { addMods(mods, m); addMods(stats, st); sources.push({ kind, name, mods: m || {}, stats: st || {} }); };
  for (const sk of owned(store, c)) {
    if (sk.kind !== 'passive') continue;
    const mech = B.MECHANICS[sk.mechanic], p = sk.power || 1, m = {}, st = {};
    addMods(m, mech?.passive, p); addMods(m, sk.mods);
    if (sk.mechanic === 'stat_boost' && B.STATS.includes(sk.stat)) st[sk.stat] = p;
    push('skill', sk.name, m, st);
  }
  for (const id of c.traits || []) { const t = store.trait(id); if (t) push('trait', t.name, t.mods, t.stats); }
  for (const slot of ['weapon', 'armor']) {
    const it = c.equip?.[slot] ? store.item(c.equip[slot]) : null;
    if (it?.mods) push('gear', it.name, it.mods);
  }
  return { mods, stats, sources };
}

function finalStats(store, c) {
  const base = { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10, ...(c.stats || {}) };
  const bonus = c.race?.custom ? (c.race.status === 'accepted' ? c.race.stats || {} : {}) : store.baseBonus(c.race?.name);
  const col = collect(store, c);
  const final = {};
  for (const k of B.STATS) final[k] = base[k] + (bonus[k] || 0) + (col.stats[k] || 0);
  return { base, bonus, extra: col.stats, final, mods: col.mods, sources: col.sources };
}

// Максимумы ресурсов. mods — бонусы maxHp/maxMana/maxStamina.
function maxes(f, level = 1, mods = {}, rules = DEF) {
  const r = R(rules), L = Math.max(1, level) - 1;
  return {
    hp: Math.max(1, r.hp.base + r.hp.perCon * B.mod(f.con) + r.hp.perLevel * L + (mods.maxHp || 0)),
    mana: Math.max(0, r.mana.base + r.mana.perInt * B.mod(f.int) + r.mana.perLevel * L + (mods.maxMana || 0)),
    stamina: Math.max(1, r.stamina.base + r.stamina.perCon * B.mod(f.con) + r.stamina.perLevel * L + (mods.maxStamina || 0)),
  };
}

// Боевые показатели от характеристик и суммарных бонусов m (навыки + черты + снаряжение + временные эффекты).
function numbers(final, level, m = {}, rules = DEF, gearArmor = 0) {
  const r = R(rules), d = k => B.mod(final[k]);
  return {
    accuracy: r.hit.base + r.hit.perDex * d('dex') + r.hit.perLevel * (Math.max(1, level) - 1) + (m.accuracy || 0),
    evasion: r.evasion.perDex * d('dex') + (m.evasion || 0),
    crit: clamp(r.crit.base + d('dex') + d('wis') + (m.crit || 0), 0, r.crit.cap),
    extraTurn: clamp(r.extraTurn.perDex * Math.max(0, d('dex')) + (m.extraTurn || 0), 0, r.extraTurn.cap),
    armor: Math.max(0, (m.armor || 0) + gearArmor + Math.floor(d('con') / 2)),
    resist: clamp(m.resist || 0, 0, 60),
    initiative: d('dex') + (m.initiative || 0),
    effectResist: clamp(4 * d('wis'), 0, 40),
  };
}

// Оружие и броня из снаряжения
function gear(store, c) {
  const w = c.equip?.weapon ? store.item(c.equip.weapon) : null, a = c.equip?.armor ? store.item(c.equip.armor) : null;
  return { weapon: w?.weapon ? { id: w.id, name: w.name, ...w.weapon } : { id: null, name: 'Кулаки', min: 1, max: 2, stat: 'str' }, armorDef: a?.armor?.def || 0, armorName: a?.name || null };
}

// Полный расчёт персонажа для профиля и боя
function derive(store, c) {
  const fs = finalStats(store, c), level = c.level || 1, rules = store.rules(), g = gear(store, c);
  return { ...fs, level, max: maxes(fs.final, level, fs.mods, rules), gear: g, num: numbers(fs.final, level, fs.mods, rules, g.armorDef) };
}

// Ленивая регенерация (медленная естественная, вне боя): мана и выносливость +1 за regenMs, здоровье +1 за 3 периода
function current(char, max, regenMs, now = Date.now()) {
  const r = char.res || {};
  const ts = r.ts || now;
  const ticks = Math.max(0, Math.floor((now - ts) / regenMs));
  const out = {};
  for (const k of ['hp', 'mana', 'stamina']) out[k] = Math.min(max[k], (r[k] ?? max[k]) + (k === 'hp' ? Math.floor(ticks / 3) : ticks));
  out.ts = ticks > 0 ? ts + ticks * regenMs : ts;
  return out;
}

// Что даёт каждая характеристика при текущем значении (для профиля и меню очков). mod — модификатор (знач.−10)/2.
const sg = n => (n > 0 ? '+' : '') + n;
function statEffects(final, rules = DEF) {
  const r = R(rules), d = k => B.mod(final[k]), out = {};
  out.str = `урон оружием «Сила» ${sg(d('str'))}`;
  out.dex = `меткость ${sg(r.hit.perDex * d('dex'))} · уклонение ${sg(r.evasion.perDex * d('dex'))} · инициатива ${sg(d('dex'))} · 2-й ход ${sg(r.extraTurn.perDex * Math.max(0, d('dex')))}% · крит ${sg(d('dex'))}% · урон оружием «Ловкость» ${sg(d('dex'))}`;
  out.con = `здоровье ${sg(r.hp.perCon * d('con'))} · выносливость ${sg(r.stamina.perCon * d('con'))} · броня ${sg(Math.max(0, Math.floor(d('con') / 2)))}`;
  out.int = `мана ${sg(r.mana.perInt * d('int'))} · урон магии ${sg(d('int'))}`;
  out.wis = `крит ${sg(d('wis'))}% · сопротивление эффектам ${clamp(4 * d('wis'), 0, 40)}%`;
  out.cha = `шанс добычи ${sg(3 * d('cha'))}% · (скоро: торговля и переговоры)`;
  return out;
}
const xpNeed = (level, rules) => ((rules?.xp?.base) || 50) * Math.max(1, level);
module.exports = { statEffects, slotsOk, owned, finalStats, collect, maxes, numbers, gear, derive, current, xpNeed, clamp, addMods };
