'use strict';
const {
  MessageFlags, UserSelectMenuBuilder, SlashCommandBuilder, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder, ModalBuilder, TextInputBuilder, TextInputStyle,
} = require('discord.js');
const registry = require('../core/registry');
const B = require('../services/balance');
const pager = require('../services/pager');
const esc = require('../services/escalation');

const EPH = MessageFlags.Ephemeral;
const data = new SlashCommandBuilder().setName('admin').setDescription('Панель управления ботом (только админы)').setDefaultMemberPermissions(0);
const adminOnly = true;

const SECTIONS = [['main', '🏠 Главная'], ['ai', '🤖 ИИ'], ['logs', '📜 Логи'], ['skills', '✨ Навыки (data)'], ['cmds', '🧩 Команды'], ['db', '🗄 БД'], ['give', '🎁 Выдача'], ['notify', '🔔 Оповещения'], ['admins', '👥 Админы']];
const ICON = { ok: '🟢', down: '🔴', unknown: '⚪', disabled: '⛔', recheck: '🟡' };
const LEVELS = ['debug', 'info', 'warn', 'error'];
const btn = (id, label, style = ButtonStyle.Secondary, disabled = false) => new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style).setDisabled(disabled);
const row = (...c) => new ActionRowBuilder().addComponents(...c);
const navRow = cur => row(new StringSelectMenuBuilder().setCustomId('admin:nav').setPlaceholder('Раздел')
  .addOptions(SECTIONS.map(([v, l]) => ({ label: l, value: v, default: v === cur }))));
const trunc = (s, n) => (String(s).length > n ? String(s).slice(0, n - 1) + '…' : String(s));
const onoff = v => (v ? '🟢 вкл' : '⚪ выкл');

async function statusEmbed(ctx) {
  const db = await ctx.db.ping();
  const up = Math.floor(process.uptime()), c = ctx.cache.stats(), ai = ctx.ai.status();
  return new EmbedBuilder().setTitle('Статус бота').setColor(db.ok ? 0x57f287 : 0xed4245).addFields(
    { name: 'Бот', value: `аптайм ${Math.floor(up / 3600)}ч ${Math.floor(up % 3600 / 60)}м\nпинг Discord ${ctx.client.ws.ping} мс\nсерверов ${ctx.client.guilds.cache.size}`, inline: true },
    { name: 'БД', value: db.ok ? `🟢 жива, ${db.ms} мс` : `🔴 не отвечает${db.error ? `\n${db.error}` : ''}`, inline: true },
    { name: 'ИИ', value: ai.length ? `живых ${ai.filter(x => x.state === 'ok').length} из ${ai.length}\nсейчас: ${ctx.ai.current || '—'}` : 'не настроен', inline: true },
    { name: 'Кэш', value: `записей ${c.size}, попаданий ${c.hits}, промахов ${c.misses}`, inline: true },
    { name: 'Ядро', value: `команд ${ctx.commands.size}, слушателей хуков ${ctx.hooks.count()}`, inline: true },
    { name: 'data/', value: `навыков ${ctx.store.listSkills().length}, предметов ${ctx.store.listItems().length}, рас сообщества ${ctx.store.listCustom(1000).length}`, inline: true },
  );
}

