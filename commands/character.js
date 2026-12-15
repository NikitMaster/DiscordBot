'use strict';
const crypto = require('crypto');
const {
  MessageFlags, SlashCommandBuilder, EmbedBuilder, ModalBuilder, TextInputBuilder, TextInputStyle, ActionRowBuilder,
  ButtonBuilder, ButtonStyle, StringSelectMenuBuilder,
} = require('discord.js');
const B = require('../services/balance');

const EPH = MessageFlags.Ephemeral;
const GENDERS = [
  { name: 'Мужской', value: 'male' }, { name: 'Женский', value: 'female' },
  { name: 'Оно', value: 'it' }, { name: 'Изменчивый', value: 'shifting' },
];
const RACES = ['Человек', 'Эльф', 'Дварф', 'Полурослик', 'Гном', 'Полуэльф', 'Полуорк', 'Тифлинг', 'Драконорождённый'];
const CUSTOM = '__custom__';
const GENDER_LABEL = Object.fromEntries(GENDERS.map(g => [g.value, g.name]));

const data = new SlashCommandBuilder().setName('character').setDescription('Ваш персонаж: меню, смена пола, удаление или создание')
  .addAttachmentOption(o => o.setName('avatar').setDescription('Своя аватарка (необязательно)'));

const key = id => `char:${id}`;
const clean = (s, n) => B.clean(s, n);

function embed(c, user) {
  const e = new EmbedBuilder().setTitle(c.name).setThumbnail(c.avatar)
    .setDescription(c.description || '*Без описания*')
    .addFields(
      { name: 'Пол', value: GENDER_LABEL[c.gender] + (c.gender === 'shifting' && c.form ? ` (облик: ${c.form})` : ''), inline: true },
      { name: 'Раса', value: c.race.custom ? `${c.race.name || 'Своя раса'} (своя)` : c.race.name, inline: true },
    ).setFooter({ text: `Игрок: ${user.username}` });
  if (c.race.custom && c.race.summary) e.addFields({ name: 'Особенности расы', value: c.race.summary.slice(0, 1000) });
  if (c.race.custom && c.race.status && c.race.status !== 'accepted') e.addFields({ name: 'Статус расы', value: c.race.status === 'proposed' ? '⏳ ждёт вашего решения (/skill)' : c.race.status });
  return e;
}

// Меню существующего персонажа: профиль + кнопки
function menuPayload(c, user) {
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('character:go:view').setLabel('👁 Просмотр').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId('character:go:gender').setLabel('⚧ Сменить пол').setStyle(ButtonStyle.Secondary),
    ...(c.gender === 'shifting' ? [new ButtonBuilder().setCustomId('character:go:form').setLabel('🌀 Облик').setStyle(ButtonStyle.Secondary)] : []),
    new ButtonBuilder().setCustomId('character:go:del').setLabel('🗑 Удалить').setStyle(ButtonStyle.Danger),
  );
  return { content: '', embeds: [embed(c, user)], components: [row] };
}

const genderSelect = (customId, current) => new ActionRowBuilder().addComponents(
  new StringSelectMenuBuilder().setCustomId(customId).setPlaceholder('Пол')
    .addOptions(GENDERS.map(g => ({ label: g.name, value: g.value, default: g.value === current }))));

// Нет персонажа: создание по шагам (пол -> раса -> имя и описание)
function createStart(ctx, userId, avatar) {
  const token = crypto.randomBytes(6).toString('hex');
  ctx.cache.set(`pending:${token}`, { userId, avatar }, 10 * 60_000);
  return { content: '**У вас ещё нет персонажа.** Давайте создадим! Шаг 1 из 3: выберите пол.', embeds: [], components: [genderSelect(`character:g:${token}`)] };
}

function raceModal(token, withRace, textMax = 500) {
  const modal = new ModalBuilder().setCustomId(`character:create:${token}`).setTitle('Создание персонажа');
  modal.addComponents(
    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('name').setLabel('Имя').setStyle(TextInputStyle.Short).setMaxLength(40).setRequired(true)),
    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('desc').setLabel('Описание (как вас видят NPC)').setStyle(TextInputStyle.Paragraph).setMaxLength(500).setRequired(false)),
  );
  if (withRace) modal.addComponents(
    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('race').setLabel(`Опишите свою расу (до ${textMax} символов)`).setStyle(TextInputStyle.Paragraph).setMaxLength(textMax).setRequired(true)));
  return modal;
}

