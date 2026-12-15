'use strict';
// /town — город: рынок, трактир, дорога в соседние города (по дороге возможны нападения), вход в местные подземелья.
const { MessageFlags, SlashCommandBuilder, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder } = require('discord.js');
const B = require('../services/balance');
const S = require('../services/stats');
const A = require('./adventure');

const EPH = MessageFlags.Ephemeral;
const data = new SlashCommandBuilder().setName('town').setDescription('Город: рынок, трактир, дороги между городами');
const key = id => `char:${id}`;
const btn = (id, label, style = ButtonStyle.Secondary, disabled = false) => new ButtonBuilder().setCustomId(id).setLabel(String(label).slice(0, 80)).setStyle(style).setDisabled(disabled);
const row = (...c) => new ActionRowBuilder().addComponents(...c);
const trunc = (s, n) => (String(s).length > n ? String(s).slice(0, n - 1) + '…' : String(s));
const RI = { common: '⚪', uncommon: '🟢', rare: '🔵', epic: '🟣', legendary: '🟠' };
const TYPE = { weapon: 'оружие', armor: 'броня', consumable: 'расходник', material: 'материал', gem: 'самоцвет', tool: 'инструмент' };

function cityScreen(ctx, uid, char, note = '') {
  const T = ctx.town, city = T.cityOf(char), run = ctx.adventure.getRun(uid);
  const dg = ctx.store.listDungeons().filter(d => d.city === city.id);
  const bonus = Object.entries(city.sellBonus || {}).filter(([, m]) => m > 1).map(([t, m]) => `${t} ×${m}`).join(', ');
  const e = new EmbedBuilder().setColor(0x5865f2).setTitle(`${city.icon} ${city.name}`)
    .setDescription(`${note ? note + '\n\n' : ''}${city.desc}\n\n💰 Золото: **${char.gold || 0}** · ❤️ ${S.current(char, S.derive(ctx.store, char).max, ctx.config.regenSec * 1000).hp}/${S.derive(ctx.store, char).max.hp}${run ? '\n\n▶ У вас незавершённый забег: откройте /adventure и нажмите «Продолжить».' : ''}`)
    .addFields({ name: '🕳 Подземелья здесь', value: dg.map(d => `**${d.name}** (рекомендуется ур. ${d.minLevel})`).join('\n') || 'Нет. Отправляйтесь в другой город.' },
      { name: '🏪 Скупка по повышенной цене', value: bonus || 'Обычные цены' });
  return { content: '', embeds: [e], components: [row(btn(`town:mk:${uid}`, '🏪 Рынок', ButtonStyle.Primary), btn(`town:inn:${uid}`, `🛏 Трактир (${T.innCost(char.level)})`), btn(`town:road:${uid}`, '🗺 Дорога', ButtonStyle.Primary, !!run), btn(`town:dg:${uid}`, '🕳 Подземелья', ButtonStyle.Secondary, !!run), btn('profile:open:0:0', '👤 Профиль'))] };
}
const market = (ctx, uid, char, note = '') => ({ content: '', embeds: [new EmbedBuilder().setColor(0xfee75c).setTitle(`🏪 Рынок · ${ctx.town.cityOf(char).name}`).setDescription(`${note ? note + '\n\n' : ''}💰 Золото: **${char.gold || 0}**\nПокупать можно товары этого города, продавать можно почти всё. В городах разные цены: везите товары туда, где их ценят.`)],
  components: [row(btn(`town:bl:${uid}:0`, '🛒 Купить', ButtonStyle.Success), btn(`town:sl:${uid}:0`, '💰 Продать', ButtonStyle.Primary), btn(`town:home:${uid}`, '← Город'))] });

function itemInfo(ctx, it) { return `${RI[it.rarity] || ''} **${it.name}** · ${TYPE[it.type] || it.type}\n${it.desc || ''}\n_${ctx.itemgen.brief(it)}_`; }

