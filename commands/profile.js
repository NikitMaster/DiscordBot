'use strict';
const { MessageFlags } = require('discord.js');
const {
  SlashCommandBuilder, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder, TextInputStyle, StringSelectMenuBuilder,
} = require('discord.js');
const B = require('../services/balance');
const ui = require('../services/ui');
const S = require('../services/stats');

const data = new SlashCommandBuilder().setName('profile').setDescription('Профиль персонажа: характеристики, навыки, инвентарь')
  .addUserOption(o => o.setName('user').setDescription('Чей профиль (по умолчанию ваш)'));

const TABS = [['overview', '📜 Обзор'], ['stats', '📊 Характеристики'], ['skills', '✨ Навыки'], ['inventory', '🎒 Инвентарь'], ['traits', '🌟 Черты'], ['profession', '💼 Профессия']];
const GENDER = { male: 'Мужской', female: 'Женский', it: 'Оно', shifting: 'Изменчивый' };
const STATUS = { accepted: 'своя', proposed: '⏳ ждёт вашего решения', pending: '⏳ идёт разбор', declined: '❌ отклонена (`/skill regenerate`)', rejected: '⛔ отклонено фильтром' };
const key = id => `char:${id}`;
const sign = n => (n > 0 ? '+' : '') + n;

async function build(ctx, char, targetId, viewerId, tab, user) {
  const D = S.derive(ctx.store, char), { base, bonus, final, extra } = D;
  let profSelect = null;
  const e = new EmbedBuilder().setColor(0x57f287).setTitle(`${char.name}`).setThumbnail(char.avatar || null)
    .setFooter({ text: `Игрок: ${user?.username || targetId} · Уровень ${char.level || 1}` });

  if (tab === 'overview') {
    const max = D.max, cur = S.current(char, max, ctx.config.regenSec * 1000), R = ctx.store.rules();
    e.setDescription(char.description || '*Без описания*').addFields(
      { name: 'Пол', value: GENDER[char.gender] + (char.gender === 'shifting' && char.form ? ` (облик: ${char.form})` : ''), inline: true },
      { name: 'Раса', value: char.race?.custom ? `${char.race.name && char.race.name !== 'Своя раса' ? char.race.name : 'Своя раса'} (${STATUS[char.race.status] || char.race.status})` : char.race?.name || '—', inline: true },
      { name: 'Здоровье', value: `${cur.hp}/${max.hp}`, inline: true },
      { name: 'Мана', value: `${cur.mana}/${max.mana}`, inline: true },
      { name: 'Выносливость', value: `${cur.stamina}/${max.stamina}`, inline: true },
      { name: 'Золото', value: String(char.gold || 0), inline: true },
      { name: 'Город', value: (() => { const c = ctx.store.city(char.loc || ctx.store.startCity()); return c ? `${c.icon} ${c.name}` : '—'; })(), inline: true },
      { name: 'Опыт', value: `${char.xp || 0}/${S.xpNeed(char.level || 1, R)}${(char.sp || 0) ? ` · ⭐ очков: ${char.sp}` : ''}`, inline: true },
      { name: 'Снаряжение', value: `⚔ ${D.gear.weapon.name}\n🛡 ${D.gear.armorName || '—'}`, inline: true },
    );
    if ((char.ach || []).length) e.addFields({ name: '🏆 Достижения', value: char.ach.map(id => R.achievements?.[id]?.name || id).join(', ').slice(0, 500) });
    if (char.race?.summary) e.addFields({ name: 'О расе', value: char.race.summary.slice(0, 300) });
  } else if (tab === 'stats') {
    const rows = B.STATS.map(k => `${B.STAT_LABEL[k].padEnd(13)}${String(base[k]).padStart(3)} ${sign(bonus[k] || 0).padStart(3)} ${sign(extra[k] || 0).padStart(3)} = ${String(final[k]).padStart(2)}  (${sign(B.mod(final[k]))})`);
    e.setDescription('```\nХарактеристика  База Раса Нав. Итог (мод)\n' + rows.join('\n') + '\n```');
    const n = D.num, FX = S.statEffects(final, ctx.store.rules());
    e.addFields(...B.STATS.map(k => ({ name: `${B.STAT_LABEL[k]} ${final[k]} (мод ${sign(B.mod(final[k]))})`, value: FX[k] })));
    e.addFields({ name: 'Боевые показатели (с пассивными навыками, чертами и снаряжением)', value: `🎯 Меткость ${n.accuracy} · 💨 Уклонение ${n.evasion} · 💥 Крит ${n.crit}%\n⚡ Второй ход ${n.extraTurn}% · 🏁 Инициатива ${sign(n.initiative)} · 🛡 Броня ${n.armor} · 🔰 Снижение урона ${n.resist}%\n🧠 Сопротивление эффектам ${n.effectResist}% · ❤️ ${D.max.hp} · 💧 ${D.max.mana} · ⚡ ${D.max.stamina}${D.mods.lifesteal ? `\n🩸 Вампиризм ${D.mods.lifesteal}% урона` : ''}${D.mods.combatRegen ? ` · 💚 Лечение в бою +${D.mods.combatRegen * (ctx.store.rules().combatRegenHp ?? 2)}/ход` : ''}${D.mods.dmgFlat ? ` · 🗡 Урон +${D.mods.dmgFlat}` : ''}${D.mods.loot ? ` · 🎁 Добыча +${D.mods.loot}%` : ''}` });
    if (D.sources.length) e.addFields({ name: 'Источники бонусов', value: D.sources.map(x => `${x.kind === 'skill' ? '✨' : x.kind === 'trait' ? '🌟' : '🧰'} ${x.name}`).join(', ').slice(0, 1000) });
  } else if (tab === 'skills') {
    const lines = [];
    if (!char.race?.custom) lines.push(`Стандартная раса **${char.race?.name}**: бонусы ${B.describeStats(bonus)}.`);
    else { const res = await ctx.skills.resolveSlots(targetId, char); lines.push(res.map(r => `**${r.slot + 1}.** ` + (r.skill ? ui.skillLine(r.skill) : '⬜ NULL — слот свободен (`/skill`)')).join('\n\n') || 'Навыков расы нет.'); }
    const learned = S.owned(ctx.store, char).filter(x => x.learned);
    if (learned.length) lines.push('**📘 Выученные:**\n' + learned.map(x => ui.skillLine(x) + (x.up ? ` · ⬆+${x.up}` : '')).join('\n\n'));
    e.setDescription(lines.join('\n\n').slice(0, 3800));
    e.addFields({ name: 'Бонусы характеристик', value: B.describeStats(bonus), inline: true }, { name: '⭐ Очки расы', value: String(char.sp || 0), inline: true });
  } else if (tab === 'inventory') {
    const RI = { common: '⚪', uncommon: '🟢', rare: '🔵', epic: '🟣', legendary: '🟠' };
    const items = (char.inventory || []).map(it => { const d = it.id ? ctx.store.item(it.id) : null; return d ? `${RI[d.rarity] || ''} ${d.name}${it.qty > 1 ? ` ×${it.qty}` : ''} — _${d.type === 'weapon' ? 'оружие' : d.type === 'armor' ? 'броня' : d.type === 'consumable' ? 'расходник' : 'трофей'}, продажа ${d.sell} з._` : `• ${it.name || it.id}${it.qty > 1 ? ` ×${it.qty}` : ''}`; });
    e.setDescription((items.join('\n') || '*Пусто*').slice(0, 3800)).addFields({ name: 'Золото', value: String(char.gold || 0) });
  } else if (tab === 'traits') {
    const cfg = char.race?.custom ? null : ctx.store.baseRace(char.race?.name);
    const picked = (char.traits || []).map(id => ctx.store.trait(id)).filter(Boolean);
    e.setDescription((cfg?.traitEvery ? `Новая черта каждые ${cfg.traitEvery} уровней. Выбор: /skill → «Черты».\n\n` : 'У этой расы нет черт.\n\n') + (picked.map(ui.traitText).join('\n') || '*Черт пока нет*'));
  }

  if (tab === 'profession') {
    const PR = { minLevel: 5, changeFee: 200, ...(ctx.store.rules().professions || {}) }, cur = char.prof?.id ? ctx.store.profession(char.prof.id) : null;
    const lines = [];
    if (cur) lines.push(`${cur.icon} **${cur.name}** · уровень профессии **${char.prof.lvl || 1}**/100\n${cur.desc}\n\n_Механики профессий (крафт, добыча, таланты, квесты) приходят следующими этапами: выбор и прогресс уже сохраняются._`);
    else if ((char.level || 1) < PR.minLevel) lines.push(`🔒 Профессии открываются с **${PR.minLevel}** уровня. Ваш уровень: ${char.level || 1}.`);
    else lines.push('Выберите профессию. Каждая имеет свою прокачку 1–100, таланты и квесты.');
    lines.push('', ...ctx.store.professions().map(p => `${p.icon} **${p.name}** — ${p.desc}`));
    e.setDescription(lines.join('\n').slice(0, 4000));
    if (viewerId === targetId && (char.level || 1) >= PR.minLevel) {
      profSelect = new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(`profile:profsel:${targetId}:${viewerId}`)
        .setPlaceholder(cur ? `Сменить профессию (−${PR.changeFee} золота)` : 'Выбрать профессию').addOptions(ctx.store.professions().map(p => ({ label: p.name, description: p.desc.slice(0, 100), value: p.id, emoji: p.icon, default: p.id === char.prof?.id }))));
    }
  }

  const tabButtons = TABS.map(([id, label]) =>
    new ButtonBuilder().setCustomId(`profile:${id}:${targetId}:${viewerId}`).setLabel(label)
      .setStyle(id === tab ? ButtonStyle.Primary : ButtonStyle.Secondary).setDisabled(id === tab));
  const row1 = new ActionRowBuilder().addComponents(tabButtons.slice(0, 5));
  const row1b = [tabButtons[5]];
  const components = [row1];
  const row2 = new ActionRowBuilder().addComponents(...row1b);
  if (viewerId === targetId) row2.addComponents(
    new ButtonBuilder().setCustomId(`profile:desc:${targetId}:${viewerId}`).setLabel('✏️ Описание').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('character:menu').setLabel('⚙️ Настройки').setStyle(ButtonStyle.Secondary));
  components.push(row2);
  if (profSelect) components.push(profSelect);
  return { embeds: [e], components };
}

