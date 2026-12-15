'use strict';
// Правила баланса. Главная защита: что бы ни ответил ИИ, в игру попадает только то, что прошло через эти функции.
// Пределы настраиваются через .env (setLimits вызывается при старте и /reload); значения по умолчанию здесь — консервативные.
const STATS = ['str', 'dex', 'con', 'int', 'wis', 'cha'];
const STAT_LABEL = { str: 'Сила', dex: 'Ловкость', con: 'Телосложение', int: 'Интеллект', wis: 'Мудрость', cha: 'Харизма' };
const LIM = { budget: 6, maxSlots: 4, statMin: -2, statMax: 2, refund: 2, textMax: 300, hpCostFrom: 5, nullFillRarity: 'rare', maxCodeSkills: 2, cooldownSec: 30 };
function setLimits(o = {}) { for (const k of Object.keys(LIM)) if (o[k] !== undefined && o[k] !== null && o[k] !== '') LIM[k] = typeof LIM[k] === 'number' ? Number(o[k]) : String(o[k]); }

const MECHANICS = {      // ЗАПАСНОЙ набор; основной читается из data/mechanics.json (store.js вызывает setMechanics)
  flavor:        { cost: 0, max: 1, label: 'Сюжетная особенность', res: 'stamina' },
  darkvision:    { cost: 1, max: 1, label: 'Тёмное зрение', res: 'stamina' },
  speed:         { cost: 1, max: 2, label: 'Скорость', res: 'stamina' },
  natural_armor: { cost: 2, max: 2, label: 'Природная броня', res: 'stamina' },
  resist:        { cost: 2, max: 1, label: 'Сопротивление урону', res: 'mana' },
  skill_bonus:   { cost: 2, max: 2, label: 'Бонус к проверкам', res: 'stamina' },
  minor_magic:   { cost: 2, max: 2, label: 'Малая магия', res: 'mana' },
  regen:         { cost: 3, max: 1, label: 'Регенерация', res: 'stamina' },
  flight:        { cost: 4, max: 1, label: 'Полёт', res: 'mana' },
};
// Заменяет набор механик (из data/mechanics.json). Ссылка на объект MECHANICS остаётся прежней.
function setMechanics(obj) {
  const next = {};
  for (const [id, m] of Object.entries(obj || {})) {
    if (!m || typeof m !== 'object' || !Number.isFinite(m.cost) || !Number.isFinite(m.max)) continue;
    next[id] = { passive: {}, active: [], desc: '', res: 'stamina', label: id, ...m, max: Math.max(1, Math.trunc(m.max)) };
  }
  if (!Object.keys(next).length) return false;
  for (const k of Object.keys(MECHANICS)) delete MECHANICS[k];
  Object.assign(MECHANICS, next);
  return true;
}
const RARITIES = ['common', 'uncommon', 'rare', 'epic', 'legendary'];
const RARITY_LABEL = { common: 'обычный', uncommon: 'необычный', rare: 'редкий', epic: 'эпический', legendary: 'легендарный' };
const MOD_LABEL = { accuracy: 'Меткость', evasion: 'Уклонение', armor: 'Броня', resist: 'Снижение урона, %', crit: 'Шанс крита, %', extraTurn: 'Шанс второго хода, %',
  initiative: 'Инициатива', dmgMul: 'Множитель урона', dmgFlat: 'Урон', lifesteal: 'Вампиризм, %', combatRegen: 'Лечение в бою (каждый ход)', loot: 'Шанс добычи, %',
  darkvision: 'Тёмное зрение', magicPower: 'Сила магии', maxHp: 'Здоровье', maxMana: 'Мана', maxStamina: 'Выносливость', xpBonus: 'Опыт, %', goldBonus: 'Золото, %' };
const RES_LABEL = { hp: 'здоровья', mana: 'маны', stamina: 'выносливости' };
const RACE_BONUS = {     // стандартные расы
  'Человек': { str: 1, dex: 1, con: 1, int: 1, wis: 1, cha: 1 }, 'Эльф': { dex: 2 }, 'Дварф': { con: 2 },
  'Полурослик': { dex: 2 }, 'Гном': { int: 2 }, 'Полуэльф': { cha: 2 }, 'Полуорк': { str: 2, con: 1 },
  'Тифлинг': { cha: 2, int: 1 }, 'Драконорождённый': { str: 2, cha: 1 },
};

