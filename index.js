'use strict';
const path = require('path');
const { Client, GatewayIntentBits, Collection, MessageFlags } = require('discord.js');
const config = require('./core/config');
const logger = require('./core/logger');
const Cache = require('./core/cache');
const Hooks = require('./core/hooks');
const loader = require('./core/loader');
const registry = require('./core/registry');
const createDb = require('./services/db');
const createAi = require('./services/ai');
const createAgent = require('./services/agent');
const createSkills = require('./services/skills');
const createRace = require('./services/race');
const createCombat = require('./services/combat');
const createItemGen = require('./services/itemgen');
const createAdventure = require('./services/adventure');
const createTown = require('./services/town');
const createStore = require('./services/store');
const balance = require('./services/balance');
const createSettings = require('./services/settings');
const ttl = require('./core/ttl');

logger.setLevel(config.logLevel);
const log = logger.scope('core');

if (!config.token) { log.error('DISCORD_TOKEN не задан в .env'); process.exit(1); }

const hooks = new Hooks();
const cache = new Cache({ ttlMs: 60_000, max: 2000 });
setInterval(() => cache.sweep(), 5 * 60_000).unref();

const client = new Client({ intents: [GatewayIntentBits.Guilds] });
const db = createDb({ config, cache, hooks, logger });
const ai = createAi({ config, hooks, logger });
const agent = createAgent({ ai, hooks, logger });
const store = createStore({ dir: path.join(__dirname, 'data'), logger });
store.load();
const skills = createSkills({ store, db, config, hooks, logger });
const settings = createSettings({ dir: path.join(__dirname, 'data'), config, logger });
balance.setLimits(config.limits);
const race = createRace({ ai, agent, cache, hooks, store, config, logger });
const combat = createCombat({ store });
const itemgen = createItemGen({ ai, ask: race.ask, cache, hooks, store, config, logger, race });
const adventure = createAdventure({ store, db, config, hooks, logger, combat });
const town = createTown({ store, db, config, hooks, logger });

// Общий контекст: его получают все команды и хуки
const ctx = { client, config, logger, cache, hooks, db, ai, agent, store, settings, skills, race, combat, itemgen, adventure, town, commands: new Collection(), allCommands: new Map(), disabled: registry.loadDisabled(), hookOffs: [] };

loader.loadCommands(ctx, path.join(__dirname, 'commands'));
loader.loadHooks(ctx, path.join(__dirname, 'hooks'));

client.on('guildCreate', async (g) => {
  log.info(`joined server ${g.id} "${g.name}"`);
  if (registry.allowed(ctx, g.id) && config.clientId) await registry.registerOn(ctx, g.id, g.name).catch(e => log.error('register failed', e));
});

client.once('ready', async () => {
  log.info(`logged in as ${client.user.tag}, servers: ${client.guilds.cache.map(g => `${g.id} "${g.name}"`).join(', ') || 'none'}`);
  await registry.syncCommands(ctx, { purge: true }).catch(e => log.error('register failed', e));
  await hooks.emit('bot:ready', {});
});

// --- описание взаимодействия для логов: кто, где, что ---
const who = i => `${i.user.username} (${i.user.id})`;
const where = i => (i.guild ? `${i.guild.name} (${i.guildId})` : i.guildId ? `сервер ${i.guildId}` : 'ЛС');
function describe(i) {
  if (i.isChatInputCommand()) {
    const o = (i.options?.data || []).map(x => `${x.name}=${x.attachment ? 'файл' : String(x.value).slice(0, 80)}`).join(' ');
    return { kind: 'команда', label: `/${i.commandName}${o ? ' ' + o : ''}`, detail: { options: o } };
  }
  if (i.isModalSubmit()) {
    const fields = {}; for (const [k, f] of i.fields.fields) fields[k] = String(f.value ?? '').slice(0, 300);
    return { kind: 'окно', label: i.customId, detail: { fields } };
  }
  if (i.isMessageComponent()) return { kind: i.isStringSelectMenu() ? 'меню' : 'кнопка', label: i.customId, detail: i.isStringSelectMenu() ? { values: i.values } : {} };
  return { kind: 'другое', label: i.type, detail: {} };
}

client.on('interactionCreate', async (i) => {
  if (i.isAutocomplete()) { try { await ctx.commands.get(i.commandName)?.autocomplete?.(i, ctx); } catch (e) { log.error('autocomplete failed', e); } return; }
  const t0 = Date.now();
  const d = describe(i);
  const meta = { kind: d.kind, label: d.label, user: { id: i.user.id, username: i.user.username }, guild: i.guildId ? { id: i.guildId, name: i.guild?.name } : null, channelId: i.channelId, ...d.detail };
  try {
    if (i.guildId && !registry.allowed(ctx, i.guildId)) return;
    const gate = await hooks.emit('interaction', { interaction: i });
    if (gate.cancelled) return;

    if (i.isChatInputCommand()) {
      const cmd = ctx.commands.get(i.commandName);
      if (!cmd) return;
      await hooks.emit('command:before', { name: i.commandName, userId: i.user.id });
      await cmd.execute(i, ctx);
      await hooks.emit('command:after', { name: i.commandName, userId: i.user.id });
    } else if (i.isModalSubmit() || i.isMessageComponent()) {
      const prefix = i.customId.split(':')[0];
      const cmd = ctx.commands.get(prefix);
      const fn = i.isModalSubmit() ? cmd?.handleModal : cmd?.handleComponent;
      if (!fn) log.warn(`${d.kind} ${d.label}: нет обработчика (команда /${prefix} выключена или удалена)`, meta);
      await fn?.(i, ctx);
    }
    log.info(`${d.kind} ${d.label} · ${who(i)} · ${where(i)} · ${Date.now() - t0} мс · ok`, { ...meta, ms: Date.now() - t0, ok: true });
    ttl.watch(i, config.uiTimeoutMs, log);
  } catch (err) {
    log.error(`${d.kind} ${d.label} · ${who(i)} · ${where(i)} · ОШИБКА: ${err.message}`, { ...meta, ms: Date.now() - t0, ok: false, error: err.message, stack: err.stack });
    await hooks.emit('command:error', { interaction: i, error: err });
    const msg = { content: '⚠️ Что-то пошло не так. Попробуйте позже.', flags: MessageFlags.Ephemeral };
    if (i.deferred || i.replied) await i.followUp(msg).catch(() => {});
    else if (i.reply) await i.reply(msg).catch(() => {});
  }
});

// Корректное выключение: уведомление в канал (если включено) и выход
let stopping = false;
async function shutdown(signal) {
  if (stopping) return; stopping = true;
  log.info(`получен ${signal}, выключаюсь`);
  await Promise.race([hooks.emit('bot:stopping', { signal }), new Promise(r => setTimeout(r, 4000))]);
  await client.destroy(); process.exit(0);
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

process.on('unhandledRejection', e => log.error('unhandledRejection', e));
process.on('uncaughtException', e => log.error('uncaughtException', e));

client.login(config.token);