async function execute(i, ctx) {
  const att = i.options.getAttachment('avatar');
  if (att && !att.contentType?.startsWith('image/')) return i.reply({ content: 'Аватарка должна быть картинкой.', flags: EPH });
  const doc = await ctx.db.get(ctx.config.charCollection, key(i.user.id));
  if (doc) {
    if (att) { await ctx.db.set(ctx.config.charCollection, key(i.user.id), { avatar: att.url }); doc.data.avatar = att.url; await ctx.hooks.emit('character:updated', { userId: i.user.id, field: 'avatar' }); }
    return i.reply({ ...menuPayload(doc.data, i.user), flags: EPH });
  }
  return i.reply({ ...createStart(ctx, i.user.id, att?.url || null), flags: EPH });
}

async function handleComponent(i, ctx) {
  const parts = i.customId.split(':'); const kind = parts[1];
  const col = ctx.config.charCollection, uid = i.user.id;

  // --- создание: шаги выбора ---
  if (['g', 'r', 'cr', 'pick'].includes(kind)) {
    const token = kind === 'cr' ? parts[3] : parts[2];
    const pend = ctx.cache.get(`pending:${token}`);
    if (!pend || pend.userId !== uid) return i.reply({ content: 'Сессия истекла, откройте /character заново.', flags: EPH });
    const textMax = ctx.config.limits.textMax;

    if (kind === 'g') { // пол выбран -> раса
      pend.gender = i.values[0]; ctx.cache.set(`pending:${token}`, pend, 10 * 60_000);
      const menu = new StringSelectMenuBuilder().setCustomId(`character:r:${token}`).setPlaceholder('Раса')
        .addOptions([...RACES.map(r => ({ label: r, value: r, description: `Бонус: ${B.describeStats(ctx.store.baseBonus(r))}`.slice(0, 100) })),
          { label: '➕ Своя раса', value: CUSTOM, description: 'ИИ-мастер подберёт эффекты, или выберите расу сообщества' }]);
      return i.update({ content: `Шаг 2 из 3: выберите расу. (Пол: **${GENDER_LABEL[pend.gender]}**)`, components: [new ActionRowBuilder().addComponents(menu)] });
    }
    if (kind === 'r') { // раса выбрана
      pend.race = i.values[0]; ctx.cache.set(`pending:${token}`, pend, 10 * 60_000);
      if (pend.race !== CUSTOM) return i.showModal(raceModal(token, false, textMax));
      const aiOk = ctx.ai.available();
      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`character:cr:new:${token}`).setLabel(aiOk ? '🆕 Создать свою' : '🆕 Создать свою (ИИ недоступен)').setStyle(ButtonStyle.Success).setDisabled(!aiOk),
        new ButtonBuilder().setCustomId(`character:cr:community:${token}`).setLabel('👥 Из придуманных сообществом').setStyle(ButtonStyle.Primary).setDisabled(ctx.store.listCustom(1).length === 0),
      );
      return i.update({ content: '**Своя раса.** Создайте новую (опишете её, а ИИ-мастер подберёт эффекты) или выберите расу, которую уже придумали другие игроки.', components: [row] });
    }
    if (kind === 'pick') { pend.template = i.values[0]; ctx.cache.set(`pending:${token}`, pend, 10 * 60_000); return i.showModal(raceModal(token, false, textMax)); }
    // kind === 'cr'
    if (parts[2] === 'new') {
      if (!ctx.ai.available()) return i.reply({ content: '⛔ Все ИИ сейчас недоступны, создание своей расы временно закрыто. Можно выбрать расу сообщества.', flags: EPH });
      return i.showModal(raceModal(token, true, textMax));
    }
    const list = ctx.store.listCustom(25);
    if (!list.length) return i.reply({ content: 'Пока никто не придумал своих рас.', flags: EPH });
    const menu = new StringSelectMenuBuilder().setCustomId(`character:pick:${token}`).setPlaceholder('Выберите расу сообщества')
      .addOptions(list.map(r => ({ label: r.name.slice(0, 100), description: `автор: ${r.authorName || '?'} · использована ${r.uses || 0} раз`.slice(0, 100), value: r.id })));
    return i.update({ content: '**Расы сообщества** (сначала самые популярные):', components: [new ActionRowBuilder().addComponents(menu)] });
  }

  // --- меню персонажа ---
  const doc = await ctx.db.get(col, key(uid));
  if (kind === 'menu') { // кнопка «Настройки» в профиле
    return i.reply({ ...(doc ? menuPayload(doc.data, i.user) : createStart(ctx, uid, null)), flags: EPH });
  }
  if (!doc) return i.update({ content: 'Персонаж не найден. Откройте /character, чтобы создать.', embeds: [], components: [] });
  const c = doc.data;

  if (kind === 'go') {
    const act = parts[2];
    if (act === 'view') return i.reply({ ...(await require('./profile').build(ctx, c, uid, uid, 'overview', i.user)), flags: EPH });
    if (act === 'back') return i.update(menuPayload(c, i.user));
    if (act === 'gender') {
      const back = new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('character:go:back').setLabel('← Назад').setStyle(ButtonStyle.Secondary));
      return i.update({ content: 'Выберите новый пол:', embeds: [], components: [genderSelect('character:sg', c.gender), back] });
    }
    if (act === 'form') {
      const m = new ModalBuilder().setCustomId('character:form').setTitle('Облик');
      m.addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('form').setLabel('Как вы выглядите сейчас (до 100)').setStyle(TextInputStyle.Short).setMaxLength(100).setRequired(true).setValue((c.form || '').slice(0, 100))));
      return i.showModal(m);
    }
    if (act === 'del') {
      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('character:del:yes').setLabel('Да, удалить').setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId('character:del:no').setLabel('Отмена').setStyle(ButtonStyle.Secondary));
      return i.update({ content: `⚠️ Удалить персонажа **${c.name}**? Это нельзя отменить.`, embeds: [], components: [row] });
    }
  }
  if (kind === 'sg') {
    const gender = i.values[0];
    await ctx.db.set(col, key(uid), { gender, ...(gender === 'shifting' ? {} : { form: '' }) });
    await ctx.hooks.emit('character:updated', { userId: uid, field: 'gender', value: gender });
    return i.update(menuPayload({ ...c, gender, form: gender === 'shifting' ? c.form : '' }, i.user));
  }
  if (kind === 'del') {
    if (parts[2] === 'no') return i.update(menuPayload(c, i.user));
    await ctx.db.remove(col, key(uid));
    await ctx.hooks.emit('character:deleted', { userId: uid });
    return i.update({ content: '🗑 Персонаж удалён. Новый можно создать командой /character.', embeds: [], components: [] });
  }
}

