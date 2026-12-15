'use strict';
const {
  MessageFlags, SlashCommandBuilder, EmbedBuilder, ModalBuilder, TextInputBuilder, TextInputStyle, ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder, UserSelectMenuBuilder,
} = require('discord.js');
const B = require('../services/balance');
const ui = require('../services/ui');
const pager = require('../services/pager');
const S = require('../services/stats');
const { metaOf } = require('../services/escalation');

const EPH = MessageFlags.Ephemeral;
const data = new SlashCommandBuilder().setName('skill').setDescription('Навыки, очки уровня, черты и вещи (создание предметов ИИ)');

const key = id => `char:${id}`;
const friendly = err => err.caseId ? `ИИ ответил не в том формате. Заявка #${err.caseId} передана администратору — подправленный вариант придёт сюда или в личные сообщения.` : err.code === 'AI_UNAVAILABLE' ? 'ИИ сейчас недоступен, повторите позже.'
  : ['INJECTION', 'COOLDOWN', 'NOT_FOUND'].includes(err.code) ? err.message : err.code === 'BAD_FORMAT' ? 'ИИ ответил не в том формате, попробуйте ещё раз.' : 'Не получилось, попробуйте позже.';
const btn = (id, label, style = ButtonStyle.Secondary, disabled = false) => new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style).setDisabled(disabled);
const backRow = uid => new ActionRowBuilder().addComponents(btn(`skill:home:${uid}`, '← Назад'));
const fieldsOf = s => ({ name: s.name, description: s.description, kind: s.kind, mechanic: s.mechanic, power: s.power, cost: s.cost, ...(s.exec ? { exec: s.exec } : {}) });

// Бюджет очков расы: максимум rules.race.cap (15). Забранные свободные очки (race.claimed) считаются потраченными.
const raceCap = ctx => ctx.store.rules().race?.cap ?? B.BUDGET;
const budgetLeft = (ctx, char, res) => raceCap(ctx) - ctx.skills.spent(char, res) - (char.race?.claimed || 0);
// --- панель /skill ---
const learnCap = (ctx, level) => (ctx.store.rules().levelUp?.learnedBase ?? 2) + Math.floor((level || 1) / (ctx.store.rules().levelUp?.learnedEvery ?? 3));
async function panel(ctx, user, char) {
  const uid = user.id, admin = ctx.config.isAdmin(uid);
  const e = new EmbedBuilder().setTitle('Навыки').setColor(0x5865f2);
  const custom = !!char?.race?.custom;
  let learned = [], freePts = 0;
  if (!char) e.setDescription('У вас нет персонажа (/character). Список всех навыков доступен кнопкой ниже.');
  else {
    const parts = [];
    if (!custom) parts.push(`Стандартная раса **${char.race?.name}** (${B.describeStats(ctx.store.baseBonus(char.race?.name))}). Свои навыки берутся за очки расы: «⭐ Очки».`);
    else { const res = await ctx.skills.resolveSlots(uid, char); parts.push(res.map(r => `**${r.slot + 1}.** ` + (r.skill ? ui.skillLine(r.skill) : '⬜ NULL — слот свободен')).join('\n\n') || 'Навыков расы нет.'); const sp0 = ctx.skills.spent(char, res), cl = char.race?.claimed || 0; freePts = custom && char.race.status === 'accepted' ? Math.max(0, raceCap(ctx) - sp0 - cl) : 0; e.setFooter({ text: `Очков расы потрачено: ${sp0}${cl ? ` + забрано свободными ${cl}` : ''} из ${raceCap(ctx)}${freePts ? ` · свободно ${freePts}: можно забрать` : ''}` }); }
    learned = S.owned(ctx.store, char).filter(x => x.learned);
    if (learned.length) parts.push(`**📘 Выученные навыки (${learned.length}/${learnCap(ctx, char.level)}):**\n` + learned.map(x => ui.skillLine(x) + (x.up ? ` · ⬆+${x.up}` : '')).join('\n\n'));
    parts.push(`⭐ Очки расы: **${char.sp || 0}** · уровень ${char.level || 1}`);
    e.setDescription(parts.join('\n\n').slice(0, 4000));
  }
  const aiOk = ctx.ai.available(), hasAny = !!char && S.owned(ctx.store, char).length > 0;
  if (!aiOk) e.addFields({ name: '⛔ ИИ недоступен', value: 'Создание и регенерация навыков, предметов и расы, а также идеи для NULL закрыты, пока хотя бы одна модель не заработает. Стандартные навыки выбрать можно.' });
  const tr = traitInfo(ctx, char);
  const rows = [new ActionRowBuilder().addComponents(
    btn(`skill:desc:${uid}`, '📖 Описание', ButtonStyle.Primary, !hasAny),
    btn(`skill:fill:${uid}`, '⬜ Заполнить NULL', ButtonStyle.Secondary, !custom),
    btn(`skill:all:${uid}:0`, '📚 Все навыки'),
    btn(`skill:regen:${uid}`, aiOk ? '🔁 Пересоздать расу' : '🔒 Пересоздать (нет ИИ)', ButtonStyle.Secondary, !custom || !aiOk))];
  rows.push(new ActionRowBuilder().addComponents(
    btn(`skill:pts:${uid}`, `⭐ Очки (${char?.sp || 0})`, (char?.sp || 0) > 0 ? ButtonStyle.Success : ButtonStyle.Secondary, !char),
    btn(`skill:traits:${uid}`, tr.every ? `🌟 Черты${tr.picks ? ` (+${tr.picks})` : ''}` : '🌟 Черты', tr.picks ? ButtonStyle.Success : ButtonStyle.Secondary, !tr.every),
    btn(`skill:items:${uid}`, '🧰 Вещи', ButtonStyle.Primary),
    ...(freePts > 0 ? [btn(`skill:claim:${uid}`, `🎁 Забрать свободные очки (+${freePts})`, ButtonStyle.Success)] : [])));
  if (admin) rows.push(new ActionRowBuilder().addComponents(btn(`skill:adel:${uid}`, '🗑 Удалить навык', ButtonStyle.Danger), btn(`skill:anew:${uid}`, aiOk ? '➕ Создать навык' : '🔒 Создать (нет ИИ)', ButtonStyle.Success, !aiOk), btn(`skill:aregen:${uid}`, aiOk ? '🔄 Регенерировать' : '🔒 Регенерация (нет ИИ)', ButtonStyle.Primary, !aiOk), btn(`skill:ut:${uid}`, '🛠 Навыки игрока', ButtonStyle.Secondary)));
  return { content: '', embeds: [e], components: rows };
}

