'use strict';
// Регистрация слэш-команд в Discord и полная горячая перезагрузка (без рестарта бота).
const fs = require('fs');
const path = require('path');
const { REST, Routes } = require('discord.js');
const loader = require('./loader');

const DISABLED_FILE = path.join(__dirname, '..', 'data', 'disabled.json');
const sleep = ms => new Promise(r => setTimeout(r, ms));

function loadDisabled() {
  try { return new Set(JSON.parse(fs.readFileSync(DISABLED_FILE, 'utf8'))); } catch { return new Set(); }
}
function saveDisabled(set) {
  fs.mkdirSync(path.dirname(DISABLED_FILE), { recursive: true });
  fs.writeFileSync(DISABLED_FILE, JSON.stringify([...set]));
}

const allowed = (ctx, guildId) => { const l = ctx.config.servers; return l.length === 0 || l.includes(String(guildId)); };

async function registerOn(ctx, guildId, name = '') {
  const rest = new REST().setToken(ctx.config.token);
  const body = ctx.commands.map(c => c.data.toJSON());
  await rest.put(Routes.applicationGuildCommands(ctx.config.clientId, guildId), { body });
  ctx.logger.scope('registry').info(`commands registered on server ${guildId} "${name}" (${body.length})`);
}

// purge: чистый лист при запуске — стираем глобальные команды (старые/дубли) и команды на серверах вне SERVERS,
// затем регистрируем актуальные (bulk overwrite на сервере заодно удаляет всё лишнее).
async function purgeStale(ctx) {
  const log = ctx.logger.scope('registry');
  const rest = new REST().setToken(ctx.config.token);
  try {
    const old = await rest.get(Routes.applicationCommands(ctx.config.clientId));
    await rest.put(Routes.applicationCommands(ctx.config.clientId), { body: [] });
    log.info(`purge: глобальных команд удалено ${Array.isArray(old) ? old.length : '?'}`);
  } catch (e) { log.error('purge global failed', e); }
  for (const g of ctx.client.guilds.cache.values()) {
    if (allowed(ctx, g.id)) continue;
    try { await rest.put(Routes.applicationGuildCommands(ctx.config.clientId, g.id), { body: [] }); log.info(`purge: сервер ${g.id} "${g.name}" не в SERVERS, команды стёрты`); }
    catch (e) { log.error(`purge failed on ${g.id}`, e); }
  }
}

// Пустой SERVERS — по очереди на всех серверах бота; иначе только на перечисленных.
async function syncCommands(ctx, { purge = false } = {}) {
  const log = ctx.logger.scope('registry');
  if (!ctx.config.clientId) return log.warn('CLIENT_ID не задан, команды не зарегистрированы');
  if (purge) await purgeStale(ctx);
  const list = ctx.config.servers;
  const guilds = list.length ? list.map(id => ctx.client.guilds.cache.get(id) || (log.warn(`server ${id} из SERVERS: бота там нет`), null)).filter(Boolean)
                             : [...ctx.client.guilds.cache.values()];
  for (const g of guilds) {
    await registerOn(ctx, g.id, g.name).catch(e => log.error(`register failed on ${g.id} "${g.name}"`, e));
    if (!list.length) await sleep(1500);
  }
}

// .env + команды + хуки + регистрация в Discord. Используется /reload и /admin reload.
async function reloadAll(ctx) {
  const vars = ctx.config.reload();
  ctx.logger.setLevel(ctx.config.logLevel);
  ctx.disabled = loadDisabled();
  require('../services/balance').setLimits(ctx.config.limits);
  const cmds = loader.loadCommands(ctx, path.join(__dirname, '..', 'commands'));
  const hooks = loader.loadHooks(ctx, path.join(__dirname, '..', 'hooks'));
  let store = null;
  if (ctx.store) { try { store = ctx.store.reload(); } catch (e) { store = { error: e.message }; ctx.logger.scope('registry').error('store reload failed', e); } }
  await syncCommands(ctx);
  if (ctx.ai) await ctx.ai.reload().catch(e => ctx.logger.scope('registry').error('ai reload failed', e));
  await ctx.hooks.emit('config:reloaded', { vars, cmds, hooks });
  return { vars, cmds, hooks, store, disabled: [...ctx.disabled] };
}

module.exports = { loadDisabled, saveDisabled, allowed, registerOn, syncCommands, reloadAll };
