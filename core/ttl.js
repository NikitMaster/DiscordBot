'use strict';
// Автоотключение интерактивов: через UI_TIMEOUT_SEC после последнего действия кнопки и меню гаснут сами.
const { ActionRowBuilder } = require('discord.js');
const timers = new Map(); // id сообщения -> таймер

function disabledRows(message) {
  try {
    return message.components.map(row => { const r = ActionRowBuilder.from(row); r.components.forEach(c => c.setDisabled(true)); return r; });
  } catch { return null; }
}

// Вызывается после обработки любого взаимодействия. Не бросает ошибок.
function watch(i, ms, log) {
  if (!ms) return;
  (async () => {
    if (!(i.replied || i.deferred)) return; // showModal и т.п. сообщение не меняют
    const msg = await i.fetchReply().catch(() => null);
    if (!msg || !msg.components?.length) return;
    clearTimeout(timers.get(msg.id));
    const t = setTimeout(async () => {
      timers.delete(msg.id);
      const rows = disabledRows(msg);
      if (!rows) return;
      try { await i.editReply({ components: rows }); log?.debug(`интерактив ${msg.id} отключён по таймауту`); } catch { /* токен истёк или сообщение удалено */ }
    }, ms);
    t.unref();
    timers.set(msg.id, t);
  })().catch(() => {});
}
module.exports = { watch };