// Состояние раздела «Выдача» на каждого админа (в кэше, 15 минут)
function giveState(ctx, adminId) {
  const k = 'give:' + adminId;
  let st = ctx.cache.get(k);
  if (!st) { st = { item: null, qty: 1, target: adminId, page: 0 }; ctx.cache.set(k, st, 15 * 60_000); }
  return st;
}
// Рендер раздела: { embeds, components, content }
async function render(ctx, section, arg = {}) {
  const page = arg.page || 0;
  if (section === 'ai') {
    const all = ctx.ai.status();
    const pg = pager.paginate(all, page);
    const lines = pg.items.map(r => `${ICON[r.state]} \`${r.id}\`` + (r.state === 'ok' && r.ms ? ` · ${r.ms} мс` : '') + (r.cooldownSec ? ` · пауза ${r.cooldownSec} с` : '') + (r.err && r.state !== 'ok' ? `\n    ↳ ${trunc(r.err, 110)}` : ''));
    const e = new EmbedBuilder().setTitle(`ИИ-модели (${pg.total})`).setDescription(trunc(lines.join('\n') || 'ИИ не настроен: задайте PROVIDERS в .env и сделайте /reload.', 4000))
      .setFooter({ text: `Сейчас используется: ${ctx.ai.current || 'ещё не было запросов'}` });
    return { content: arg.note || '', embeds: [e], components: [navRow('ai'), pager.pagerButtons('admin:pg:ai', pg.page, pg.pages, [btn('admin:do:aicheck', '🔍 Проверить заново', ButtonStyle.Primary)])] };
  }
  if (section === 'logs') {
    const level = arg.level || 'info';
    const entries = ctx.logger.tail(500, { level }).reverse();
    const pg = pager.paginate(entries, page);
    const line = r => `${r.t.slice(11, 19)} ${r.lvl[0].toUpperCase()} [${r.scope}] ${r.msg}`;
    const text = pg.items.map(r => trunc(line(r), 118)).join('\n') || 'пусто';
    const e = new EmbedBuilder().setTitle(`Логи · от «${level}» · ${pg.total} записей`).setDescription('```\n' + trunc(text, 3900) + '\n```').setFooter({ text: 'Выберите запись в меню ниже, чтобы увидеть подробности (кто, где, промпт, ошибка)' });
    const comps = [navRow('logs'),
      row(new StringSelectMenuBuilder().setCustomId('admin:lvl').setPlaceholder('Уровень').addOptions(LEVELS.map(l => ({ label: `от ${l}`, value: l, default: l === level }))))];
    if (pg.items.length) comps.push(row(new StringSelectMenuBuilder().setCustomId('admin:logd').setPlaceholder('Подробности записи')
      .addOptions(pg.items.map(r => ({ label: trunc(`#${r.id} ${r.t.slice(11, 19)} ${r.msg}`, 100), value: String(r.id) })))));
    comps.push(pager.pagerButtons(`admin:pg:logs:${level}`, pg.page, pg.pages));
    return { content: arg.note || '', embeds: [e], components: comps };
  }
  if (section === 'give') {
    const st = giveState(ctx, arg.viewer || ctx.__viewer), RR = { common: 0, uncommon: 1, rare: 2, epic: 3, legendary: 4 };
    const all = ctx.store.listItems().sort((a, b) => (RR[a.rarity] ?? 0) - (RR[b.rarity] ?? 0) || a.name.localeCompare(b.name));
    const pg = pager.paginate(all, st.page, 25), it = st.item ? ctx.store.item(st.item) : null;
    const e = new EmbedBuilder().setColor(0x57f287).setTitle('🎁 Выдача предметов').setDescription(
      `**Предмет:** ${it ? `${it.name} (\`${it.id}\`) — ${ctx.itemgen.brief(it)}` : '_выберите из списка_'}\n**Количество:** ${st.qty}\n**Игрок:** <@${st.target}> (\`${st.target}\`)`)
      .setFooter({ text: `Предметов: ${all.length} · страница ${pg.page + 1}/${pg.pages}. Новые предметы создаются в /skill → Вещи.` });
    const comps = [navRow('give'),
      row(new StringSelectMenuBuilder().setCustomId('admin:gv:item').setPlaceholder('Предмет из списка').addOptions(pg.items.map(x => ({ label: trunc(x.name, 100), description: trunc(`${x.type} · ${ctx.itemgen.brief(x)}`, 100), value: x.id, default: x.id === st.item })))),
      row(new UserSelectMenuBuilder().setCustomId('admin:gv:user').setPlaceholder('Игрок (по умолчанию вы)').setMinValues(1).setMaxValues(1)),
      row(btn('admin:gv:q:-10', '−10'), btn('admin:gv:q:-5', '−5'), btn('admin:gv:q:-1', '−1'), btn('admin:gv:give', `🎁 Выдать ×${st.qty}`, ButtonStyle.Success, !it)),
      row(btn('admin:gv:q:1', '+1'), btn('admin:gv:q:5', '+5'), btn('admin:gv:q:10', '+10'), btn('admin:gv:p:' + (pg.page - 1), '◀', ButtonStyle.Secondary, pg.page <= 0), btn('admin:gv:p:' + (pg.page + 1), '▶', ButtonStyle.Secondary, pg.page >= pg.pages - 1))];
    return { content: arg.note || '', embeds: [e], components: comps };
  }
  if (section === 'skills') {
    const items = ctx.store.listSkills().sort((a, b) => a.cost - b.cost || a.name.localeCompare(b.name));
    const pg = pager.paginate(items, page);
    const lines = pg.items.map(s => `${s.exec ? '⚙️' : '·'} \`${s.id}\` **${s.name}** — ${B.RARITY_LABEL[B.rarityOf(s)]}, цена ${s.cost}${s.authorName ? ` · ${s.authorName}` : ''}${s.generated ? ' · ИИ' : ''}`);
    const e = new EmbedBuilder().setTitle(`Словарь навыков (${pg.total})`).setDescription(trunc(lines.join('\n') || 'пусто', 4000)).setFooter({ text: 'Правка: data/skills.json, затем «Перечитать». Создание и удаление — в /skill.' });
    return { content: arg.note || '', embeds: [e], components: [navRow('skills'), pager.pagerButtons('admin:pg:skills', pg.page, pg.pages, [btn('admin:do:storereload', '♻️ Перечитать data/', ButtonStyle.Primary)])] };
  }
  if (section === 'cmds') {
    const names = [...ctx.allCommands.keys()];
    const lines = [...names.map(n => `${ctx.disabled.has(n) ? '🔴 выключена' : '🟢 включена'} · /${n}`), '🟢 включена · /reload (ядро)'];
    const toggle = names.filter(n => n !== 'admin').slice(0, 25);
    const comps = [navRow('cmds')];
    if (toggle.length) comps.push(row(new StringSelectMenuBuilder().setCustomId('admin:cmd').setPlaceholder('Переключить команду')
      .addOptions(toggle.map(n => ({ label: `/${n}`, value: n, description: ctx.disabled.has(n) ? 'сейчас выключена — включить' : 'сейчас включена — выключить' })))));
    return { content: arg.note || '', embeds: [new EmbedBuilder().setTitle('Команды').setDescription(lines.join('\n')).setFooter({ text: 'admin и reload отключить нельзя' })], components: comps };
  }
  if (section === 'db') {
    const e = new EmbedBuilder().setTitle('База данных').setDescription(`Адрес: \`${ctx.config.dbUrl}\`\nКоллекция персонажей: \`${ctx.config.charCollection}\`\n\nКаждая запись хранит версию (\`_v\`) и 3 последних снимка. Ключ персонажа: \`char:<discord id>\`.`);
    return { content: arg.note || '', embeds: [e], components: [navRow('db'), row(btn('admin:modal:dbh', '📜 История документа'), btn('admin:modal:dbr', '⏪ Откатить документ', ButtonStyle.Danger))] };
  }
  if (section === 'notify') {
    const ch = ctx.settings.channel();
    const e = new EmbedBuilder().setTitle('Оповещения').setDescription(
      `Канал: ${ch ? `<#${ch}> (\`${ch}\`)` : '**не задан** — ничего не отправляется'}\n` +
      `Сообщение о запуске: ${onoff(ctx.settings.get('notifyStart'))}\nСообщение о выключении: ${onoff(ctx.settings.get('notifyStop'))}\nТревоги ИИ (провайдер упал/ожил): ${onoff(ctx.settings.get('alerts'))}`);
    return { content: arg.note || '', embeds: [e], components: [navRow('notify'), row(
      btn('admin:do:tstart', `Запуск: ${ctx.settings.get('notifyStart') ? 'вкл' : 'выкл'}`), btn('admin:do:tstop', `Выключение: ${ctx.settings.get('notifyStop') ? 'вкл' : 'выкл'}`),
      btn('admin:do:talerts', `Тревоги: ${ctx.settings.get('alerts') ? 'вкл' : 'выкл'}`), btn('admin:modal:channel', '📍 Канал', ButtonStyle.Primary))] };
  }
  if (section === 'admins') {
    const owners = ctx.config.adminIds, extra = ctx.settings.admins().filter(id => !owners.includes(id));
    const lines = [...owners.map(id => `👑 <@${id}> \`${id}\` — владелец (ADMIN_IDS в .env)`), ...extra.map(id => `🛡 <@${id}> \`${id}\``)];
    const owner = ctx.config.isOwner(arg.viewer);
    const e = new EmbedBuilder().setTitle(`Админы (${lines.length})`).setDescription(lines.join('\n') || 'нет')
      .setFooter({ text: 'Заявки об ошибках ИИ приходят в ЛС всем админам. Список меняют только владельцы.' });
    return { content: arg.note || '', embeds: [e], components: [navRow('admins'), row(btn('admin:modal:addadm', '➕ Добавить', ButtonStyle.Success, !owner), btn('admin:modal:remadm', '➖ Убрать', ButtonStyle.Danger, !owner || !extra.length))] };
  }
  // main
  return { content: arg.note || '', embeds: [await statusEmbed(ctx)], components: [navRow('main'), row(btn('admin:do:refresh', '🔄 Обновить'), btn('admin:do:reload', '♻️ Перезагрузить всё', ButtonStyle.Primary), btn('admin:modal:give', '⭐ Уровень / предмет по ID'))] };
}

const deny = i => i.reply({ content: 'Только для админов (ADMIN_IDS).', flags: EPH });

async function execute(i, ctx) {
  if (!ctx.config.isAdmin(i.user.id)) return deny(i);
  await i.deferReply({ flags: EPH });
  return i.editReply(await render(ctx, 'main'));
}

function logDetail(e) {
  const out = [`#${e.id} ${e.t} ${e.lvl.toUpperCase()} [${e.scope}]`, e.msg];
  const m = e.meta || {};
  for (const [k, v] of Object.entries(m)) {
    if (k === 'prompt' && Array.isArray(v)) out.push('--- промпт', ...v.map(x => `[${x.role}] ${x.content}`));
    else if (k === 'stack') out.push('--- стек', String(v));
    else out.push(`${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`);
  }
  return out.join('\n');
}

async function handleComponent(i, ctx) {
  if (!ctx.config.isAdmin(i.user.id)) return deny(i);
  const parts = i.customId.split(':'); const kind = parts[1];

  if (kind === 'nav') return i.update(await render(ctx, i.values[0], { viewer: i.user.id }));
  if (kind === 'gv') { // выдача: admin:gv:<item|user|q|p|give>[:значение]
    const st = giveState(ctx, i.user.id), act = parts[2];
    if (act === 'item') st.item = i.values[0];
    else if (act === 'user') st.target = i.values[0];
    else if (act === 'q') st.qty = Math.max(1, Math.min(999, st.qty + Number(parts[3])));
    else if (act === 'p') st.page = Math.max(0, Number(parts[3]) || 0);
    else if (act === 'give') {
      const it = ctx.store.item(st.item); if (!it) return i.reply({ content: 'Выберите предмет.', flags: EPH });
      await i.deferUpdate();
      const doc = await ctx.db.get(ctx.config.charCollection, `char:${st.target}`);
      if (!doc) return i.editReply(await render(ctx, 'give', { viewer: i.user.id, note: `⚠️ У <@${st.target}> нет персонажа.` }));
      const inv = require('../services/inventory'), view = { inventory: JSON.parse(JSON.stringify(doc.data.inventory || [])) };
      if (!inv.add(view, it.id, st.qty)) return i.editReply(await render(ctx, 'give', { viewer: i.user.id, note: '⚠️ Инвентарь игрока полон.' }));
      await ctx.db.set(ctx.config.charCollection, `char:${st.target}`, { inventory: inv.compact(view.inventory) });
      ctx.logger.scope('admin').info(`${i.user.username} (${i.user.id}) выдал ${st.target}: ${it.name} ×${st.qty}`);
      await ctx.hooks.emit('admin:give', { by: i.user.id, to: st.target, item: it.id, qty: st.qty });
      return i.editReply(await render(ctx, 'give', { viewer: i.user.id, note: `✅ Выдано: ${it.name} ×${st.qty} → <@${st.target}>` }));
    }
    return i.update(await render(ctx, 'give', { viewer: i.user.id }));
  }
  if (kind === 'pg') {
    const section = parts[2];
    if (section === 'logs') return i.update(await render(ctx, 'logs', { level: parts[3], page: Number(parts[4]) || 0 }));
    return i.update(await render(ctx, section, { page: Number(parts[3]) || 0 }));
  }
  if (kind === 'lvl') return i.update(await render(ctx, 'logs', { level: i.values[0] }));
  if (kind === 'logd') {
    const e = ctx.logger.get(i.values[0]);
    if (!e) return i.reply({ content: 'Запись уже вытеснена из буфера (хранятся последние 500). Полный журнал: logs/bot.log.', flags: EPH });
    return i.reply({ content: '```\n' + trunc(logDetail(e), 1900) + '\n```', flags: EPH });
  }
  if (kind === 'cmd') {
    const name = i.values[0];
    if (!ctx.allCommands.has(name) || name === 'admin') return i.reply({ content: 'Нельзя.', flags: EPH });
    if (ctx.disabled.has(name)) ctx.disabled.delete(name); else ctx.disabled.add(name);
    registry.saveDisabled(ctx.disabled);
    await i.deferUpdate();
    await registry.reloadAll(ctx);
    return i.editReply(await render(ctx, 'cmds', { note: `${ctx.disabled.has(name) ? '🔴 выключена' : '🟢 включена'}: /${name}` }));
  }
  if (kind === 'esc') { // кнопки заявки из ЛС: admin:esc:<fix|retry|deny>:<id>
    const act = parts[2], c = esc.get(ctx, parts[3]);
    if (!c) return i.reply({ content: 'Заявка устарела (хранятся 24 часа) или бот перезапускался.', flags: EPH });
    if (c.status !== 'open') return i.reply({ content: `Уже обработано: ${c.by}.`, flags: EPH });
    if (act === 'deny') { await i.deferReply({ flags: EPH }); await esc.deny(ctx, c, i.user); return i.editReply('❌ Отклонено, игрок уведомлён.'); }
    const m = new ModalBuilder().setCustomId(`admin:m:esc${act}:${c.id}`);
    if (act === 'fix') m.setTitle(`Заявка #${c.id}: ответ ИИ`).addComponents(row(new TextInputBuilder().setCustomId('raw').setLabel('Исправьте JSON ответа ИИ').setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(4000).setValue(String(c.raw || '').slice(0, 4000) || '{}')));
    else m.setTitle(`Заявка #${c.id}: текст игрока`).addComponents(row(new TextInputBuilder().setCustomId('text').setLabel('Поправьте описание игрока').setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(ctx.config.limits.textMax).setValue(String(c.text || '').slice(0, ctx.config.limits.textMax))));
    return i.showModal(m);
  }
  if (kind === 'modal') {
    const k = parts[2];
    if ((k === 'addadm' || k === 'remadm') && !ctx.config.isOwner(i.user.id)) return i.reply({ content: 'Список админов меняют только владельцы (ADMIN_IDS в .env).', flags: EPH });
    const field = (id, label, style = TextInputStyle.Short, required = true, ph = '') => row(new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(style).setRequired(required).setPlaceholder(ph));
    const m = new ModalBuilder().setCustomId(`admin:m:${k}`);
    if (k === 'channel') m.setTitle('Канал уведомлений').addComponents(field('id', 'ID канала (пусто = выключить, env = из .env)', TextInputStyle.Short, false));
    if (k === 'dbh') m.setTitle('История документа').addComponents(field('key', 'Ключ, например char:758633748807155722'), field('col', `Коллекция (по умолчанию ${ctx.config.charCollection})`, TextInputStyle.Short, false));
    if (k === 'give') m.setTitle('Выдать предмет / уровень').addComponents(field('uid', 'Discord ID игрока (пусто = вы)', TextInputStyle.Short, false), field('item', 'ID предмета (data/items.json), можно пусто', TextInputStyle.Short, false), field('qty', 'Количество (по умолчанию 1)', TextInputStyle.Short, false), field('level', 'Установить уровень (необязательно)', TextInputStyle.Short, false));
    if (k === 'addadm') m.setTitle('Добавить админа').addComponents(field('id', 'Discord ID пользователя'));
    if (k === 'remadm') m.setTitle('Убрать админа').addComponents(field('id', 'Discord ID пользователя'));
    if (k === 'dbr') m.setTitle('Откат документа').addComponents(field('key', 'Ключ документа'), field('ver', 'Версия для отката (число)'), field('col', `Коллекция (по умолчанию ${ctx.config.charCollection})`, TextInputStyle.Short, false));
    return i.showModal(m);
  }
  if (kind === 'do') {
    const act = parts[2];
    if (act === 'refresh') return i.update(await render(ctx, 'main'));
    if (act === 'tstart' || act === 'tstop' || act === 'talerts') {
      const k = { tstart: 'notifyStart', tstop: 'notifyStop', talerts: 'alerts' }[act];
      ctx.settings.set(k, !ctx.settings.get(k));
      return i.update(await render(ctx, 'notify'));
    }
    await i.deferUpdate();
    if (act === 'reload') {
      const r = await registry.reloadAll(ctx);
      const st = r.store ? (r.store.error ? ` · ⚠️ data/: ${r.store.error}` : ` · навыков ${r.store.skills}`) : '';
      return i.editReply(await render(ctx, 'main', { note: `♻️ Перезагружено: .env (${r.vars}), команд ${r.cmds}, хуков ${r.hooks}${st}` }));
    }
    if (act === 'aicheck') { await ctx.ai.check(); return i.editReply(await render(ctx, 'ai', { note: '🔍 Проверка завершена' })); }
    if (act === 'storereload') {
      try { const r = ctx.store.reload(); await ctx.hooks.emit('store:reloaded', r); return i.editReply(await render(ctx, 'skills', { note: `♻️ data/: навыков ${r.skills}, рас ${r.baseRaces}+${r.customRaces}` })); }
      catch (e) { return i.editReply(await render(ctx, 'skills', { note: `⚠️ ${e.message} — оставлены прежние данные` })); }
    }
  }
}

async function handleModal(i, ctx) {
  if (!ctx.config.isAdmin(i.user.id)) return deny(i);
  const k = i.customId.split(':')[2], arg = i.customId.split(':')[3];
  const val = id => { try { return i.fields.getTextInputValue(id).trim(); } catch { return ''; } };

  if (k === 'channel') {
    const v = val('id');
    if (v.toLowerCase() === 'env') ctx.settings.set('channelId', null);
    else if (v === '') ctx.settings.set('channelId', '');
    else {
      if (!/^\d{15,25}$/.test(v)) return i.reply({ content: 'ID канала — это число из 17–20 цифр.', flags: EPH });
      const ch = await ctx.client.channels.fetch(v).catch(() => null);
      if (!ch?.send) return i.reply({ content: 'Не вижу такой канал или нет прав писать в него.', flags: EPH });
      ctx.settings.set('channelId', v);
    }
    await ctx.hooks.emit('settings:changed', { key: 'channelId' });
    return i.isFromMessage() ? i.update(await render(ctx, 'notify')) : i.reply({ ...(await render(ctx, 'notify')), flags: EPH });
  }
  if (k === 'escfix' || k === 'escretry') {
    const c = esc.get(ctx, arg);
    if (!c) return i.reply({ content: 'Заявка устарела.', flags: EPH });
    if (c.status !== 'open') return i.reply({ content: `Уже обработано: ${c.by}.`, flags: EPH });
    await i.deferReply({ flags: EPH });
    const r = k === 'escfix' ? await esc.fix(ctx, c, val('raw'), i.user) : await esc.retry(ctx, c, val('text'), i.user);
    return i.editReply(r.ok ? `✅ Отправлено игроку${r.where ? ` (${r.where})` : ' — но доставить не удалось: ЛС закрыты и канал недоступен'}.` : `⚠️ ${r.error}`);
  }
  if (k === 'addadm' || k === 'remadm') {
    if (!ctx.config.isOwner(i.user.id)) return i.reply({ content: 'Только владельцы.', flags: EPH });
    const id = val('id');
    if (!/^\d{15,25}$/.test(id)) return i.reply({ content: 'Discord ID — число из 17–20 цифр.', flags: EPH });
    let note;
    if (k === 'addadm') {
      const u = await ctx.client.users.fetch(id).catch(() => null);
      if (!u) return i.reply({ content: 'Не нашёл такого пользователя.', flags: EPH });
      if (ctx.config.isAdmin(id)) return i.reply({ content: `${u.username} уже админ.`, flags: EPH });
      ctx.settings.addAdmin(id); note = `🛡 ${u.username} добавлен в админы`;
      ctx.logger.scope('admin').info(`${i.user.username} (${i.user.id}) добавил админа ${u.username} (${id})`);
    } else {
      if (ctx.config.isOwner(id)) return i.reply({ content: 'Владельцев из .env убрать нельзя.', flags: EPH });
      if (!ctx.settings.admins().includes(id)) return i.reply({ content: 'Такого админа нет в списке.', flags: EPH });
      ctx.settings.removeAdmin(id); note = `➖ админ ${id} убран`;
      ctx.logger.scope('admin').info(`${i.user.username} (${i.user.id}) убрал админа ${id}`);
    }
    await ctx.hooks.emit('admins:changed', { by: i.user.id });
    const payload = await render(ctx, 'admins', { viewer: i.user.id, note });
    return i.isFromMessage() ? i.update(payload) : i.reply({ ...payload, flags: EPH });
  }
  if (k === 'give') {
    const uid = val('uid') || i.user.id, itemId = val('item'), qty = Math.max(1, Math.min(99, Number(val('qty')) || 1)), lvl = Number(val('level'));
    const doc = await ctx.db.get(ctx.config.charCollection, `char:${uid}`);
    if (!doc) return i.reply({ content: `У ${uid} нет персонажа.`, flags: EPH });
    if (itemId && !ctx.store.item(itemId)) return i.reply({ content: `Предмета «${itemId}» нет в data/items.json.`, flags: EPH });
    const patch = {}, notes = [];
    if (itemId) { const view = { inventory: JSON.parse(JSON.stringify(doc.data.inventory || [])) }; require('../services/inventory').add(view, itemId, qty); patch.inventory = require('../services/inventory').compact(view.inventory); notes.push(`${ctx.store.item(itemId).name} ×${qty}`); }
    if (Number.isInteger(lvl) && lvl >= 1) { patch.level = Math.min(lvl, 50); patch.xp = 0; const add = Math.max(0, patch.level - (doc.data.level || 1)) * (ctx.store.rules().levelUp?.points ?? 3); if (add) patch.sp = (doc.data.sp || 0) + add; notes.push(`уровень ${patch.level}${add ? `, +${add} очков расы` : ''}`); }
    if (!notes.length) return i.reply({ content: 'Нечего выдавать: укажите предмет или уровень.', flags: EPH });
    await ctx.db.set(ctx.config.charCollection, `char:${uid}`, patch);
    ctx.logger.scope('admin').info(`${i.user.username} (${i.user.id}) выдал ${uid}: ${notes.join(', ')}`);
    return i.reply({ content: `🎁 Игроку ${uid}: ${notes.join(', ')}`, flags: EPH });
  }
  const col = val('col') || ctx.config.charCollection, key = val('key');
  if (!key) return i.reply({ content: 'Нужен ключ документа.', flags: EPH });
  await i.deferReply({ flags: EPH });
  try {
    if (k === 'dbh') {
      const cur = await ctx.db.get(col, key);
      const h = await ctx.db.history(col, key);
      const rows = h.map(x => `v${x.v} — ${x.ts ? `<t:${Math.floor(x.ts / 1000)}:R>` : 'время неизвестно'}`);
      return i.editReply(`**${col}/${key}**: сейчас ${cur ? 'v' + (cur.data._v || 0) : 'нет документа'}\n` + (rows.join('\n') || 'история пуста'));
    }
    if (k === 'dbr') {
      const v = Number(val('ver'));
      if (!Number.isInteger(v) || v < 0) return i.editReply('Версия — целое число.');
      const r = await ctx.db.rollback(col, key, v);
      return i.editReply(`⏪ ${col}/${key} восстановлен из v${v}, новая версия v${r.version}`);
    }
  } catch (e) { ctx.logger.scope('admin').warn(e.message); return i.editReply(`⚠️ ${e.message}`); }
}

module.exports = { data, execute, handleComponent, handleModal, adminOnly };