// Админ: список навыков игрока с выбором навыка для удаления
async function userSkillsScreen(ctx, uid, tid, tc, note = '') {
  const own = S.owned(ctx.store, tc), opts = [];
  (tc.race?.slots || []).forEach((id, n) => { const sk = id ? ctx.store.getSkill(id) : null; if (sk) opts.push({ label: `Слот ${n + 1}: ${sk.name}`.slice(0, 100), description: `${sk.kind === 'active' ? 'активный' : 'пассивный'} · цена ${sk.cost}`, value: `s${n}` }); });
  for (const x of own.filter(y => y.learned)) opts.push({ label: `Выучен: ${x.name}${x.up ? ` (+${x.up})` : ''}`.slice(0, 100), description: `${x.kind === 'active' ? 'активный' : 'пассивный'} · цена ${x.cost}`, value: `l-${x.id}` });
  const e = new EmbedBuilder().setColor(0xed4245).setTitle(`🛠 Навыки игрока: ${tc.name}`).setDescription(`${note ? note + '\n\n' : ''}<@${tid}> · ур. ${tc.level || 1} · очков расы: ${tc.sp || 0}\n\n` + (own.length ? own.map(x => `${x.learned ? '📘' : '🧬'} ${ui.skillLine(x)}`).join('\n\n') : '*Навыков нет*'));
  const comps = [];
  if (opts.length) comps.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(`skill:utr:${uid}:${tid}`).setPlaceholder('Какой навык убрать').addOptions(opts.slice(0, 25))));
  comps.push(new ActionRowBuilder().addComponents(new UserSelectMenuBuilder().setCustomId(`skill:utu:${uid}`).setPlaceholder('Другой игрок').setMinValues(1).setMaxValues(1)));
  comps.push(backRow(uid));
  return { content: '', embeds: [e], components: comps };
}

// ---------- очки расы: навык / прокачка / характеристики ----------
const ptsRules = ctx => ({ statCost: 2, statCap: 0, upgradeCap: 2, ...(ctx.store.rules().levelUp || {}) });
const skillPrice = sk => Math.max(1, sk.cost || 0);
async function pointsScreen(ctx, uid, char, note = '') {
  const L = ptsRules(ctx), owned = S.owned(ctx.store, char), sp = char.sp || 0;
  const e = new EmbedBuilder().setColor(0xfee75c).setTitle('⭐ Очки расы')
    .setDescription(`${note ? note + '\n\n' : ''}У вас **${sp}** очков. Каждый новый уровень даёт +${L.points ?? 3}.\n\n📘 **Получить навык** — любой стандартный навык за его цену в очках (выучено ${owned.filter(x => x.learned).length}/${learnCap(ctx, char.level)}).\n⬆ **Улучшить навык** — +1 ступень силы (цена = цена механики), максимум: предел механики +${L.upgradeCap}.\n📊 **Характеристики** — +1 к базовой характеристике за ${L.statCost} оч. ${L.statCap > 0 ? `(предел ${L.statCap})` : '(без предела: были бы очки)'}.`);
  return { content: '', embeds: [e], components: [new ActionRowBuilder().addComponents(
    btn(`skill:pl:${uid}:0`, '📘 Получить навык', ButtonStyle.Primary, sp < 1), btn(`skill:pu:${uid}`, '⬆ Улучшить навык', ButtonStyle.Primary, sp < 1 || !owned.length), btn(`skill:ps:${uid}`, '📊 Характеристики', ButtonStyle.Primary, sp < L.statCost), btn(`skill:home:${uid}`, '← Назад'))] };
}

// ---------- вещи ----------
const rIcon = { common: '⚪', uncommon: '🟢', rare: '🔵', epic: '🟣', legendary: '🟠' };
const typeLabel = { weapon: 'оружие', armor: 'броня', consumable: 'расходник', material: 'трофей', gem: 'самоцвет' };
function itemsScreen(ctx, uid, char, note = '') {
  const aiOk = ctx.ai.available(), admin = ctx.config.isAdmin(uid), F = ctx.store.rules().itemGen || {};
  const e = new EmbedBuilder().setColor(0x57f287).setTitle('🧰 Вещи')
    .setDescription(`${note ? note + '\n\n' : ''}Предметов в игре: **${ctx.store.listItems().length}**. Ваше золото: **${char?.gold || 0}**.\n\n✍️ **Создать предмет (ИИ)** — опишите идею: ИИ предложит оружие, броню или расходник. Сила ограничена (до ${F.maxValue ?? 30} очков), создание стоит ${Math.round((F.feeFrac ?? 0.5) * 100)}% цены золотом. Если такой предмет уже есть, вам предложат его купить.`);
  if (!aiOk) e.addFields({ name: '⛔ ИИ недоступен', value: 'Создание предметов закрыто, пока хотя бы одна модель не заработает. Список предметов доступен.' });
  const rows = [new ActionRowBuilder().addComponents(btn(`skill:ilist:${uid}:0`, '📚 Все предметы', ButtonStyle.Primary), btn(`skill:inew:${uid}`, aiOk ? '✍️ Создать предмет (ИИ)' : '🔒 Создать (нет ИИ)', ButtonStyle.Success, !aiOk || !char),
    ...(admin ? [btn(`skill:iadm:${uid}`, aiOk ? '➕ Создать (админ)' : '🔒 Админ (нет ИИ)', ButtonStyle.Danger, !aiOk)] : []), btn(`skill:home:${uid}`, '← Назад'))];
  return { content: '', embeds: [e], components: rows };
}
function itemLine(ctx, it) { return `${rIcon[it.rarity] || '⚪'} **${it.name}** \`${it.id}\` · ${typeLabel[it.type] || it.type} · купить ${it.buy ?? '—'} / продать ${it.sell ?? 0}\n   ${ctx.itemgen.brief(it)}${it.authorName ? ` · ✍️ ${it.authorName}` : ''}`; }
const itemModal = (uid, action, title, max, value = '') => new ModalBuilder().setCustomId(`skill:${action}:${uid}`).setTitle(title).addComponents(new ActionRowBuilder().addComponents(
  new TextInputBuilder().setCustomId('idea').setLabel(`Идея предмета (до ${max} символов)`).setStyle(TextInputStyle.Paragraph).setMaxLength(max).setRequired(true).setValue(String(value).slice(0, max))));