// Текст игрока/ИИ: без ссылок, пингов, разметки и управляющих символов.
function clean(s, n) {
  return String(s ?? '').replace(/https?:\/\/\S+/gi, '').replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/[@`*_~|<>#\\]/g, '').replace(/\s+/g, ' ').trim().slice(0, n);
}
const clampInt = (v, lo, hi) => { const n = Math.trunc(Number(v)); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : 0; };

function statCost(stats) {
  let pos = 0, neg = 0;
  for (const k of STATS) { const v = stats[k] || 0; if (v > 0) pos += v; else neg += -v; }
  return pos - Math.min(LIM.refund, neg); // штрафы возвращают ограниченное число очков
}
const skillCost = s => (MECHANICS[s.mechanic].cost * s.power) + (s.kind === 'active' && s.mechanic !== 'flavor' ? 1 : 0);

// Редкость: из поля rarity (если админ задал) или по цене
function rarityOf(skill) {
  if (RARITIES.includes(skill.rarity)) return skill.rarity;
  const c = skill.cost ?? 0;
  return c <= 1 ? 'common' : c === 2 ? 'uncommon' : c <= 4 ? 'rare' : 'epic';
}
const rarityRank = r => Math.max(0, RARITIES.indexOf(r));

// Цена применения активного навыка: мана или выносливость по механике; сильные навыки (цена >= hpCostFrom) бьют по здоровью.
// skill.costs = {hp, mana, stamina} (если задано в data/skills.json) полностью заменяет формулу.
function costList(skill) {
  if (skill.kind !== 'active') return [];
  if (skill.costs && typeof skill.costs === 'object') return ['hp', 'mana', 'stamina'].filter(r => skill.costs[r] > 0).map(r => ({ resource: r, amount: Math.trunc(skill.costs[r]) }));
  if (skill.cost >= LIM.hpCostFrom) return [{ resource: 'hp', amount: Math.max(1, skill.cost - 2) }];
  return [{ resource: MECHANICS[skill.mechanic]?.res || 'stamina', amount: 1 + skill.cost }];
}
function resourceCost(skill) { return costList(skill)[0] || null; }

// exec: стрелочная функция (api) => ({ text }). Фильтр запрещает доступ к системе; плюс код идёт в песочницу.
const EXEC_BAN = /\b(require|import|export|process|global|globalThis|child_process|eval|Function|constructor|prototype|__proto__|fetch|XMLHttpRequest|WebSocket|Buffer|setTimeout|setInterval|setImmediate|queueMicrotask|Reflect|Proxy|Atomics|SharedArrayBuffer|WebAssembly|Symbol|this|while|for|async|await|yield|class|new|delete|with)\b|\[\s*['"`]|\\[xu0-7]|`|\.env|token|secret|password/i;
function vetExec(code) {
  const c = String(code ?? '').trim();
  if (!c) return { ok: false, reason: 'пусто' };
  if (c.length > 600) return { ok: false, reason: 'длиннее 600 символов' };
  if (!/^\(?\s*api\s*\)?\s*=>/.test(c)) return { ok: false, reason: 'нужна стрелочная функция (api) => ...' };
  const m = c.match(EXEC_BAN);
  if (m) return { ok: false, reason: `запрещено: ${m[0]}` };
  return { ok: true };
}

function sanitizeSkill(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const name = clean(raw.name, 40);
  if (!name) return null;
  const mechanic = Object.hasOwn(MECHANICS, raw.mechanic) ? raw.mechanic : 'flavor';
  const kind = raw.kind === 'active' ? 'active' : 'passive';
  const power = clampInt(raw.power || 1, 1, MECHANICS[mechanic].max) || 1;
  const s = { name, description: clean(raw.description, 160), kind, mechanic, power };
  if (mechanic === 'stat_boost') s.stat = STATS.includes(raw.stat) ? raw.stat : 'str';
  s.cost = skillCost(s);
  if (kind === 'active' && raw.needs_code === true) s.needsCode = true;
  if (raw.exec) { const v = vetExec(raw.exec); if (v.ok) s.exec = String(raw.exec).trim(); else s.execRejected = v.reason; }
  return s;
}

// -> { stats, slots: [skill|null], notes, cost, budget, nulled: [имена] }
function sanitizeProposal(raw, { budget = LIM.budget, maxSlots = LIM.maxSlots } = {}) {
  const notes = [], nulled = [];
  const stats = {};
  for (const k of STATS) { const v = clampInt(raw?.stats?.[k], LIM.statMin, LIM.statMax); if (v) stats[k] = v; }
  while (statCost(stats) > budget) { // бонусы характеристик сами не должны превышать бюджет
    const top = Object.keys(stats).sort((a, b) => stats[b] - stats[a])[0];
    stats[top]--; if (!stats[top]) delete stats[top];
    if (!notes.length) notes.push('Бонусы характеристик урезаны до бюджета');
  }
  const slots = (Array.isArray(raw?.skills) ? raw.skills : []).slice(0, maxSlots).map(sanitizeSkill).filter(Boolean);
  for (const sk of slots) if (sk.execRejected) { notes.push(`Код навыка «${sk.name}» отклонён (${sk.execRejected}), навык создан без кода`); delete sk.execRejected; }
  const total = () => statCost(stats) + slots.reduce((a, s) => a + (s ? s.cost : 0), 0);
  while (total() > budget) { // самое дорогое (при равенстве — последнее) становится NULL
    let idx = -1;
    slots.forEach((s, i) => { if (s && (idx < 0 || s.cost >= slots[idx].cost)) idx = i; });
    if (idx < 0) break;
    nulled.push(slots[idx].name); slots[idx] = null;
  }
  if (nulled.length) notes.push(`Слишком сильные способности отрезаны: ${nulled.join(', ')}`);
  return { stats, slots, notes, nulled, cost: total(), budget };
}

function describeStats(stats) {
  const parts = STATS.filter(k => stats[k]).map(k => `${STAT_LABEL[k]} ${stats[k] > 0 ? '+' : ''}${stats[k]}`);
  return parts.length ? parts.join(', ') : 'без бонусов';
}
const mod = v => Math.floor((v - 10) / 2);

module.exports = {
  vetExec, setLimits, setMechanics, MOD_LABEL, costList, LIM, STATS, STAT_LABEL, MECHANICS, RACE_BONUS, RARITIES, RARITY_LABEL, RES_LABEL,
  get BUDGET() { return LIM.budget; }, get MAX_SLOTS() { return LIM.maxSlots; },
  clean, statCost, skillCost, rarityOf, rarityRank, resourceCost, sanitizeSkill, sanitizeProposal, describeStats, mod,
};
