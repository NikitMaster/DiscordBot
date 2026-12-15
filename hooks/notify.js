'use strict';
// Сообщения «бот запущен / выключается» в канал уведомлений. Канал пуст — ничего не отправляется. Управление: /admin -> Оповещения.
module.exports = {
  name: 'notify',
  register(ctx) {
    const log = ctx.logger.scope('notify');
    const send = async (embed) => {
      const id = ctx.settings.channel(); if (!id) return;
      try { const ch = await ctx.client.channels.fetch(id); await ch.send({ embeds: [{ ...embed, timestamp: new Date().toISOString() }] }); }
      catch (e) { log.warn(`не отправлено в ${id}: ${e.message}`); }
    };
    ctx.hooks.on('bot:ready', async () => {
      if (!ctx.settings.get('notifyStart')) return;
      await send({ title: '🟢 Бот запущен', color: 0x57f287, description: `Серверов: ${ctx.client.guilds.cache.size}` });
    }, { name: 'notify-start', priority: 200 });
    ctx.hooks.on('bot:stopping', async ({ signal } = {}) => {
      if (!ctx.settings.get('notifyStop')) return;
      await send({ title: '🔴 Бот выключается', color: 0xed4245, description: signal ? `Сигнал: ${signal}` : null });
    }, { name: 'notify-stop' });
  },
};