function itemProposal(ctx, uid, p, gold) {
  const it = p.item || p.existing, e = new EmbedBuilder().setColor(0x57f287).setTitle(p.existing ? `📦 Уже есть: ${it.name}` : `🆕 ${it.name}`)
    .setDescription(`${it.description || '—'}\n\n${rIcon[it.rarity]} **${B.RARITY_LABEL[it.rarity]}** · ${typeLabel[it.type]}\n${ctx.itemgen.brief(it)}`)
    .addFields({ name: 'Цена', value: `${p.existing ? `Такой предмет уже есть, его можно купить: **${p.fee}** золота` : `Создание: **${p.fee}** золота (цена в игре: ${it.buy}, продажа: ${it.sell})`}\nУ вас: ${gold}${p.notes?.length ? '\n⚠️ ' + p.notes.join('\n⚠️ ') : ''}` });
  const cant = gold < p.fee || (p.existing && !p.existing.buy);
  return { content: '', embeds: [e], components: [new ActionRowBuilder().addComponents(btn(`skill:iacc:${uid}`, p.existing ? `✅ Купить (${p.fee})` : `✅ Создать (${p.fee} золота)`, ButtonStyle.Success, cant),
    btn(`skill:iretry:${uid}`, '🔁 Отложить, уточнить', ButtonStyle.Danger, !ctx.ai.available()), btn(`skill:idecl:${uid}`, '❌ Отклонить'))] };
}

async function traitsScreen(ctx, uid, char, note = '') {
  const tr = traitInfo(ctx, char);
  const e = new EmbedBuilder().setColor(0xfee75c).setTitle('🌟 Черты')
    .setDescription(`${note ? note + '\n\n' : ''}Новая черта открывается каждые **${tr.every}** уровней (${tr.every}, ${tr.every * 2}, ${tr.every * 3}…). Ваш уровень: **${char.level || 1}**. ${tr.picks ? `Доступно выборов: **${tr.picks}**.` : `Следующий выбор на уровне **${tr.next}**.`}\nЧерты работают сами и учитываются в бою.`)
    .addFields({ name: 'Выбранные', value: (tr.picked.map(id => ctx.store.trait(id)).filter(Boolean).map(ui.traitText).join('\n') || '—').slice(0, 1000) });
  const comps = [];
  if (tr.picks && tr.pool.length) comps.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(`skill:tsel:${uid}`).setPlaceholder('Выберите черту')
    .addOptions(tr.pool.slice(0, 25).map(t => ({ label: t.name.slice(0, 100), description: t.desc.slice(0, 100), value: t.id })))));
  comps.push(backRow(uid));
  return { content: '', embeds: [e], components: comps };
}

async function execute(i, ctx) {
  const doc = await ctx.db.get(ctx.config.charCollection, key(i.user.id));
  return i.reply({ ...(await panel(ctx, i.user, doc?.data || null)), flags: EPH });
}

// Черты: у рас с traitEvery (в data/races.json; у «Человека» — каждые 5 уровней) раз в N уровней открывается выбор
function traitInfo(ctx, char) {
  const cfg = char?.race?.custom ? null : ctx.store.baseRace(char?.race?.name), every = cfg?.traitEvery || 0;
  if (!every) return { every: 0, picks: 0, picked: [], pool: [] };
  const picked = char.traits || [], picks = Math.max(0, Math.floor((char.level || 1) / every) - picked.length);
  return { every, picks, picked, pool: ctx.store.traitsOf(cfg.traitPool).filter(t => !picked.includes(t.id)), next: (Math.floor((char.level || 1) / every) + 1) * every };
}
const noAi = i => i.reply({ content: '⛔ Все ИИ сейчас недоступны: создание и регенерация закрыты. Повторите позже.', flags: EPH });

// Шаг заполнения NULL: стандартные навыки по бюджету и редкости или идея для ИИ
async function fillStep(i, ctx, char, n, page = 0) {
  const uid = i.user.id, aiOk = ctx.ai.available();
  const res = await ctx.skills.resolveSlots(uid, char);
  const left = budgetLeft(ctx, char, res);
  const maxRank = B.rarityRank(B.LIM.nullFillRarity);
  const taken = new Set(res.map(r => r.skill?.id).filter(Boolean));
  const all = ctx.store.listSkills().filter(s => !s.authorId && !taken.has(s.id) && s.cost <= left && B.rarityRank(B.rarityOf(s)) <= maxRank).sort((a, b) => a.cost - b.cost || a.name.localeCompare(b.name));
  const pages = Math.max(1, Math.ceil(all.length / 24)), pg = Math.min(Math.max(0, page), pages - 1), opts = all.slice(pg * 24, pg * 24 + 24);
  const rows = [];
  if (opts.length) rows.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(`skill:pick:${uid}:${n}`).setPlaceholder(`Стандартный навык (${all.length})`)
    .addOptions(opts.map(s => ({ label: s.name.slice(0, 100), description: `${B.RARITY_LABEL[B.rarityOf(s)]} · цена ${s.cost} · ${s.kind === 'active' ? 'активный' : 'пассивный'} · ${s.description || ''}`.slice(0, 100), value: s.id })))));
  const nav = [btn(`skill:idea:${uid}:${n}`, aiOk ? '✍️ Описать идею для ИИ' : '🔒 Идея для ИИ (ИИ недоступен)', ButtonStyle.Primary, !aiOk)];
  if (pages > 1) nav.push(btn(`skill:fp:${uid}:${n}.${pg - 1}`, '◀', ButtonStyle.Secondary, pg <= 0), btn(`skill:fp:${uid}:${n}.${pg + 1}`, '▶', ButtonStyle.Secondary, pg >= pages - 1));
  nav.push(btn(`skill:home:${uid}`, '← Назад'));
  rows.push(new ActionRowBuilder().addComponents(...nav));
  return i.update({ content: `**Слот ${n + 1}.** Остаток бюджета: ${left}. ` + (opts.length ? `Выберите стандартный навык (редкость до «${B.RARITY_LABEL[B.LIM.nullFillRarity]}»)${aiOk ? ' или опишите идею для ИИ' : ' (описание идеи закрыто: ИИ недоступен)'}.` : aiOk ? 'Подходящих стандартных навыков нет — опишите идею для ИИ.' : '⛔ Подходящих стандартных навыков нет, а ИИ недоступен: попробуйте позже.'), embeds: [], components: rows });
}