async function execute(i, ctx) {
  const user = i.options.getUser('user') || i.user;
  const doc = await ctx.db.get(ctx.config.charCollection, key(user.id));
  if (!doc) return i.reply({ content: user.id === i.user.id ? 'У вас нет персонажа: /character create.' : 'У этого игрока нет персонажа.', flags: MessageFlags.Ephemeral });
  return i.reply(await build(ctx, doc.data, user.id, i.user.id, 'overview', user));
}

async function handleComponent(i, ctx) {
  const [, tab, targetId, viewerId, arg] = i.customId.split(':');
  const col = ctx.config.charCollection;
  if (tab === 'open') { // кнопка панели
    const doc = await ctx.db.get(col, key(i.user.id));
    if (!doc) return i.reply({ content: 'У вас нет персонажа: /character create.', flags: MessageFlags.Ephemeral });
    return i.reply({ ...(await build(ctx, doc.data, i.user.id, i.user.id, 'overview', i.user)), flags: MessageFlags.Ephemeral });
  }
  if (i.user.id !== viewerId) return i.reply({ content: 'Эти кнопки для того, кто открыл профиль. Откройте свой: /profile.', flags: MessageFlags.Ephemeral });
  const doc = await ctx.db.get(col, key(targetId));
  if (!doc) return i.reply({ content: 'Персонаж не найден.', flags: MessageFlags.Ephemeral });
  if (tab === 'desc') {
    if (targetId !== i.user.id) return i.reply({ content: 'Описание меняет только владелец.', flags: MessageFlags.Ephemeral });
    const m = new ModalBuilder().setCustomId(`profile:desc:${targetId}`).setTitle('Описание персонажа');
    m.addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('desc').setLabel('Как вас видят NPC (до 500)')
      .setStyle(TextInputStyle.Paragraph).setMaxLength(500).setRequired(false).setValue((doc.data.description || '').slice(0, 500))));
    return i.showModal(m);
  }
  const PR = { minLevel: 5, changeFee: 200, ...(ctx.store.rules().professions || {}) };
  if (tab === 'profsel' || tab === 'profok') {
    if (targetId !== i.user.id) return i.reply({ content: 'Профессию выбирает владелец.', flags: MessageFlags.Ephemeral });
    const ch = doc.data, id = tab === 'profsel' ? i.values[0] : arg, pr = ctx.store.profession(id), fee = ch.prof?.id ? PR.changeFee : 0;
    if (!pr) return i.reply({ content: 'Профессия не найдена.', flags: MessageFlags.Ephemeral });
    if ((ch.level || 1) < PR.minLevel) return i.reply({ content: `Профессии открываются с ${PR.minLevel} уровня.`, flags: MessageFlags.Ephemeral });
    if (ch.prof?.id === id) return i.reply({ content: 'Эта профессия у вас уже выбрана.', flags: MessageFlags.Ephemeral });
    if (tab === 'profsel') {
      const ok = (ch.gold || 0) >= fee;
      return i.update({ content: '', embeds: [new EmbedBuilder().setColor(0xfee75c).setTitle(`${pr.icon} ${pr.name}`).setDescription(`${pr.desc}\n\n${fee ? `Смена профессии стоит **${fee}** золота, прогресс прежней профессии сбросится. У вас: ${ch.gold || 0}.` : 'Первый выбор бесплатный.'}`)],
        components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`profile:profok:${targetId}:${viewerId}:${id}`).setLabel('✅ Выбрать').setStyle(ButtonStyle.Success).setDisabled(!ok),
          new ButtonBuilder().setCustomId(`profile:profession:${targetId}:${viewerId}`).setLabel('← Назад').setStyle(ButtonStyle.Secondary))] });
    }
    if ((ch.gold || 0) < fee) return i.reply({ content: 'Не хватает золота.', flags: MessageFlags.Ephemeral });
    await ctx.db.set(col, key(targetId), { prof: { id, lvl: 1, xp: 0 }, gold: (ch.gold || 0) - fee });
    await ctx.hooks.emit('profession:chosen', { userId: targetId, profession: id });
    const d2 = await ctx.db.get(col, key(targetId));
    return i.update(await build(ctx, d2.data, targetId, viewerId, 'profession', i.user));
  }
  const user = await ctx.client.users.fetch(targetId).catch(() => null);
  return i.update(await build(ctx, doc.data, targetId, viewerId, tab, user));
}

async function handleModal(i, ctx) {
  const [, action, targetId] = i.customId.split(':');
  if (action !== 'desc' || targetId !== i.user.id) return i.reply({ content: 'Нельзя.', flags: MessageFlags.Ephemeral });
  const description = B.clean(i.fields.getTextInputValue('desc'), 500);
  await ctx.db.set(ctx.config.charCollection, key(targetId), { description });
  await ctx.hooks.emit('character:updated', { userId: targetId, field: 'description' });
  const doc = await ctx.db.get(ctx.config.charCollection, key(targetId));
  const payload = await build(ctx, doc.data, targetId, targetId, 'overview', i.user);
  return i.isFromMessage() ? i.update(payload) : i.reply({ ...payload, flags: MessageFlags.Ephemeral });
}

module.exports = { data, execute, handleComponent, handleModal, build };
