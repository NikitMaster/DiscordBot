'use strict';
// Листание: по 15 записей на страницу.
const PER_PAGE = 15;
function paginate(items, page = 0, per = PER_PAGE) {
  const pages = Math.max(1, Math.ceil(items.length / per));
  const p = Math.min(Math.max(0, Number(page) || 0), pages - 1);
  return { items: items.slice(p * per, (p + 1) * per), page: p, pages, total: items.length };
}
// Кнопки ◀ N/M ▶; prefix — customId без номера страницы (номер добавится в конец)
function pagerButtons(prefix, page, pages, extra = []) {
  const { ButtonBuilder, ButtonStyle, ActionRowBuilder } = require('discord.js');
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`${prefix}:${page - 1}`).setLabel('◀').setStyle(ButtonStyle.Secondary).setDisabled(page <= 0),
    new ButtonBuilder().setCustomId(`${prefix}:noop`).setLabel(`${page + 1} / ${pages}`).setStyle(ButtonStyle.Secondary).setDisabled(true),
    new ButtonBuilder().setCustomId(`${prefix}:${page + 1}`).setLabel('▶').setStyle(ButtonStyle.Secondary).setDisabled(page >= pages - 1),
    ...extra,
  );
}
module.exports = { PER_PAGE, paginate, pagerButtons };
