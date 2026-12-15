'use strict';
// Города: рынок (покупка/продажа), трактир (отдых), дороги между городами (с нападениями).
// Всё из data/world.json и data/items.json. Антиарбитраж: продажа ≤ sell × sellCap (1.6) = 64% базовой цены, покупка ≥ 90%.
const inv = require('./inventory');
const S = require('./stats');

function createTown({ store, db, config, hooks, logger, rng = Math.random }) {
  const log = logger.scope('town');
  const col = () => config.charCollection;
  const key = uid => `char:${uid}`;
  const R = () => ({ innBase: 10, innPerLevel: 3, sellCap: 1.6, ...(store.rules().town || {}) });
  const err = (msg, code) => Object.assign(new Error(msg), { code });

  const cityOf = char => store.city(char.loc || store.startCity()) || store.city(store.startCity());
  const buyPrice = (city, it) => Math.max(1, Math.ceil((it.buy || 0) * (city.priceMul || 1)));
  function sellBonus(city, it) {
    let m = 1; for (const t of it.tags || []) if (city.sellBonus?.[t] > m) m = city.sellBonus[t];
    return Math.min(R().sellCap, m * (city.sellMul || 1));
  }
  const sellPrice = (city, it) => (it.sell > 0 ? Math.max(1, Math.floor(it.sell * sellBonus(city, it))) : 0);
  const shopItems = city => (city.shop || []).map(id => store.item(id)).filter(it => it && it.buy);
  const sellable = (city, char) => (char.inventory || []).filter(x => x.id && store.item(x.id) && sellPrice(city, store.item(x.id)) > 0);
  const innCost = level => R().innBase + R().innPerLevel * (level || 1);

  async function buy(uid, char, itemId, qty) {
    const city = cityOf(char), it = store.item(itemId);
    if (!it || !city.shop?.includes(itemId) || !it.buy) throw err('Этого нет в продаже в этом городе', 'NOT_SOLD');
    qty = Math.max(1, Math.min(99, Math.trunc(qty) || 1));
    const total = buyPrice(city, it) * qty, gold = char.gold || 0;
    if (gold < total) throw err(`Не хватает золота: нужно ${total}, у вас ${gold}`, 'GOLD');
    const view = { inventory: JSON.parse(JSON.stringify(char.inventory || [])) };
    if (!inv.add(view, itemId, qty)) throw err('Инвентарь полон', 'FULL');
    const patch = { inventory: inv.compact(view.inventory), gold: gold - total };
    await db.set(col(), key(uid), patch);
    hooks.emit('town:buy', { userId: uid, city: city.id, item: itemId, qty, total });
    return { ...patch, total, qty };
  }

  async function sell(uid, char, itemId, qty) { // qty = 'all' | число
    const city = cityOf(char), it = store.item(itemId), have = inv.count(char, itemId);
    if (!it || !have) throw err('Предмета нет в инвентаре', 'NO_ITEM');
    const price = sellPrice(city, it); if (!price) throw err('Это не продаётся', 'NOT_SELLABLE');
    qty = qty === 'all' ? have : Math.max(1, Math.min(have, Math.trunc(qty) || 1));
    const view = { inventory: JSON.parse(JSON.stringify(char.inventory || [])) };
    inv.take(view, itemId, qty);
    const patch = { inventory: inv.compact(view.inventory), gold: (char.gold || 0) + price * qty };
    if (!inv.count(view, itemId)) { // продали последний экземпляр надетого предмета — снимаем
      const eq = { ...(char.equip || {}) }; let ch = false;
      for (const k of Object.keys(eq)) if (eq[k] === itemId) { delete eq[k]; ch = true; }
      if (ch) patch.equip = eq;
    }
    await db.set(col(), key(uid), patch);
    hooks.emit('town:sell', { userId: uid, city: city.id, item: itemId, qty, total: price * qty });
    return { ...patch, total: price * qty, qty, price };
  }

  async function rest(uid, char) {
    const cost = innCost(char.level), gold = char.gold || 0;
    if (gold < cost) throw err(`Не хватает золота: ночлег стоит ${cost}`, 'GOLD');
    const max = S.derive(store, char).max;
    const patch = { gold: gold - cost, res: { hp: max.hp, mana: max.mana, stamina: max.stamina, ts: Date.now() } };
    await db.set(col(), key(uid), patch);
    hooks.emit('town:rest', { userId: uid, city: cityOf(char).id });
    return { ...patch, cost };
  }

  // Соседние города: [{ dest, city, cost, danger, text, route }]
  const neighbors = char => store.routesFrom(cityOf(char).id).map(r => ({ route: r, dest: r.dest, city: store.city(r.dest), cost: r.cost, danger: r.danger, text: r.text }));

  // Бросок на нападение: -> массив id монстров или null
  function rollEncounter(route) {
    if (!route.encounters?.length || rng() * 100 >= (route.danger || 0)) return null;
    return route.encounters[Math.floor(rng() * route.encounters.length)];
  }
  // Подземелье-дорога из одной комнаты для движка забегов
  function roadDungeon(route, fromId, enemies) {
    const a = store.city(fromId), b = store.city(route.dest);
    return { id: `road:${fromId}-${route.dest}`, name: `Дорога: ${a?.name} → ${b?.name}`, softDefeat: false, tutorial: false,
      rooms: [{ title: 'Нападение на дороге', text: route.text || 'На дороге вас поджидают.', enemies }] };
  }
  async function arrive(uid, char, route) {
    const gold = char.gold || 0; if (gold < route.cost) throw err(`Не хватает золота: дорога стоит ${route.cost}`, 'GOLD');
    const patch = { loc: route.dest, gold: gold - route.cost };
    if (!(char.ach || []).includes('first_travel')) patch.ach = [...(char.ach || []), 'first_travel'];
    await db.set(col(), key(uid), patch);
    hooks.emit('town:travel', { userId: uid, from: route.origin, to: route.dest });
    return patch;
  }
  return { cityOf, buyPrice, sellPrice, sellBonus, shopItems, sellable, innCost, buy, sell, rest, neighbors, rollEncounter, roadDungeon, arrive };
}
module.exports = createTown;
