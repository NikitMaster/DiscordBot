'use strict';
// Заявки админам: ИИ ответил не в формате -> всем админам в ЛС приходит запрос с сырым ответом.
// Админ может исправить ответ ИИ, повторить запрос с правкой текста игрока или отклонить. Решение уходит игроку.
const crypto = require('crypto');
const { parseJson } = require('./agent');

const TTL = 24 * 60 * 60 * 1000;
const key = id => `case:${id}`;
const charKey = id => `char:${id}`;

function metaOf(i) {
  return { username: i.user.username, guild: i.guildId ? { id: i.guildId, name: i.guild?.name || '?' } : null, channelId: i.channelId, interaction: i };
}

async function open(ctx, p) {
  const log = ctx.logger.scope('escalate');
  const ui = require('./ui');
  const c = { ...p, id: crypto.randomBytes(3).toString('hex'), status: 'open', createdAt: Date.now(), dms: [] };
  ctx.cache.set(key(c.id), c, TTL);
  const payload = ui.caseMessage(c);
  for (const adminId of ctx.config.allAdmins) {
    try { const u = await ctx.client.users.fetch(adminId); c.dms.push(await u.send(payload)); }
    catch (e) { log.warn(`заявка ${c.id}: не отправил админу ${adminId} (закрыты ЛС?): ${e.message}`); }
  }
  log.warn(`заявка #${c.id}: ИИ ответил не в формате · ${c.meta?.username || c.authorName} (${c.userId}) · ${c.meta?.guild ? `${c.meta.guild.name} (${c.meta.guild.id})` : 'ЛС'} · админам доставлено ${c.dms.length}`,
    { case: c.id, mode: c.mode, finish: c.finish, text: c.text, response: String(c.raw).slice(0, 1500), delivered: c.dms.length });
  p.caseId = c.id;
  return c;
}

const get = (ctx, id) => ctx.cache.get(key(id)) || null;

// Доставка игроку: ответ в канале (пока жив токен), иначе ЛС, иначе сообщение в канал с упоминанием
async function deliver(ctx, c, payload) {
  const i = c.meta?.interaction;
  if (i && Date.now() - i.createdTimestamp < 14 * 60_000) { try { await i.followUp(payload); return 'в канале'; } catch { /* токен недействителен */ } }
  try { const u = await ctx.client.users.fetch(c.userId); await u.send(payload); return 'в личные сообщения игрока'; } catch { /* ЛС закрыты */ }
  try { const ch = await ctx.client.channels.fetch(c.meta?.channelId); await ch.send({ ...payload, content: `<@${c.userId}> ${payload.content || ''}` }); return 'в канал'; } catch { /* нет доступа */ }
  return null;
}

async function close(ctx, c, admin, note) {
  c.status = 'resolved'; c.by = admin.username;
  for (const m of c.dms) m.edit({ content: `✅ Заявка #${c.id} обработана: **${admin.username}** — ${note}`, components: [] }).catch(() => {});
}

// Игрок -> проверка предложения -> в ожидание его решения + запись статуса расы
async function present(ctx, c, p, intro) {
  const ui = require('./ui');
  ctx.race.adopt(c.userId, p, c.text, c.mode === 'skill' ? { slot: c.slot } : {});
  if (c.mode === 'race') {
    const doc = await ctx.db.get(ctx.config.charCollection, charKey(c.userId));
    if (doc?.data.race?.custom) await ctx.db.set(ctx.config.charCollection, charKey(c.userId), { race: { ...doc.data.race, name: p.name, status: 'proposed', summary: p.summary } });
  }
  const title = c.mode === 'skill' ? `🛠 Новый навык в слот ${c.slot + 1} (остаток бюджета: ${c.budget})` : undefined;
  return deliver(ctx, c, { ...ui.proposalMessage(p, c.userId, title, { aiOk: ctx.ai.available() }), content: intro });
}

// Админ вставил исправленный ответ ИИ
async function fix(ctx, c, rawText, admin) {
  const f = parseJson(rawText);
  if (!f) return { ok: false, error: 'Не удалось разобрать JSON. Проверьте скобки и кавычки и отправьте ещё раз.' };
  const p = c.mode === 'skill' ? ctx.race.buildSkillProposal(f, c.budget) : ctx.race.buildRaceProposal(f, c.text, c.authorName);
  const where = await present(ctx, c, p, `✏️ Администратор **${admin.username}** подправил вариант ИИ (заявка #${c.id}). Решение за вами:`);
  await close(ctx, c, admin, 'исправил ответ ИИ');
  await ctx.hooks.emit('case:resolved', { id: c.id, by: admin.username, how: 'fix' });
  return { ok: true, where };
}

// Админ поправил текст игрока и повторил запрос (без кулдауна)
async function retry(ctx, c, text, admin) {
  try {
    const opts = { authorName: c.authorName, meta: c.meta, bypassCooldown: true };
    const p = c.mode === 'skill' ? await ctx.race.proposeSkill(c.userId, text, c.budget, c.slot, opts) : await ctx.race.proposeRace(c.userId, text, opts);
    const where = await present(ctx, c, p, `🔁 Администратор **${admin.username}** повторил запрос с правкой (заявка #${c.id}). Решение за вами:`);
    await close(ctx, c, admin, 'повторил запрос');
    await ctx.hooks.emit('case:resolved', { id: c.id, by: admin.username, how: 'retry' });
    return { ok: true, where };
  } catch (err) {
    if (err.caseId) { await close(ctx, c, admin, `повтор не удался, новая заявка #${err.caseId}`); return { ok: false, error: `ИИ снова ответил неверно. Создана новая заявка #${err.caseId}.` }; }
    return { ok: false, error: err.message };
  }
}

async function deny(ctx, c, admin) {
  await deliver(ctx, c, { content: `❌ Администратор отклонил заявку #${c.id}. Опишите расу или навык иначе и попробуйте снова.` });
  await close(ctx, c, admin, 'отклонил');
  await ctx.hooks.emit('case:resolved', { id: c.id, by: admin.username, how: 'deny' });
}

module.exports = { metaOf, open, get, fix, retry, deny, deliver };
