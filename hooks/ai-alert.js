'use strict';
// Сообщает в канал панели, когда провайдер упал/ожил или ИИ полностью недоступен (не чаще раза в 5 минут на событие).
module.exports = {
  name: 'ai-alert',
  register(ctx) {
    const last = new Map();
    const post = async (key, text) => {
      if (Date.now() - (last.get(key) || 0) < 5 * 60_000) return;
      last.set(key, Date.now());
      if (!ctx.settings.get('alerts')) return;
      const id = ctx.settings.channel(); if (!id) return;
      try { const ch = await ctx.client.channels.fetch(id); await ch.send(text); } catch (e) { ctx.logger.scope('ai-alert').warn('не отправлено: ' + e.message); }
    };
    ctx.hooks.on('provider:down', p => post('down:' + p.provider, `🔴 ИИ-провайдер **${p.provider}** недоступен: ${p.reason}`), { name: 'alert-down' });
    ctx.hooks.on('provider:up', p => post('up:' + p.provider, `🟢 ИИ-провайдер **${p.provider}** снова работает`), { name: 'alert-up' });
    ctx.hooks.on('ai:unavailable', () => post('none', '⛔ Все ИИ-модели сейчас недоступны'), { name: 'alert-none' });
    ctx.hooks.on('ai:switched', e => ctx.logger.scope('ai').info(`переключение ${e.from} -> ${e.to}`), { name: 'log-switch' });
  },
};
