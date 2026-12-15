'use strict';
// Автозагрузка модулей из commands/ и hooks/.
// commands/*.js: module.exports = { data: SlashCommandBuilder, execute(i, ctx), [autocomplete], [handleModal], [handleComponent], [adminOnly] }
// hooks/*.js:    module.exports = { name, register(ctx) }  — внутри ctx.hooks.on(...)
const fs = require('fs');
const path = require('path');
const logger = require('./logger').scope('loader');

function files(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter(f => f.endsWith('.js') && !f.startsWith('_')).map(f => path.join(dir, f));
}

function fresh(file) {
  delete require.cache[require.resolve(file)];
  return require(file);
}

function loadCommands(ctx, dir) {
  ctx.commands.clear();
  ctx.allCommands = new Map();
  const disabled = ctx.disabled || new Set();
  for (const file of files(dir)) {
    try {
      const mod = fresh(file);
      if (!mod.data || typeof mod.execute !== 'function') throw new Error('нужны data и execute');
      ctx.allCommands.set(mod.data.name, mod);
      if (disabled.has(mod.data.name) && !mod.core) { logger.info(`command disabled: /${mod.data.name}`); continue; }
      ctx.commands.set(mod.data.name, mod);
      logger.info(`command loaded: /${mod.data.name}`);
    } catch (err) { logger.error(`command failed: ${path.basename(file)}`, err); }
  }
  try { const b = require('./builtin'); ctx.commands.set(b.data.name, b); } catch (err) { logger.error('builtin failed', err); }
  return ctx.commands.size;
}

// Хуки при перезагрузке: сначала снимаем старые, затем регистрируем заново.
function loadHooks(ctx, dir) {
  for (const off of ctx.hookOffs.splice(0)) off();
  let n = 0;
  const proxy = {
    ...ctx,
    hooks: {
      emit: (...a) => ctx.hooks.emit(...a),
      on: (event, fn, opts) => { ctx.hookOffs.push(ctx.hooks.on(event, fn, opts)); },
    },
  };
  for (const file of files(dir)) {
    try {
      const mod = fresh(file);
      if (typeof mod.register !== 'function') throw new Error('нужна функция register');
      mod.register(proxy);
      n++;
      logger.info(`hook module loaded: ${mod.name || path.basename(file)}`);
    } catch (err) { logger.error(`hook module failed: ${path.basename(file)}`, err); }
  }
  return n;
}

module.exports = { loadCommands, loadHooks };