async function handleComponent(i, ctx) {
  const [, action, uid, arg] = i.customId.split(':');
  if (i.user.id !== uid) return i.reply({ content: 'Это меню другого игрока. Откройте своё: /skill.', flags: EPH });
  const col = ctx.config.charCollection;
  const doc = await ctx.db.get(col, key(uid));
  const char = doc?.data || null;
  const admin = ctx.config.isAdmin(uid);

  // --- админские кнопки: окна ввода ---
  if (['adel', 'anew', 'aregen'].includes(action)) {
    if (!admin) return i.reply({ content: 'Только для админов.', flags: EPH });
    if (action !== 'adel' && !ctx.ai.available()) return noAi(i);
    const m = new ModalBuilder().setCustomId(`skill:m${action}:${uid}`);
    const row = (id, label, style, max, req = true) => new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(style).setMaxLength(max).setRequired(req));
    if (action === 'adel') m.setTitle('Удалить навык').addComponents(row('id', 'ID навыка (см. «Все навыки»)', TextInputStyle.Short, 60));
    if (action === 'anew') m.setTitle('Создать навык (без баланса)').addComponents(row('idea', 'Подробное описание навыка для ИИ', TextInputStyle.Paragraph, 500));
    if (action === 'aregen') m.setTitle('Регенерировать навык').addComponents(row('id', 'ID навыка', TextInputStyle.Short, 60), row('idea', 'Точное описание для ИИ', TextInputStyle.Paragraph, 500));
    return i.showModal(m);
  }

  if (action === 'home') return i.update(await panel(ctx, i.user, char));

  if (action === 'all') { // список всех существующих навыков
    const page = Number(arg) || 0;
    const items = ctx.store.listSkills().sort((a, b) => a.cost - b.cost || a.name.localeCompare(b.name));
    const pg = pager.paginate(items, page);
    const lines = pg.items.map(s => `${s.exec ? '⚙️' : '·'} \`${s.id}\` **${s.name}** — ${B.RARITY_LABEL[B.rarityOf(s)]}, цена ${s.cost}${s.kind === 'active' ? ', активный' : ''}${s.authorName ? ` · ${s.authorName}` : ''}`);
    const e = new EmbedBuilder().setTitle(`Все навыки (${pg.total})`).setDescription(lines.join('\n') || 'Словарь пуст.');
    return i.update({ content: '', embeds: [e], components: [pager.pagerButtons(`skill:all:${uid}`, pg.page, pg.pages, [btn(`skill:home:${uid}`, '← Назад')])] });
  }

  if (!char) return i.update({ content: 'Персонаж не найден: /character.', embeds: [], components: [] });
  const res = await ctx.skills.resolveSlots(uid, char);
  const slotMenu = (id, ph, list) => new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(id).setPlaceholder(ph)
    .addOptions(list.map(r => ({ label: `${r.slot + 1}. ${r.skill ? r.skill.name : 'NULL'}`.slice(0, 100), description: r.skill ? `цена ${r.skill.cost}` : 'свободный слот', value: String(r.slot) }))));

  if (action === 'desc' || action === 'use') {
    const list = S.owned(ctx.store, char);
    if (!list.length) return i.reply({ content: 'Нет навыков для описания.', flags: EPH });
    return i.update({ content: 'Выберите навык, чтобы прочитать описание. Активные навыки используются в бою: /adventure.', embeds: [], components: [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(`skill:sdesc:${uid}`).setPlaceholder('Навык')
      .addOptions(list.slice(0, 25).map(x => ({ label: x.name.slice(0, 100), description: `${x.kind === 'active' ? 'активный' : 'пассивный'}${x.up ? ` · прокачка +${x.up}` : ''}${x.learned ? ' · выучен' : ''}`, value: x.id })))), backRow(uid)] });
  }
  if (action === 'sdesc' || action === 'suse') {
    const sk = S.owned(ctx.store, char).find(x => x.id === i.values[0]); if (!sk) return i.reply({ content: 'Навык не найден.', flags: EPH });
    return i.update({ content: '', embeds: [new EmbedBuilder().setColor(0x5865f2).setDescription((ui.skillDetails(ctx.store, sk) + (sk.up ? `\n⬆ Прокачка: +${sk.up} к ступени силы` : '')).slice(0, 4000))], components: [new ActionRowBuilder().addComponents(btn(`skill:desc:${uid}`, '← К списку'), btn(`skill:home:${uid}`, '🏠 Панель'))] });
  }

  if (action === 'fp') { const [n, pg] = String(arg).split('.').map(Number); return fillStep(i, ctx, char, n, pg); }

  // --- очки расы ---
  if (['pts', 'pl', 'plb', 'pu', 'pub', 'ps', 'psb'].includes(action)) {
    const L = ptsRules(ctx), sp = char.sp || 0, owned = S.owned(ctx.store, char);
    const patch = async (fields, note) => { await ctx.db.set(col, key(uid), fields); await ctx.hooks.emit('points:spent', { userId: uid, action }); return i.update(await pointsScreen(ctx, uid, { ...char, ...fields }, note)); };
    if (action === 'pts') return i.update(await pointsScreen(ctx, uid, char));
    if (action === 'pl' || action === 'plb') {
      const cap = learnCap(ctx, char.level), have = owned.filter(x => x.learned).length;
      if (action === 'plb') {
        const sk = ctx.store.getSkill(i.values[0]);
        if (!sk || sk.authorId || owned.some(x => x.id === sk.id)) return i.update(await pointsScreen(ctx, uid, char, '⚠️ Этот навык уже недоступен.'));
        if (have >= cap) return i.update(await pointsScreen(ctx, uid, char, `⚠️ Лимит выученных навыков: ${cap} (растёт с уровнем).`));
        if (sp < skillPrice(sk)) return i.update(await pointsScreen(ctx, uid, char, '⚠️ Не хватает очков.'));
        return patch({ learned: [...(char.learned || []), sk.id], sp: sp - skillPrice(sk) }, `✅ Выучен навык «${sk.name}» (−${skillPrice(sk)} оч.)`);
      }
      if (have >= cap) return i.reply({ content: `Лимит выученных навыков: ${cap}. Он растёт с уровнем.`, flags: EPH });
      const page = Number(arg) || 0, ownedIds = new Set(owned.map(x => x.id));
      const all = ctx.store.listSkills().filter(x => !x.authorId && !ownedIds.has(x.id) && skillPrice(x) <= sp).sort((a, b) => a.cost - b.cost || a.name.localeCompare(b.name));
      if (!all.length) return i.reply({ content: 'Нет подходящих навыков за ваши очки.', flags: EPH });
      const pages = Math.ceil(all.length / 24), pg = Math.min(Math.max(0, page), pages - 1), opts = all.slice(pg * 24, pg * 24 + 24);
      const nav = [btn(`skill:pl:${uid}:${pg - 1}`, '◀', ButtonStyle.Secondary, pg <= 0), btn(`skill:pl:${uid}:${pg + 1}`, '▶', ButtonStyle.Secondary, pg >= pages - 1), btn(`skill:pts:${uid}`, '← Назад')];
      return i.update({ content: `Очков: **${sp}**. Выберите навык (цена в очках = цена навыка, минимум 1). Страница ${pg + 1}/${pages}.`, embeds: [], components: [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(`skill:plb:${uid}`).setPlaceholder(`Навык (${all.length})`)
        .addOptions(opts.map(x => ({ label: `${x.name} — ${skillPrice(x)} оч.`.slice(0, 100), description: `${B.RARITY_LABEL[B.rarityOf(x)]} · ${x.kind === 'active' ? 'активный' : 'пассивный'} · ${x.description || ''}`.slice(0, 100), value: x.id })))), new ActionRowBuilder().addComponents(...nav)] });
    }
    if (action === 'pu' || action === 'pub') {
      const can = x => x.mechanic !== 'flavor' && x.power < (B.MECHANICS[x.mechanic]?.max || 1) + L.upgradeCap && Math.max(1, B.MECHANICS[x.mechanic]?.cost || 0) <= sp;
      if (action === 'pub') {
        const sk = owned.find(x => x.id === i.values[0]);
        if (!sk || !can(sk)) return i.update(await pointsScreen(ctx, uid, char, '⚠️ Этот навык нельзя улучшить.'));
        const price = Math.max(1, B.MECHANICS[sk.mechanic].cost);
        return patch({ up: { ...(char.up || {}), [sk.id]: (sk.up || 0) + 1 }, sp: sp - price }, `✅ «${sk.name}» улучшен до ступени ${sk.power + 1} (−${price} оч.)`);
      }
      const list = owned.filter(can);
      if (!list.length) return i.reply({ content: 'Нечего улучшать за ваши очки (ступень уже максимальная или очков мало).', flags: EPH });
      return i.update({ content: 'Какой навык улучшить? Цена показана в очках.', embeds: [], components: [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(`skill:pub:${uid}`).setPlaceholder('Навык')
        .addOptions(list.slice(0, 25).map(x => ({ label: `${x.name} → ступень ${x.power + 1} — ${Math.max(1, B.MECHANICS[x.mechanic].cost)} оч.`.slice(0, 100), description: (x.description || '').slice(0, 100) || '—', value: x.id })))), new ActionRowBuilder().addComponents(btn(`skill:pts:${uid}`, '← Назад'))] });
    }
    // характеристики
    const base = { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10, ...(char.stats || {}) };
    if (action === 'psb') {
      const k = i.values[0];
      if (!B.STATS.includes(k) || sp < L.statCost) return i.update(await pointsScreen(ctx, uid, char, '⚠️ Не хватает очков.'));
      if (L.statCap > 0 && base[k] >= L.statCap) return i.update(await pointsScreen(ctx, uid, char, `⚠️ Предел характеристики: ${L.statCap}.`));
      return patch({ stats: { ...base, [k]: base[k] + 1 }, sp: sp - L.statCost }, `✅ ${B.STAT_LABEL[k]}: ${base[k]} → ${base[k] + 1} (−${L.statCost} оч.)`);
    }
    const fin = S.derive(ctx.store, char).final, now = S.statEffects(fin, ctx.store.rules()), lines = [];
    const opts = B.STATS.map(k => {
      const after = S.statEffects({ ...fin, [k]: fin[k] + 1 }, ctx.store.rules())[k], up = B.mod(fin[k] + 1) !== B.mod(fin[k]);
      lines.push(`**${B.STAT_LABEL[k]}** ${fin[k]} (мод ${B.mod(fin[k]) > 0 ? '+' : ''}${B.mod(fin[k])}) → ${fin[k] + 1}${up ? ' ⬆ **модификатор растёт**' : ' _(модификатор тот же, нужно ещё +1)_'}\n└ ${up ? after : now[k]}`);
      return { label: `${B.STAT_LABEL[k]}: ${fin[k]} → ${fin[k] + 1}`, description: (L.statCap > 0 && base[k] >= L.statCap ? 'предел достигнут' : `${L.statCost} оч.${up ? ' · растёт модификатор' : ''}`).slice(0, 100), value: k };
    });
    return i.update({ content: '', embeds: [new EmbedBuilder().setColor(0xfee75c).setTitle('📊 Характеристики за очки').setDescription(`Очков: **${sp}**. +1 к характеристике стоит **${L.statCost}** оч. ${L.statCap > 0 ? `Предел ${L.statCap}.` : 'Предела нет: качайте сколько хватит очков.'}\nМодификатор растёт каждые 2 пункта; вот что он даёт:\n\n${lines.join('\n')}`.slice(0, 4000))],
      components: [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(`skill:psb:${uid}`).setPlaceholder('Характеристика').addOptions(opts)), new ActionRowBuilder().addComponents(btn(`skill:pts:${uid}`, '← Назад'))] });
  }

  // --- вещи ---
  if (['items', 'ilist', 'inew', 'iadm', 'iacc', 'iretry', 'idecl'].includes(action)) {
    if (action === 'items') return i.update(itemsScreen(ctx, uid, char));
    if (action === 'ilist') {
      const R = { common: 0, uncommon: 1, rare: 2, epic: 3, legendary: 4 };
      const list = ctx.store.listItems().sort((a, b) => (R[a.rarity] ?? 0) - (R[b.rarity] ?? 0) || a.type.localeCompare(b.type) || a.name.localeCompare(b.name));
      const pg = pager.paginate(list, Number(arg) || 0, 8);
      return i.update({ content: '', embeds: [new EmbedBuilder().setColor(0x57f287).setTitle(`📚 Все предметы (${pg.total})`).setDescription(pg.items.map(it => itemLine(ctx, it)).join('\n\n').slice(0, 4000) || 'Пусто.')],
        components: [pager.pagerButtons(`skill:ilist:${uid}`, pg.page, pg.pages, [btn(`skill:items:${uid}`, '← Назад')])] });
    }
    if (action === 'inew' || action === 'iadm') {
      if (!ctx.ai.available()) return noAi(i);
      if (action === 'iadm' && !admin) return i.reply({ content: 'Только для админов.', flags: EPH });
      return i.showModal(action === 'iadm' ? itemModal(uid, 'mitemadm', 'Создать предмет (админ, без платы)', 500) : itemModal(uid, 'mitem', 'Создать предмет', 300));
    }
    const pend = ctx.cache.get('pitem:' + uid);
    if (action === 'idecl') { ctx.cache.del('pitem:' + uid); return i.update(itemsScreen(ctx, uid, char, '❌ Отклонено.')); }
    if (action === 'iretry') { if (!ctx.ai.available()) return noAi(i); return i.showModal(itemModal(uid, 'mitem', 'Уточните идею предмета', 300, pend?.idea || '')); }
    if (action === 'iacc') {
      if (!pend) return i.update({ content: '⌛ Предложение устарело. Создайте заново: /skill → «Вещи».', embeds: [], components: [] });
      const gold = char.gold || 0; if (gold < pend.fee) return i.reply({ content: `Не хватает золота: нужно ${pend.fee}, у вас ${gold}.`, flags: EPH });
      let it = pend.existing || null;
      if (it && !it.buy) return i.reply({ content: 'Этот предмет не продаётся.', flags: EPH });
      if (!it) { it = ctx.store.addItem({ ...pend.item, authorId: uid, authorName: i.user.username, generated: true }); await ctx.hooks.emit('item:created', { id: it.id, authorId: uid }); }
      const view = { inventory: JSON.parse(JSON.stringify(char.inventory || [])) };
      if (!require('../services/inventory').add(view, it.id, 1)) return i.reply({ content: 'Инвентарь полон.', flags: EPH });
      await ctx.db.set(col, key(uid), { inventory: require('../services/inventory').compact(view.inventory), gold: gold - pend.fee });
      ctx.cache.del('pitem:' + uid);
      return i.update(itemsScreen(ctx, uid, { ...char, gold: gold - pend.fee }, `✅ ${pend.existing ? 'Куплено' : 'Создано'}: **${it.name}** (−${pend.fee} золота). Предмет в инвентаре: /profile.`));
    }
  }

  if (action === 'traits' || action === 'tsel' || action === 'tconf') {
    const tr = traitInfo(ctx, char);
    if (!tr.every) return i.reply({ content: 'У вашей расы нет черт. Черты есть у расы «Человек»: новая каждые 5 уровней.', flags: EPH });
    if (action === 'tsel') {
      const t = ctx.store.trait(i.values[0]); if (!t || !tr.pool.some(x => x.id === t.id) || !tr.picks) return i.update(await traitsScreen(ctx, uid, char, 'Этот выбор уже недоступен.'));
      return i.update({ content: '', embeds: [new EmbedBuilder().setColor(0xfee75c).setTitle('Взять черту?').setDescription(ui.traitText(t) + '\n\nЧерту нельзя заменить. Она работает постоянно.')], components: [new ActionRowBuilder().addComponents(btn(`skill:tconf:${uid}:${t.id}`, '✅ Взять', ButtonStyle.Success), btn(`skill:traits:${uid}`, '← Назад'))] });
    }
    if (action === 'tconf') {
      const t = ctx.store.trait(arg);
      if (!t || !tr.pool.some(x => x.id === t.id) || !tr.picks) return i.update(await traitsScreen(ctx, uid, char, 'Этот выбор уже недоступен.'));
      const traits = [...(char.traits || []), t.id];
      await ctx.db.set(col, key(uid), { traits });
      await ctx.hooks.emit('trait:picked', { userId: uid, trait: t.id });
      return i.update(await traitsScreen(ctx, uid, { ...char, traits }, `✅ Черта «${t.name}» получена.`));
    }
    return i.update(await traitsScreen(ctx, uid, char));
  }

  // --- забрать свободные очки расы (разница до максимума превращается в очки, которые можно тратить в «⭐ Очки») ---
  if (action === 'claim') {
    if (!char.race?.custom || char.race.status !== 'accepted') return i.reply({ content: 'Доступно для принятой своей расы.', flags: EPH });
    const free = Math.max(0, raceCap(ctx) - ctx.skills.spent(char, res) - (char.race.claimed || 0));
    if (!free) return i.reply({ content: 'Свободных очков нет.', flags: EPH });
    const race = { ...char.race, claimed: (char.race.claimed || 0) + free }, sp = (char.sp || 0) + free;
    await ctx.db.set(col, key(uid), { race, sp });
    await ctx.hooks.emit('race:claimed', { userId: uid, points: free });
    return i.update(await panel(ctx, i.user, { ...char, race, sp }));
  }

  // --- админ: навыки игрока (убрать багованный навык) ---
  if (['ut', 'utu', 'utr', 'utd'].includes(action)) {
    if (!admin) return i.reply({ content: 'Только для админов.', flags: EPH });
    if (action === 'ut') return i.update({ content: 'Выберите игрока, у которого нужно посмотреть или убрать навыки:', embeds: [], components: [new ActionRowBuilder().addComponents(new UserSelectMenuBuilder().setCustomId(`skill:utu:${uid}`).setPlaceholder('Игрок').setMinValues(1).setMaxValues(1)), backRow(uid)] });
    const tid = action === 'utu' ? i.values[0] : String(arg).split('.')[0];
    const tdoc = await ctx.db.get(col, key(tid));
    if (!tdoc) return i.reply({ content: `У ${tid} нет персонажа.`, flags: EPH });
    let tc = tdoc.data;
    if (action === 'utd') {
      const [, val, refund] = String(arg).split('.'), L = ptsRules(ctx), patch = {};
      if (val.startsWith('s')) { const n = Number(val.slice(1)); patch.race = { ...tc.race, slots: (tc.race.slots || []).map((x, k) => (k === n ? null : x)) }; }
      else { const id = val.slice(2), sk = ctx.store.getSkill(id), up = (tc.up || {})[id] || 0; patch.learned = (tc.learned || []).filter(x => x !== id); const u = { ...(tc.up || {}) }; delete u[id]; patch.up = u;
        if (refund === '1') patch.sp = (tc.sp || 0) + (sk ? skillPrice(sk) : 0) + up * Math.max(1, B.MECHANICS[sk?.mechanic]?.cost || 1); }
      await ctx.db.set(col, key(tid), patch);
      ctx.logger.scope('admin').info(`${i.user.username} (${uid}) убрал навык ${val} у ${tid}${refund === '1' ? ' с возвратом очков' : ''}`);
      await ctx.hooks.emit('admin:skill-removed', { by: uid, target: tid, skill: val });
      tc = { ...tc, ...patch };
      return i.update(await userSkillsScreen(ctx, uid, tid, tc, '✅ Навык убран.'));
    }
    if (action === 'utr') { // выбран навык: подтверждение
      const val = i.values[0], own = S.owned(ctx.store, tc), name = val.startsWith('s') ? (ctx.store.getSkill((tc.race?.slots || [])[Number(val.slice(1))])?.name || 'слот') : (ctx.store.getSkill(val.slice(2))?.name || val.slice(2));
      const learnedOne = val.startsWith('l');
      return i.update({ content: '', embeds: [new EmbedBuilder().setColor(0xed4245).setTitle(`Убрать «${name}»?`).setDescription(`Игрок: <@${tid}> (${tc.name}).\n${learnedOne ? 'Это выученный навык: можно вернуть очки (цена навыка и прокачки).' : 'Это навык из слота расы: слот станет NULL (очки бюджета расы освободятся).'}`)],
        components: [new ActionRowBuilder().addComponents(btn(`skill:utd:${uid}:${tid}.${val}.0`, '🗑 Убрать', ButtonStyle.Danger), ...(learnedOne ? [btn(`skill:utd:${uid}:${tid}.${val}.1`, '↩ Убрать и вернуть очки', ButtonStyle.Primary)] : []), btn(`skill:utu2:${uid}:${tid}`, '← Назад'))] });
    }
    return i.update(await userSkillsScreen(ctx, uid, tid, tc));
  }
  if (action === 'utu2') { const tdoc = await ctx.db.get(col, key(String(arg))); return tdoc ? i.update(await userSkillsScreen(ctx, uid, String(arg), tdoc.data)) : i.reply({ content: 'Персонаж не найден.', flags: EPH }); }

  if (action === 'fill') {
    const left = budgetLeft(ctx, char, res);
    if (left <= 0) return i.reply({ content: 'Бюджет расы исчерпан: освободите очки («➖ Убрать»).', flags: EPH });
    const free = Array.from({ length: B.MAX_SLOTS }, (_, n) => res[n] || { slot: n, skill: null }).filter(r => !r.skill);
    if (!free.length) return i.reply({ content: 'Все слоты заняты.', flags: EPH });
    if (free.length === 1) return fillStep(i, ctx, char, free[0].slot);
    return i.update({ content: 'Какой слот заполнить?', embeds: [], components: [slotMenu(`skill:sfill:${uid}`, 'Свободный слот', free), backRow(uid)] });
  }
  if (action === 'sfill') return fillStep(i, ctx, char, Number(i.values[0]));

  if (action === 'pick') { // стандартный навык в NULL-слот (без ИИ)
    const rc = char.race || {}, slot = Number(arg), sk = ctx.store.getSkill(i.values[0]);
    const left = budgetLeft(ctx, char, res);
    if (!sk || sk.authorId) return i.update({ content: 'Этот навык больше недоступен.', embeds: [], components: [] });
    if (res[slot]?.skill) return i.update({ content: 'Слот уже занят.', embeds: [], components: [] });
    if (sk.cost > left || B.rarityRank(B.rarityOf(sk)) > B.rarityRank(B.LIM.nullFillRarity)) return i.update({ content: 'Навык не проходит по бюджету или редкости.', embeds: [], components: [] });
    const slots = [...(rc.slots || [])]; while (slots.length <= slot) slots.push(null);
    slots[slot] = sk.id;
    await ctx.db.set(col, key(uid), { race: { ...rc, slots } });
    await ctx.hooks.emit('skill:assigned', { userId: uid, skillId: sk.id, slot });
    return i.update(await panel(ctx, i.user, { ...char, race: { ...rc, slots } }));
  }

  if (action === 'idea') {
    if (!ctx.ai.available()) return i.reply({ content: '⛔ Все ИИ сейчас недоступны.', flags: EPH });
    const m = new ModalBuilder().setCustomId(`skill:midea:${uid}:${arg}`).setTitle(`Идея навыка для слота ${Number(arg) + 1}`);
    m.addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('idea').setLabel('Опишите навык (до 300 символов)').setStyle(TextInputStyle.Paragraph).setMaxLength(300).setRequired(true)));
    return i.showModal(m);
  }

  if (action === 'regen') { // пересоздать эффекты своей расы по её описанию
    if (!char.race?.text) return i.reply({ content: 'Нет описания расы.', flags: EPH });
    if (!ctx.ai.available()) return i.reply({ content: '⛔ Все ИИ сейчас недоступны. Повторите позже.', flags: EPH });
    await i.deferReply({ flags: EPH });
    try { const p = await ctx.race.proposeRace(uid, char.race.text, { authorName: i.user.username, meta: metaOf(i) }); return i.editReply(ui.proposalMessage(p, uid, undefined, { aiOk: ctx.ai.available() })); }
    catch (err) { ctx.logger.scope('skill').warn(err.message); return i.editReply({ content: `⚠️ ${friendly(err)}` }); }
  }

  // --- «Принять / Отложить» для предложений расы и навыка ---
  const pend = ctx.cache.get('pending:' + uid);
  if (!pend) return i.update({ content: '⌛ Предложение устарело. Получить новое: /skill → «Пересоздать расу».', embeds: [], components: [] });
  const race = char.race || {};

  if (action === 'retry') { // отложить: уточнить формулировку и повторить попытку
    if (pend.type !== 'race') return i.reply({ content: 'Для навыка используйте «Заполнить NULL» → идея.', flags: EPH });
    if (!ctx.ai.available()) return i.reply({ content: '⛔ Все ИИ сейчас недоступны, повтор невозможен.', flags: EPH });
    const m = new ModalBuilder().setCustomId(`skill:retry:${uid}`).setTitle('Уточните описание расы');
    m.addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('text').setLabel(`Точная формулировка (до ${ctx.config.limits.textMax} символов)`)
      .setStyle(TextInputStyle.Paragraph).setMaxLength(ctx.config.limits.textMax).setRequired(true).setValue((pend.text || race.text || '').slice(0, ctx.config.limits.textMax))));
    return i.showModal(m);
  }
  if (action === 'decline') {
    ctx.cache.del('pending:' + uid);
    if (pend.type === 'race') await ctx.db.set(col, key(uid), { race: { ...race, status: 'declined' } });
    await ctx.hooks.emit('race:declined', { userId: uid, type: pend.type });
    return i.update({ content: '❌ Отклонено. Новый вариант: /skill → «Пересоздать расу».', embeds: [], components: [] });
  }

  await i.deferUpdate();
  const p = pend.proposal; const author = { id: uid, name: i.user.username };
  if (pend.type === 'race') {
    let tplId = p.templateId, stats = p.stats, slots; const name = p.name || race.name;
    const tpl = tplId ? ctx.store.getRace(tplId) : null;
    if (tpl) { stats = tpl.stats || {}; slots = (tpl.skills || []).map(id => (id && ctx.store.getSkill(id) ? id : null)); ctx.store.touchRace(tplId); }
    else {
      slots = []; for (const s of p.slots) slots.push(s ? ctx.skills.create(author, s).id : null);
      tplId = ctx.store.addRace({ name, text: pend.text, summary: p.summary, stats, skills: slots, authorId: uid, authorName: author.name }).id;
    }
    await ctx.db.set(col, key(uid), { race: { custom: true, templateId: tplId, name, text: pend.text || race.text, status: 'accepted', stats, slots, summary: p.summary } });
  } else { // fill: идея для ИИ
    const s = p.slots[0];
    if (!s) { ctx.cache.del('pending:' + uid); return i.editReply({ content: '⬜ Навык оказался слишком сильным для остатка бюджета: слот остаётся NULL. Попробуйте другую идею.', embeds: [], components: [] }); }
    const slots = [...(race.slots || [])];
    while (slots.length <= pend.slot) slots.push(null);
    if (slots[pend.slot] && ctx.store.getSkill(slots[pend.slot])) return i.editReply({ content: 'Слот уже занят.', embeds: [], components: [] });
    slots[pend.slot] = ctx.skills.create(author, s).id;
    await ctx.db.set(col, key(uid), { race: { ...race, slots } });
  }
  ctx.cache.del('pending:' + uid);
  await ctx.hooks.emit('race:accepted', { userId: uid, type: pend.type });
  return i.editReply({ content: '✅ Принято! Смотрите /profile и /skill.', embeds: i.message.embeds, components: [] });
}

