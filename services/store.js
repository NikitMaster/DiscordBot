'use strict';
// Папка data/: races.json (базовые + кастомные расы сообщества) и skills.json (словарь навыков, у части есть exec).
// Файлы можно править руками и перечитывать без перезапуска (/admin skills reload, /reload).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const B = require('./balance');

const STOP = new Set(['раса', 'народ', 'существо', 'существа', 'которые', 'которая', 'который', 'люди', 'это', 'или', 'как', 'для', 'его', 'ее', 'они', 'она', 'что', 'при', 'все', 'очень', 'также', 'the', 'and', 'with']);
const tokens = s => new Set(String(s || '').toLowerCase().replace(/ё/g, 'е').split(/[^a-zа-я0-9]+/).filter(w => w.length >= 2 && !STOP.has(w)).map(w => w.slice(0, 5)));
function jaccard(a, b) { if (!a.size || !b.size) return 0; let i = 0; for (const x of a) if (b.has(x)) i++; return i / (a.size + b.size - i); }

// Запасные правила, если data/rules.json пропал или в нём не хватает полей (значения из файла поверх этих)
const DEFAULT_RULES = {"xp": {"base": 50, "maxLevel": 50, "note": "опыта до следующего уровня = base × текущий уровень"}, "hp": {"base": 25, "perCon": 3, "perLevel": 4}, "mana": {"base": 10, "perInt": 2, "perLevel": 1}, "stamina": {"base": 10, "perCon": 2, "perLevel": 1}, "hit": {"base": 75, "perDex": 3, "perLevel": 1, "min": 10, "max": 95, "darkPenalty": 15}, "evasion": {"perDex": 2}, "crit": {"base": 5, "mult": 2, "cap": 50}, "extraTurn": {"perDex": 2, "cap": 40}, "loot": {"perCha": 3, "cap": 2.0}, "flee": {"start": 20, "step": 15, "max": 95}, "magic": {"perInt": 1}, "morale": {"hpFrac": 0.25, "perChaMissing": 3, "base": 10}, "combatRegenHp": 2, "defeat": {"goldLoss": 0.1, "hpFrac": 0.3}, "run": {"ttlMin": 45}, "traits": {"every": 5}, "achievements": {"awakened": {"name": "Пробуждение", "desc": "Прошли (или пропустили) обучение в подземелье."}, "first_blood": {"name": "Первая кровь", "desc": "Победили первого врага."}, "level_5": {"name": "Пятый уровень", "desc": "Достигли 5 уровня."}}, "levelUp": {"points": 3, "statCost": 2, "statCap": 20, "upgradeCap": 2, "learnedBase": 2, "learnedEvery": 3, "note": "points — очков расы за уровень; statCost — цена +1 к характеристике; upgradeCap — на сколько ступеней выше обычного максимума можно прокачать навык; лимит выученных навыков = learnedBase + floor(уровень / learnedEvery)"}, "itemGen": {"maxValue": 30, "feeFrac": 0.5, "cooldownSec": 60, "priceMul": 3, "sellFrac": 0.4, "note": "maxValue — потолок «силы» предмета от ИИ для игрока; feeFrac — доля цены, которую игрок платит золотом за создание"}};
const EXTRA = ['mechanics', 'effects', 'items', 'monsters', 'dungeons', 'traits', 'rules', 'world', 'professions'];
const deepMerge = (a, b) => { const o = { ...a }; for (const [k, v] of Object.entries(b || {})) o[k] = v && typeof v === 'object' && !Array.isArray(v) && a && typeof a[k] === 'object' ? deepMerge(a[k], v) : v; return o; };

const seedRaces = () => ({ base: Object.fromEntries(Object.entries(B.RACE_BONUS).map(([n, stats]) => [n, { stats }])), custom: {} });
const seedSkills = () => ({
  night_eyes: { id: 'night_eyes', name: 'Ночное зрение', description: 'Видит в темноте как в сумерках.', kind: 'passive', mechanic: 'darkvision', power: 1, cost: 1, builtin: true },
  sprint: { id: 'sprint', name: 'Рывок', description: 'Стремительный бросок вперёд.', kind: 'active', mechanic: 'speed', power: 1, cost: 2, builtin: true,
    exec: "(api) => ({ text: api.character.name + ' рвётся вперёд! Бросок d20: ' + api.roll(20) })" },
});

