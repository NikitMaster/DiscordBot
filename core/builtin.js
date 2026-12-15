'use strict';
// Команда ядра: живёт вне commands/, поэтому её нельзя случайно сломать или отключить.
const { SlashCommandBuilder } = require('discord.js');

const storeLine = st => (!st ? '' : st.error ? `\n⚠️ data/: ${st.error} (оставлены прежние данные)` : `\ndata/: навыков ${st.skills}, рас ${st.baseRaces}+${st.customRaces}`);
const data = new SlashCommandBuilder()
  .setName('reload').setDescription('Перезагрузить .env, команды и хуки без перезапуска бота')
  .setDefaultMemberPermissions(0);

async function execute(i, ctx) {
  if (!ctx.config.isAdmin(i.user.id)) return i.reply({ content: 'Только для админов (ADMIN_IDS).', ephemeral: true });
  await i.deferReply({ ephemeral: true });
  const r = await require('./registry').reloadAll(ctx);
  await i.editReply(`♻️ .env: ${r.vars}, команд: ${r.cmds}, хуков: ${r.hooks}` + (r.disabled.length ? `\nвыключены: ${r.disabled.join(', ')}` : '') + storeLine(r.store));
}

module.exports = { data, execute, core: true };