// Окна ввода
async function handleModal(i, ctx) {
  const [, action, uid, arg] = i.customId.split(':');
  if (uid !== i.user.id) return i.reply({ content: 'Нельзя.', flags: EPH });
  const admin = ctx.config.isAdmin(uid);
  const log = ctx.logger.scope('skill');

  if (['retry', 'midea', 'manew', 'maregen', 'mitem', 'mitemadm'].includes(action) && !ctx.ai.available()) return noAi(i);
  if (action === 'mitem' || action === 'mitemadm') {
    if (action === 'mitemadm' && !admin) return i.reply({ content: 'Только для админов.', flags: EPH });
    const doc = await ctx.db.get(ctx.config.charCollection, key(uid));
    if (!doc && action === 'mitem') return i.reply({ content: 'Нет персонажа.', flags: EPH });
    await i.deferReply({ flags: EPH });
    try {
      const p = await ctx.itemgen.propose(uid, i.fields.getTextInputValue('idea'), { admin: action === 'mitemadm', authorName: i.user.username });
      if (action === 'mitemadm') {
        const it = ctx.store.addItem({ ...p.item, authorId: uid, authorName: i.user.username, generated: true });
        log.info(`админ ${i.user.username} создал предмет ${it.id} «${it.name}»`, { admin: uid, item: it });
        return i.editReply({ content: `➕ Создан \`${it.id}\`:\n${itemLine(ctx, it)}${p.notes.length ? '\n⚠️ ' + p.notes.join('\n⚠️ ') : ''}\nВыдать игроку: /admin → «🎁 Выдача».` });
      }
      ctx.cache.set('pitem:' + uid, p, 30 * 60_000);
      return i.editReply(itemProposal(ctx, uid, p, doc.data.gold || 0));
    } catch (err) { log.warn(err.message); return i.editReply({ content: `⚠️ ${friendly(err)}` }); }
  }
  if (action === 'retry') { // уточнённое описание расы
    const text = i.fields.getTextInputValue('text');
    if (i.isFromMessage()) await i.deferUpdate(); else await i.deferReply({ flags: EPH });
    try {
      const p = await ctx.race.proposeRace(uid, text, { authorName: i.user.username, meta: metaOf(i) });
      await ctx.db.set(ctx.config.charCollection, key(uid), { race: { custom: true, name: p.name, text: ctx.cache.get('pending:' + uid)?.text || text, status: 'proposed', summary: p.summary } });
      return i.editReply(ui.proposalMessage(p, uid, undefined, { aiOk: ctx.ai.available() }));
    } catch (err) { log.warn(err.message); return i.followUp({ content: `⚠️ ${friendly(err)}`, flags: EPH }); }
  }

  if (action === 'midea') { // идея навыка для NULL-слота
    const doc = await ctx.db.get(ctx.config.charCollection, key(uid));
    if (!doc) return i.reply({ content: 'Нет персонажа.', flags: EPH });
    const res = await ctx.skills.resolveSlots(uid, doc.data);
    const left = budgetLeft(ctx, doc.data, res);
    await i.deferReply();
    try {
      const p = await ctx.race.proposeSkill(uid, i.fields.getTextInputValue('idea'), left, Number(arg), { authorName: i.user.username, meta: metaOf(i) });
      return i.editReply(ui.proposalMessage(p, uid, `🛠 Новый навык в слот ${Number(arg) + 1} (остаток бюджета: ${left})`, { aiOk: true }));
    } catch (err) { log.warn(err.message); return i.editReply({ content: `⚠️ ${friendly(err)}` }); }
  }

  // --- админ ---
  if (!['madel', 'manew', 'maregen'].includes(action)) return;
  if (!admin) return i.reply({ content: 'Только для админов.', flags: EPH });
  if (action === 'madel') {
    const id = i.fields.getTextInputValue('id').trim();
    const sk = ctx.store.getSkill(id);
    if (!sk) return i.reply({ content: `Навык «${id}» не найден.`, flags: EPH });
    ctx.store.removeSkill(id);
    log.info(`админ ${i.user.username} удалил навык ${id} «${sk.name}»`, { admin: uid, skill: sk });
    await ctx.hooks.emit('skill:removed', { id, by: uid });
    return i.reply({ content: `🗑 Навык «${sk.name}» (\`${id}\`) удалён. Слоты игроков с этим id теперь показывают NULL; вернёте навык с тем же id — снова заработают.`, flags: EPH });
  }
  await i.deferReply({ flags: EPH });
  try {
    if (action === 'manew') {
      const idea = i.fields.getTextInputValue('idea');
      const { skill, notes } = await ctx.race.generateSkill(idea);
      const doc = ctx.store.addSkill({ ...fieldsOf(skill), generated: true, authorName: i.user.username, createdBy: uid });
      log.info(`админ ${i.user.username} создал навык ${doc.id} «${doc.name}»`, { admin: uid, idea, skill: doc });
      return i.editReply({ content: `➕ Создан \`${doc.id}\`:\n${ui.skillLine(doc)}${notes.length ? '\n⚠️ ' + notes.join('\n⚠️ ') : ''}` });
    }
    const id = i.fields.getTextInputValue('id').trim(), idea = i.fields.getTextInputValue('idea');
    if (!ctx.store.getSkill(id)) return i.editReply({ content: `Навык «${id}» не найден.` });
    const { skill, notes } = await ctx.race.generateSkill(idea);
    const doc = ctx.store.updateSkill(id, { ...fieldsOf(skill), generated: true });
    log.info(`админ ${i.user.username} регенерировал навык ${id} «${doc.name}»`, { admin: uid, idea, skill: doc });
    return i.editReply({ content: `🔄 Обновлён \`${id}\`:\n${ui.skillLine(doc)}${notes.length ? '\n⚠️ ' + notes.join('\n⚠️ ') : ''}` });
  } catch (err) { log.warn(err.message); return i.editReply({ content: `⚠️ ${friendly(err)}` }); }
}

module.exports = { data, execute, handleComponent, handleModal };