async function handleComponent(i, ctx) {
  const [, act, uid, arg] = i.customId.split(':');
  if (i.user.id !== uid) return i.reply({ content: 'Это меню другого игрока. Откройте своё: /town.', flags: EPH });
  await i.deferUpdate();
  const out = p => i.editReply(p), warn = t => i.followUp({ content: t, flags: EPH });
  const col = ctx.config.charCollection, T = ctx.town, adv = ctx.adventure;
  const doc = await ctx.db.get(col, key(uid));
  if (!doc) return out({ content: 'Персонаж не найден: /character.', embeds: [], components: [] });
  let char = doc.data; const city = T.cityOf(char), reload = async () => (char = (await ctx.db.get(col, key(uid))).data);
  const run = adv.getRun(uid);
  const guard = () => (run ? 'Сначала завершите забег (/adventure → Продолжить).' : null);

  if (act === 'home') return out(cityScreen(ctx, uid, char));
  if (act === 'dg') return out(await A.menu(ctx, i.user, char));
  if (act === 'mk') return out(market(ctx, uid, char));

  // ----- покупка -----
  if (act === 'bl' || act === 'bsel' || act === 'buy') {
    if (act === 'buy') {
      const [id, q] = String(arg).split('.');
      try { const r = await T.buy(uid, char, id, Number(q)); await reload(); return out(buyDetail(ctx, uid, char, id, `✅ Куплено ×${r.qty} за ${r.total} золота.`)); }
      catch (e) { await warn(`⚠️ ${e.message}`); return out(buyDetail(ctx, uid, char, String(arg).split('.')[0])); }
    }
    if (act === 'bsel') return out(buyDetail(ctx, uid, char, i.values[0]));
    const list = T.shopItems(city), page = Math.max(0, Number(arg) || 0), pages = Math.max(1, Math.ceil(list.length / 24)), pg = Math.min(page, pages - 1), opts = list.slice(pg * 24, pg * 24 + 24);
    if (!opts.length) return warn('В этом городе пока нечего купить.');
    return out({ content: `🛒 **${city.name}** — товары. Золото: **${char.gold || 0}**. Страница ${pg + 1}/${pages}.`, embeds: [], components: [row(new StringSelectMenuBuilder().setCustomId(`town:bsel:${uid}`).setPlaceholder('Товар')
      .addOptions(opts.map(it => ({ label: `${it.name} — ${T.buyPrice(city, it)}з`.slice(0, 100), description: trunc(`${TYPE[it.type] || it.type} · ${ctx.itemgen.brief(it)}`, 100), value: it.id })))),
      row(btn(`town:bl:${uid}:${pg - 1}`, '◀', ButtonStyle.Secondary, pg <= 0), btn(`town:bl:${uid}:${pg + 1}`, '▶', ButtonStyle.Secondary, pg >= pages - 1), btn(`town:mk:${uid}`, '← Рынок'))] });
  }
  // ----- продажа -----
  if (act === 'sl' || act === 'ssel' || act === 'sell') {
    if (act === 'sell') {
      const [id, q] = String(arg).split('.');
      try { const r = await T.sell(uid, char, id, q === 'all' ? 'all' : Number(q)); await reload(); return out(sellDetail(ctx, uid, char, id, `✅ Продано ×${r.qty} за ${r.total} золота.`)); }
      catch (e) { await warn(`⚠️ ${e.message}`); return out(sellDetail(ctx, uid, char, String(arg).split('.')[0])); }
    }
    if (act === 'ssel') return out(sellDetail(ctx, uid, char, i.values[0]));
    const list = T.sellable(city, char), page = Math.max(0, Number(arg) || 0), pages = Math.max(1, Math.ceil(list.length / 24)), pg = Math.min(page, pages - 1), opts = list.slice(pg * 24, pg * 24 + 24);
    if (!opts.length) return out(market(ctx, uid, char, 'ℹ️ Вам нечего продавать.'));
    return out({ content: `💰 **${city.name}** — скупка. Золото: **${char.gold || 0}**. Страница ${pg + 1}/${pages}.`, embeds: [], components: [row(new StringSelectMenuBuilder().setCustomId(`town:ssel:${uid}`).setPlaceholder('Что продать')
      .addOptions(opts.map(x => { const it = ctx.store.item(x.id); return { label: `${it.name} ×${x.qty || 1} — ${T.sellPrice(city, it)}з/шт`.slice(0, 100), description: trunc(`${TYPE[it.type] || it.type} · ${ctx.itemgen.brief(it)}`, 100), value: it.id }; }))),
      row(btn(`town:sl:${uid}:${pg - 1}`, '◀', ButtonStyle.Secondary, pg <= 0), btn(`town:sl:${uid}:${pg + 1}`, '▶', ButtonStyle.Secondary, pg >= pages - 1), btn(`town:mk:${uid}`, '← Рынок'))] });
  }
  // ----- трактир -----
  if (act === 'inn' || act === 'rest') {
    if (act === 'rest') {
      if (guard()) return warn(guard());
      try { const r = await T.rest(uid, char); await reload(); return out(cityScreen(ctx, uid, char, `🛏 Вы выспались за ${r.cost} золота: здоровье, мана и выносливость полны.`)); } catch (e) { return warn(`⚠️ ${e.message}`); }
    }
    const cost = T.innCost(char.level);
    return out({ content: '', embeds: [new EmbedBuilder().setColor(0x57f287).setTitle(`🛏 Трактир · ${city.name}`).setDescription(`Ночлег и горячий ужин восстановят здоровье, ману и выносливость.\nЦена: **${cost}** золота. У вас: ${char.gold || 0}.`)],
      components: [row(btn(`town:rest:${uid}`, `🛏 Переночевать (${cost})`, ButtonStyle.Success, (char.gold || 0) < cost || !!run), btn(`town:home:${uid}`, '← Город'))] });
  }
  // ----- дорога -----
  if (act === 'road' || act === 'rsel' || act === 'go') {
    const ns = T.neighbors(char);
    if (act === 'road') return out({ content: '', embeds: [new EmbedBuilder().setColor(0x5865f2).setTitle(`🗺 Дороги из ${city.name}`).setDescription(`💰 Золото: **${char.gold || 0}**\n\n` + ns.map(n => `${n.city.icon} **${n.city.name}** · ${n.cost} золота · опасность ${n.danger}% · ур. ~${n.city.level}\n_${n.text || ''}_`).join('\n\n'))],
      components: [row(new StringSelectMenuBuilder().setCustomId(`town:rsel:${uid}`).setPlaceholder('Куда отправиться').addOptions(ns.map(n => ({ label: `${n.city.name} — ${n.cost}з`.slice(0, 100), description: trunc(`опасность ${n.danger}% · ур. ~${n.city.level}`, 100), value: n.dest, emoji: n.city.icon })))), row(btn(`town:home:${uid}`, '← Город'))] });
    if (act === 'rsel') {
      const n = ns.find(x => x.dest === i.values[0]); if (!n) return warn('Дорога не найдена.');
      return out({ content: '', embeds: [new EmbedBuilder().setColor(0xfee75c).setTitle(`${n.city.icon} Путь в ${n.city.name}`).setDescription(`${n.text || ''}\n\nСтоимость: **${n.cost}** золота (списывается по прибытии).\nШанс нападения: **${n.danger}%**. Сбежать можно, тогда вы останетесь на месте и ничего не заплатите.\nРекомендуемый уровень города: ${n.city.level}. Ваш: ${char.level || 1}.`)],
        components: [row(btn(`town:go:${uid}:${n.dest}`, `✅ Отправиться (${n.cost})`, ButtonStyle.Success, (char.gold || 0) < n.cost), btn(`town:road:${uid}`, '← Назад'))] });
    }
    if (guard()) return warn(guard());
    const n = ns.find(x => x.dest === arg); if (!n) return warn('Дорога не найдена.');
    if ((char.gold || 0) < n.cost) return warn(`⚠️ Не хватает золота: нужно ${n.cost}.`);
    const enemies = T.rollEncounter(n.route);
    if (!enemies) { try { await T.arrive(uid, char, { ...n.route, dest: n.dest, origin: city.id, cost: n.cost }); await reload(); return out(cityScreen(ctx, uid, char, `🚶 Вы благополучно добрались (−${n.cost} золота). Добро пожаловать в **${n.city.name}**!`)); } catch (e) { return warn(`⚠️ ${e.message}`); } }
    try {
      const r = adv.startRun(uid, char, T.roadDungeon(n.route, city.id, enemies), { travel: { dest: n.dest, cost: n.cost, from: city.id } });
      adv.enterRoom(r, 0); r.menu = null; return out(A.fightPayload(ctx, r));
    } catch (e) { return warn(`⚠️ ${e.message}`); }
  }
}