// Окна: создание персонажа и смена облика
async function handleModal(i, ctx) {
  const parts = i.customId.split(':'); const action = parts[1];
  if (action === 'form') {
    const doc = await ctx.db.get(ctx.config.charCollection, key(i.user.id));
    if (!doc) return i.reply({ content: 'Нет персонажа.', flags: EPH });
    const form = clean(i.fields.getTextInputValue('form'), 100);
    await ctx.db.set(ctx.config.charCollection, key(i.user.id), { form });
    await ctx.hooks.emit('character:shifted', { userId: i.user.id, form });
    const payload = menuPayload({ ...doc.data, form }, i.user);
    return i.isFromMessage() ? i.update(payload) : i.reply({ ...payload, flags: EPH });
  }
  if (action !== 'create') return;
  const token = parts[2];
  const p = ctx.cache.get(`pending:${token}`);
  if (!p || p.userId !== i.user.id) return i.reply({ content: 'Сессия истекла, откройте /character заново.', flags: EPH });
  ctx.cache.del(`pending:${token}`);

  const tpl = p.template ? ctx.store.getRace(p.template) : null;
  if (p.template && !tpl) return i.reply({ content: 'Выбранная раса больше не найдена, откройте /character заново.', flags: EPH });
  const custom = p.race === CUSTOM && !tpl;
  const char = {
    id: i.user.id,
    name: clean(i.fields.getTextInputValue('name'), 40) || 'Безымянный',
    description: clean(i.fields.getTextInputValue('desc'), 500),
    gender: p.gender,
    race: tpl ? { name: tpl.name, custom: true, templateId: tpl.id, text: tpl.text, status: 'pending' }
      : custom ? { name: 'Своя раса', custom: true, text: clean(i.fields.getTextInputValue('race'), ctx.config.limits.textMax), status: 'pending', traits: null }
      : { name: p.race, custom: false },
    avatar: p.avatar || i.user.displayAvatarURL({ extension: 'png', size: 256 }),
    stats: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 }, level: 1, inventory: [], gold: 0,
    createdAt: Date.now(),
  };
  await i.deferReply();
  await ctx.db.set(ctx.config.charCollection, key(i.user.id), char);
  await i.editReply({ content: '✅ Персонаж создан!' + (custom || tpl ? ' Сейчас покажу, что даёт ваша раса.' : ' Откройте /profile.'), embeds: [embed(char, i.user)] });
  // не ждём: генерация расы идёт в хуке race-ai и может занять время
  ctx.hooks.emit('character:created', { userId: i.user.id, character: char, interaction: i });
}

module.exports = { data, execute, handleComponent, handleModal, menuPayload };