function createStore({ dir, logger }) {
  const log = logger.scope('store');
  const F = { races: path.join(dir, 'races.json'), skills: path.join(dir, 'skills.json') };
  for (const n of EXTRA) F[n] = path.join(dir, n + '.json');
  let races = seedRaces(), skills = seedSkills();
  let extra = { mechanics: {}, effects: {}, items: {}, monsters: {}, dungeons: {}, traits: {}, rules: {}, world: { start: 'hearthvale', cities: {}, routes: [] }, professions: {} };

  // Остальные файлы data/ (механики, эффекты, предметы, монстры, подземелья, черты, правила). Записи получают id = ключ.
  function readExtra(name, file) {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!j || typeof j !== 'object' || Array.isArray(j)) throw new Error(`${name}.json: нужен объект`);
    if (name === 'rules' || name === 'world') return j;
    const out = {};
    for (const [id, v] of Object.entries(j)) { if (v && typeof v === 'object' && !Array.isArray(v)) out[id] = name === 'mechanics' ? v : { ...v, id }; else log.warn(`${name}.json: запись ${id} пропущена`); }
    return out;
  }
  function loadExtra(strict) {
    const next = { ...extra };
    for (const name of EXTRA) {
      const file = F[name];
      if (!fs.existsSync(file)) { if (name !== 'mechanics') log.warn(`нет ${path.basename(file)}: раздел пуст`); continue; }
      try { next[name] = readExtra(name, file); }
      catch (e) {
        if (strict) throw new Error(`${path.basename(file)}: ${e.message}`);
        log.error(`${path.basename(file)} повреждён: ${e.message}`);
        if (fs.existsSync(file + '.bak')) { try { next[name] = readExtra(name, file + '.bak'); log.warn(`взят ${path.basename(file)}.bak`); } catch {} }
      }
    }
    extra = next;
    B.setMechanics(extra.mechanics); // навыки проверяются по актуальному набору механик
  }
  let chain = Promise.resolve();

  function atomicWrite(file, obj) {
    fs.mkdirSync(dir, { recursive: true });
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(obj, null, 2));
    if (fs.existsSync(file)) fs.copyFileSync(file, file + '.bak');
    fs.renameSync(tmp, file);
  }
  const save = which => { chain = chain.then(() => atomicWrite(F[which], which === 'races' ? races : which === 'items' ? extra.items : skills)).catch(e => log.error(`save ${which} failed`, e)); return chain; };

  function readRaces(file) {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!j || typeof j !== 'object') throw new Error('races.json: нужен объект');
    return { base: j.base && typeof j.base === 'object' ? j.base : {}, custom: j.custom && typeof j.custom === 'object' ? j.custom : {} };
  }
  function readSkills(file) {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!j || typeof j !== 'object' || Array.isArray(j)) throw new Error('skills.json: нужен объект {id: навык}');
    const out = {}, bad = [];
    for (const [id, s] of Object.entries(j)) {
      if (!s || typeof s.name !== 'string' || !Object.hasOwn(B.MECHANICS, s.mechanic)) { bad.push(id); continue; }
      out[id] = { kind: 'passive', power: 1, description: '', ...s, id };
      out[id].cost = Number.isFinite(s.cost) ? s.cost : B.skillCost(out[id]);
    }
    if (bad.length) log.warn(`skills.json: пропущены некорректные записи: ${bad.join(', ')}`);
    return out;
  }

  // Загрузка с диска; чего нет — создаём из заготовки. Ошибка разбора при reload не ломает текущее состояние.
  function load({ strict = false } = {}) {
    let nr = races, ns = skills;
    loadExtra(strict);
    for (const which of ['races', 'skills']) {
      const file = F[which];
      if (!fs.existsSync(file)) {
        if (which === 'races') nr = seedRaces(); else ns = seedSkills();
        atomicWrite(file, which === 'races' ? nr : ns);
        log.info(`создан ${path.basename(file)}`);
        continue;
      }
      try { if (which === 'races') nr = readRaces(file); else ns = readSkills(file); }
      catch (e) {
        if (strict) throw new Error(`${path.basename(file)}: ${e.message}`);
        log.error(`${path.basename(file)} повреждён: ${e.message}`);
        if (fs.existsSync(file + '.bak')) { try { if (which === 'races') nr = readRaces(file + '.bak'); else ns = readSkills(file + '.bak'); log.warn(`взят ${path.basename(file)}.bak`); } catch {} }
      }
    }
    races = nr; skills = ns;
    return { baseRaces: Object.keys(races.base).length, customRaces: Object.keys(races.custom).length, skills: Object.keys(skills).length,
      items: Object.keys(extra.items).length, cities: Object.keys(extra.world.cities || {}).length, monsters: Object.keys(extra.monsters).length, traits: Object.keys(extra.traits).length, mechanics: Object.keys(B.MECHANICS).length };
  }
  const reload = () => load({ strict: true }); // при ошибке бросает и ничего не меняет

  const newId = p => `${p}_${crypto.randomBytes(4).toString('hex')}`;
  const api = {
    load, reload,
    getSkill: id => skills[id] || null,
    listSkills: () => Object.values(skills),
    addSkill(sk) {
      const id = newId('s');
      skills[id] = { ...sk, id, createdAt: Date.now() };
      log.info(`навык ${id} «${sk.name}» от ${sk.authorName || '?'}` + (sk.exec ? `, exec: ${sk.exec}` : ''));
      save('skills'); return skills[id];
    },
    updateSkill(id, fields) { // сохраняет id, автора и дату; без exec в fields старый код убирается
      const old = skills[id]; if (!old) return null;
      const next = { ...old, ...fields, id }; if (!('exec' in fields)) delete next.exec;
      skills[id] = next; log.info(`навык ${id} «${next.name}» обновлён` + (next.exec ? `, exec: ${next.exec}` : '')); save('skills'); return next;
    },
    removeSkill(id) { const had = delete skills[id]; save('skills'); return had; },

    baseBonus: name => races.base[name]?.stats || B.RACE_BONUS[name] || {},
    baseRace: name => races.base[name] || null,
    // --- data/: механики, эффекты, предметы, монстры, подземелья, черты, правила ---
    addItem(it) { const id = newId('i'); extra.items[id] = { ...it, id, createdAt: Date.now() }; log.info(`предмет ${id} «${it.name}» от ${it.authorName || '?'}`); save('items'); return extra.items[id]; },
    effect: id => extra.effects[id] || null,
    effects: () => extra.effects,
    item: id => extra.items[id] || null,
    listItems: () => Object.values(extra.items),
    monster: id => extra.monsters[id] || null,
    dungeon: id => extra.dungeons[id] || null,
    listDungeons: () => Object.values(extra.dungeons),
    trait: id => extra.traits[id] || null,
    traitsOf: pool => Object.values(extra.traits).filter(t => !pool || t.pool === pool),
    rules: () => deepMerge(DEFAULT_RULES, extra.rules),
    // --- мир: города, дороги, профессии ---
    world: () => extra.world,
    city: id => (extra.world.cities || {})[id] ? { id, ...extra.world.cities[id] } : null,
    cities: () => Object.entries(extra.world.cities || {}).map(([id, c]) => ({ id, ...c })),
    startCity: () => extra.world.start || 'hearthvale',
    routesFrom: id => (extra.world.routes || []).filter(r => r.from === id || r.to === id).map(r => ({ ...r, dest: r.from === id ? r.to : r.from, origin: id })),
    profession: id => extra.professions[id] || null,
    professions: () => Object.values(extra.professions),
    getRace: id => races.custom[id] || null,
    listCustom: (n = 25) => Object.values(races.custom).sort((a, b) => (b.uses || 0) - (a.uses || 0) || b.createdAt - a.createdAt).slice(0, n),
    addRace(r) { const id = newId('r'); races.custom[id] = { uses: 1, ...r, id, createdAt: Date.now() }; save('races'); return races.custom[id]; },
    touchRace(id) { if (races.custom[id]) { races.custom[id].uses = (races.custom[id].uses || 0) + 1; save('races'); } },
    similarity: (text, race) => jaccard(tokens(text), tokens(`${race.name} ${race.text || ''}`)),
    findSimilar(text, min = 0.25) {
      return Object.values(races.custom).map(r => ({ race: r, score: api.similarity(text, r) })).filter(x => x.score >= min).sort((a, b) => b.score - a.score);
    },
    flush: () => chain,
  };
  return api;
}
module.exports = createStore;