function buyDetail(ctx, uid, char, id, note = '') {
  const T = ctx.town, city = T.cityOf(char), it = ctx.store.item(id), price = T.buyPrice(city, it), gold = char.gold || 0, have = (char.inventory || []).filter(x => x.id === id).reduce((a, x) => a + (x.qty || 1), 0);
  return { content: '', embeds: [new EmbedBuilder().setColor(0x57f287).setTitle('🛒 Покупка').setDescription(`${note ? note + '\n\n' : ''}${itemInfo(ctx, it)}\n\nЦена: **${price}** золота за штуку · у вас: ${have} шт. · золото: ${gold}`)],
    components: [row(...[1, 5, 10].map(q => btn(`town:buy:${uid}:${id}.${q}`, `Купить ×${q} (${price * q})`, ButtonStyle.Success, gold < price * q)), btn(`town:bl:${uid}:0`, '← К списку'))] };
}
function sellDetail(ctx, uid, char, id, note = '') {
  const T = ctx.town, city = T.cityOf(char), it = ctx.store.item(id), price = it ? T.sellPrice(city, it) : 0, have = (char.inventory || []).filter(x => x.id === id).reduce((a, x) => a + (x.qty || 1), 0);
  if (!it || !have) return market(ctx, uid, char, note || 'Предмета больше нет.');
  const bonus = T.sellBonus(city, it) > 1 ? ` (в этом городе скупают дороже: ×${T.sellBonus(city, it)})` : '';
  const eq = Object.values(char.equip || {}).includes(id) ? '\n⚠️ Предмет надет: при продаже последней копии он будет снят.' : '';
  return { content: '', embeds: [new EmbedBuilder().setColor(0xfee75c).setTitle('💰 Продажа').setDescription(`${note ? note + '\n\n' : ''}${itemInfo(ctx, it)}\n\nЦена: **${price}** золота за штуку${bonus} · у вас: ${have} шт.${eq}`)],
    components: [row(btn(`town:sell:${uid}:${id}.1`, `Продать ×1 (${price})`, ButtonStyle.Primary), btn(`town:sell:${uid}:${id}.5`, `×5 (${price * 5})`, ButtonStyle.Primary, have < 5), btn(`town:sell:${uid}:${id}.all`, `Всё ×${have} (${price * have})`, ButtonStyle.Danger), btn(`town:sl:${uid}:0`, '← К списку'))] };
}

async function execute(i, ctx) {
  const doc = await ctx.db.get(ctx.config.charCollection, key(i.user.id));
  if (!doc) return i.reply({ content: 'У вас нет персонажа: /character.', flags: EPH });
  return i.reply({ ...cityScreen(ctx, i.user.id, doc.data), flags: EPH });
}
module.exports = { data, execute, handleComponent, cityScreen };
